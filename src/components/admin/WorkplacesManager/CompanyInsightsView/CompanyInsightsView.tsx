// src/components/admin/WorkplacesManager/CompanyInsightsView/CompanyInsightsView.tsx

import React, { useMemo, useState, useRef, useEffect } from "react";
import { createPortal } from "react-dom";
import { collection, query, where, getDocs, doc, onSnapshot, updateDoc, writeBatch } from "firebase/firestore";
import { getDownloadURL, ref, uploadBytes } from "firebase/storage";
import { db, storage } from "../../../../lib/firebase";
import {
    MapPin, Mail, Hash, Briefcase, CheckCircle, AlertTriangle, Users, Award, FileText, Search, X, DownloadCloud, User, FileSpreadsheet, Landmark, Coins, ShieldAlert, Calendar, Loader2,
    ShieldCheck, ChevronRight, Activity, RefreshCw, UploadCloud, ChevronDown, ChevronUp, Archive,
    CheckSquare, Square, Link as LinkIcon, ChevronLeft, History, Wallet, Info, BarChart3, Filter
} from "lucide-react";
import moment from "moment";
import * as XLSX from "xlsx";

// Modularized components
import { ComplianceMetricsGrid } from "./ComplianceMetricsGrid";
import { LogbookAuditModal } from "./LogbookAuditModal";
import { StipendDisbursementModal } from "./StipendDisbursementModal";
import { BulkStipendUploader } from "./BulkStipendUploader";
import { UnclaimedEtiBanner } from "./UnclaimedEtiBanner";
import { TaxAdvisoryModal } from "./TaxAdvisoryModal";
import { LogSiteVisitModal } from "../LogSiteVisitModal";

import type { ComplianceSchema, DashboardLearner, Employer, PlacementContract } from "../../../../types";
import { useStore, type StaffMember } from "../../../../store/useStore";
import { getFunctions, httpsCallable } from "firebase/functions";
import { EvidenceExportModal } from "../../PlacementsDashboard/EvidenceExportModal";
import { ToastContainer, useToast } from "../../../common/Toast/Toast";
import type { UploadedEvidence } from "../../PlacementsDashboard/PlacementsDashboard";
import { StatusModal } from "../../../common/StatusModal/StatusModal";
import { PlacementMasterModal } from "./PlacementMasterModal";
import MentorModal from "../MentorModal";
import { useStickyDockOffset } from "../../../../hooks/useStickyDockOffset";

import "../../../views/DashboardOverview/DashboardOverview.css";

export interface CompanyInsightsViewProps {
    company: Employer;
    onBack: () => void;
}

export interface EnrichedPlacement extends PlacementContract {
    placementType: string;
    bbbeeSpendCategory: string;
    compliance: {
        isAgreementFullyExecuted: boolean;
        wblpaAgreementUrl?: string;
        employmentContractUrl?: string;
        slaUrl?: string;
        smeAgreementUrl?: string;
        dueDiligenceUrl?: string;
    };
    complianceScore: number;
    complianceItems: {
        key: string;
        label: string;
        isComplete: boolean;
        isRequired: boolean;
        url?: string;
        actionType: 'upload' | 'assign' | 'none';
        dbTarget: 'learner' | 'placement';
    }[];
    learnerName: string;
    idNumber: string;
    equityGroup: string;
    hasDisability: boolean;
    isFemale: boolean;
    isYouth: boolean;
    employerName: string;
    mentorName: string;
    hasMentor: boolean;
    isEtiEligible: boolean;
    etiMonthlyValue: number;
    projectedStipendSpend: number;
    s12hAllowanceTotal: number;
    attendancePercentage: number;
    approvedWpHours: number;
    pendingWpHours: number;
    draftWpHours: number;
    rejectedWpHours: number;
    currentMonthApprovedDays: number;
    expectedWorkingDaysThisMonth: number;
    currentMonthEarnedStipend: number;
    complianceSchema?: ComplianceSchema;
    evidenceMap?: Record<string, UploadedEvidence>;
}

interface PlacementStats {
    activeCount: number;
    completedCount: number;
    droppedCount: number;
    missingContracts: number;
    nonCompliantCount: number;
}

interface ComplianceMetricsData {
    transformationPercentage: number;
    disabilityPercentage: number;
    disabilityCount: number;
    youthPercentage: number;
    youthCount: number;
    etiYieldPercentage: number;
    monthlyETITotal: number;
    annualizedETIEstimate: number;
    absorptionRate: number;
    totalProjectedSpend: number;
    totalS12hProjected: number;
    totalFemale: number;
    totalMale: number;
    absorbedFemale: number;
    absorbedMale: number;
    raceCounts: { African: number; Coloured: number; Indian: number; White: number; Other: number };
    overloadedMentors: number;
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

const CompanyStatCard: React.FC<{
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

const getSAWorkingDaysInMonth = (year: number, month: number, holidays: string[]) => {
    const start = moment([year, month, 1]);
    const end = moment(start).endOf('month');
    let days = 0;
    let current = start.clone();
    while (current.isSameOrBefore(end)) {
        if (current.isoWeekday() !== 6 && current.isoWeekday() !== 7) {
            if (!holidays.includes(current.format('YYYY-MM-DD'))) days++;
        }
        current.add(1, 'days');
    }
    return days;
};

// ─── ETI BREAKDOWN MODAL ───
const EtiBreakdownModal: React.FC<{ learner: EnrichedPlacement; onClose: () => void; }> = ({ learner, onClose }) => {
    const formatCurrency = (val: any) => new Intl.NumberFormat("en-ZA", { style: "currency", currency: "ZAR", maximumFractionDigits: 0 }).format(Number(val) || 0);
    const wage = Number(learner.stipendAmount) || 0;
    const eti = Number(learner.etiMonthlyValue) || 0;
    const annualEti = eti * 12;

    let mathString = "";
    if (wage < 2000) mathString = `${formatCurrency(wage)} (Stipend) × 75% = ${formatCurrency(eti)}/mo`;
    else if (wage >= 2000 && wage <= 4499) mathString = `${formatCurrency(wage)} falls in Bracket 2 → Maximized Claim = ${formatCurrency(eti)}/mo`;
    else if (wage >= 4500 && wage < 6500) mathString = `R1,500 - (75% × (${formatCurrency(wage)} - R4,500)) = ${formatCurrency(eti)}/mo`;
    else mathString = `Stipend exceeds R6,500 upper limit. ETI Claim = R0`;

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
                </div>

                <div className="do-modal__foot">
                    <button type="button" className="do-btn do-btn--outline" onClick={onClose}>Close Audit Trail</button>
                </div>
            </div>
        </div>,
        document.body
    );
};

// ─── PLACEMENT DETAILS DRAWER ───
interface PlacementDetailsDrawerProps {
    placement: EnrichedPlacement;
    companyName: string;
    workplaceLogs: any[];
    saHolidays: string[];
    onClose: () => void;
    onOpenEti: (p: EnrichedPlacement) => void;
    onOpenLogs: (p: EnrichedPlacement) => void;
    onEditPlacement: (p: EnrichedPlacement) => void;
}

export const PlacementDetailsDrawer: React.FC<PlacementDetailsDrawerProps> = ({ placement, companyName, workplaceLogs, saHolidays, onClose, onOpenEti, onOpenLogs, onEditPlacement }) => {
    const toast = useToast();
    const [isExportModalOpen, setIsExportModalOpen] = useState(false);
    const [isGeneratingPack, setIsGeneratingPack] = useState(false);
    const [auditPackError, setAuditPackError] = useState<string | null>(null);
    const [showDisbursementModal, setShowDisbursementModal] = useState(false);

    const [uploadingDocKey, setUploadingDocKey] = useState<string | null>(null);
    const [uploadingTrancheKey, setUploadingTrancheKey] = useState<string | null>(null);
    const [linkingReq, setLinkingReq] = useState<{ trancheId: string, req: any } | null>(null);

    const [disbursements, setDisbursements] = useState<any[]>([]);
    const [isLoadingLedger, setIsLoadingLedger] = useState(true);
    const [isLedgerExpanded, setIsLedgerExpanded] = useState(false);

    const [siteVisitTarget, setSiteVisitTarget] = useState<{ trancheId: string, req: any } | null>(null);
    const [pendingUpload, setPendingUpload] = useState<{ file: File; trancheId: string; req: any } | null>(null);
    const { user } = useStore() as any;

    const formatCurrency = (val: any) => new Intl.NumberFormat("en-ZA", { style: "currency", currency: "ZAR", maximumFractionDigits: 0 }).format(Number(val) || 0);
    const formatDate = (dateStr: any) => dateStr ? moment(dateStr).format("DD MMM YYYY") : "—";

    useEffect(() => {
        const fetchLedger = async () => {
            setIsLoadingLedger(true);
            try {
                const snap = await getDocs(collection(db, `placements/${placement.id}/disbursements`));
                const list = snap.docs.map(doc => doc.data()).sort((a, b) => String(b.monthYear).localeCompare(String(a.monthYear)));
                setDisbursements(list);
            } catch (error) {
                console.error("Failed to load ledger", error);
            } finally {
                setIsLoadingLedger(false);
            }
        };
        fetchLedger();
    }, [placement.id, showDisbursementModal]);

    const handleUploadComplianceDoc = async (e: React.ChangeEvent<HTMLInputElement>, item: any) => {
        const file = e.target.files?.[0];
        if (!file) return;
        setUploadingDocKey(item.key);
        try {
            const fileRef = ref(storage, `compliance/${placement.id}/${item.key}_${Date.now()}_${file.name.replace(/[^a-zA-Z0-9.]/g, '_')}`);
            await uploadBytes(fileRef, file);
            const downloadUrl = await getDownloadURL(fileRef);
            if (item.dbTarget === 'learner') {
                await updateDoc(doc(db, 'learners', placement.learnerId), {
                    [`documents.${item.key}`]: downloadUrl,
                    idDocumentUrl: item.key === 'idDoc' ? downloadUrl : undefined,
                    updatedAt: new Date().toISOString()
                });
            } else {
                let docField = `${item.key}Url`;
                if (item.key === 'wblpa') docField = 'wblpaAgreementUrl';
                if (item.key === 'empContract') docField = 'employmentContractUrl';
                await updateDoc(doc(db, 'placements', placement.id), {
                    [`compliance.${docField}`]: downloadUrl,
                    updatedAt: new Date().toISOString()
                });
            }
            toast.success(`${item.label} uploaded successfully!`);
        } catch {
            toast.error("Failed to upload document.");
        } finally {
            setUploadingDocKey(null);
            if (e.target) e.target.value = '';
        }
    };

    const triggerTrancheUpload = (e: React.ChangeEvent<HTMLInputElement>, trancheId: string, req: any) => {
        const file = e.target.files?.[0];
        if (!file) return;
        setPendingUpload({ file, trancheId, req });
        if (e.target) e.target.value = '';
    };

    const executeTrancheUpload = async () => {
        if (!pendingUpload) return;
        const { file, trancheId, req } = pendingUpload;
        const compositeKey = `${trancheId}_${req.id}`;
        setUploadingTrancheKey(compositeKey);
        setPendingUpload(null);

        try {
            const existingEvidence = placement.evidenceMap?.[compositeKey];
            const fileRef = ref(storage, `compliance/${placement.id}/${compositeKey}_${Date.now()}_${file.name.replace(/[^a-zA-Z0-9.]/g, '_')}`);
            await uploadBytes(fileRef, file);
            const downloadUrl = await getDownloadURL(fileRef);

            const pastRecord: UploadedEvidence | null = existingEvidence ? {
                url: existingEvidence.url,
                uploadedAt: existingEvidence.uploadedAt,
                fileName: existingEvidence.fileName,
                uploadedByUid: existingEvidence.uploadedByUid || (existingEvidence as any).uploadedBy || 'Admin',
                uploadedByName: existingEvidence.uploadedByName || 'System Admin'
            } : null;

            const evidencePayload: UploadedEvidence = {
                url: downloadUrl,
                uploadedAt: new Date().toISOString(),
                fileName: file.name,
                uploadedByUid: user?.uid || 'Admin',
                uploadedByName: user?.fullName || 'System Admin',
                history: existingEvidence ? [...(existingEvidence.history || []), pastRecord as UploadedEvidence] : []
            };

            const batch = writeBatch(db);
            const placementRef = doc(db, 'placements', placement.id);

            batch.update(placementRef, {
                [`evidenceMap.${compositeKey}`]: evidencePayload,
                updatedAt: new Date().toISOString()
            });

            if (req.systemTag) {
                batch.update(placementRef, {
                    [`compliance.${req.systemTag}`]: downloadUrl
                });
            }

            await batch.commit();
            toast.success(`${req.label} saved to Tranche log!`);
        } catch (err: any) {
            console.error(err);
            toast.error("Failed to process tranche evidence.");
        } finally {
            setUploadingTrancheKey(null);
        }
    };

    const handleLinkExistingEvidence = async (sourceEvidence: any) => {
        if (!linkingReq) return;

        const compositeKey = `${linkingReq.trancheId}_${linkingReq.req.id}`;
        try {
            const batch = writeBatch(db);
            const placementRef = doc(db, 'placements', placement.id);

            batch.update(placementRef, {
                [`evidenceMap.${compositeKey}`]: {
                    ...sourceEvidence,
                    linkedAt: new Date().toISOString(),
                    isLinked: true
                },
                updatedAt: new Date().toISOString()
            });

            if (linkingReq.req.systemTag) {
                batch.update(placementRef, {
                    [`compliance.${linkingReq.req.systemTag}`]: sourceEvidence.url
                });
            }

            await batch.commit();
            toast.success(`${linkingReq.req.label} successfully linked from vault!`);
            setLinkingReq(null);
        } catch {
            toast.error("Failed to link evidence.");
        }
    };

    const handleDownloadAuditPack = async (selectedFolders: string[]) => {
        setIsGeneratingPack(true);
        setAuditPackError(null);
        try {
            const functions = getFunctions();
            const generateSetaAuditPack = httpsCallable(functions, "generateSetaAuditPack");
            const response = await generateSetaAuditPack({
                learnerId: placement.learnerId, placementId: placement.id, employerName: companyName,
                learnerName: placement.learnerName, idNumber: placement.idNumber, mentorName: placement.mentorName,
                selectedFolders: selectedFolders
            });
            const data = response.data as { success: boolean; url: string };
            if (data.success && data.url) {
                window.location.href = data.url;
                setIsExportModalOpen(false);
            } else setAuditPackError("Server failed to supply a valid download path.");
        } catch (error: any) {
            setAuditPackError(error.message || "Failed to generate the compliance audit pack.");
        } finally {
            setIsGeneratingPack(false);
        }
    };

    const hasSchema = placement.complianceSchema && placement.complianceSchema.tranches && placement.complianceSchema.tranches.length > 0;
    const evidenceMap = placement.evidenceMap || {};

    return createPortal(
        <div
            className="do-page do-modal-overlay"
            onClick={onClose}
            style={{ justifyContent: "flex-end", padding: 0 }}
        >
            {isExportModalOpen && (
                <div style={{ position: 'absolute', inset: 0, zIndex: 100000 }} onClick={(e) => e.stopPropagation()}>
                    <EvidenceExportModal learnerName={placement.learnerName} onClose={() => setIsExportModalOpen(false)} onGenerate={handleDownloadAuditPack} isGenerating={isGeneratingPack} />
                </div>
            )}

            {linkingReq && (
                <div className="do-page do-modal-overlay" onClick={(e) => { e.stopPropagation(); setLinkingReq(null); }}>
                    <div className="do-modal do-t-info" onClick={e => e.stopPropagation()} style={{ maxWidth: 420 }}>
                        <div className="do-modal__head">
                            <div className="do-card__icon"><LinkIcon size={16} /></div>
                            <div className="do-modal__titles">
                                <h2>Link File from Vault</h2>
                                <p>Select an existing file for <strong>{linkingReq.req.label}</strong></p>
                            </div>
                            <button type="button" className="do-modal__close" onClick={() => setLinkingReq(null)}>
                                <X size={15} />
                            </button>
                        </div>

                        <div className="do-modal__body" style={{ maxHeight: 280, overflowY: 'auto' }}>
                            {Object.keys(evidenceMap).length > 0 ? Object.entries(evidenceMap).map(([key, ev]: [string, any]) => {
                                if (key === `${linkingReq.trancheId}_${linkingReq.req.id}`) return null;
                                return (
                                    <div
                                        key={key}
                                        onClick={() => handleLinkExistingEvidence(ev)}
                                        className="do-modal__subject"
                                        style={{ cursor: 'pointer', flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center' }}
                                    >
                                        <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                                            <FileText size={14} color="var(--do-ink)" />
                                            <div>
                                                <strong style={{ fontSize: '0.8rem' }}>{ev.fileName || 'Uploaded Document'}</strong>
                                                <span style={{ display: 'block', fontSize: '0.62rem' }}>{moment(ev.uploadedAt).format('DD MMM YYYY')}</span>
                                            </div>
                                        </div>
                                        <ChevronRight size={14} color="var(--do-muted)" />
                                    </div>
                                );
                            }) : (
                                <div className="do-empty">Vault is empty. You haven't uploaded any files yet.</div>
                            )}
                        </div>
                    </div>
                </div>
            )}

            {pendingUpload && (
                <div style={{ position: 'absolute', inset: 0, zIndex: 100000 }} onClick={(e) => e.stopPropagation()}>
                    <StatusModal
                        type="info"
                        title={placement.evidenceMap?.[`${pendingUpload.trancheId}_${pendingUpload.req.id}`] ? "Update Document" : "Confirm Upload"}
                        message={
                            placement.evidenceMap?.[`${pendingUpload.trancheId}_${pendingUpload.req.id}`]
                                ? `You are about to upload a new version ("${pendingUpload.file.name}") for ${pendingUpload.req.label}. The previous document will be securely archived. Do you want to proceed?`
                                : `You are about to upload "${pendingUpload.file.name}" for ${pendingUpload.req.label}. Please ensure this is the correct document before confirming.`
                        }
                        onCancel={() => setPendingUpload(null)}
                        onClose={executeTrancheUpload}
                        confirmText="Yes, Upload File"
                    />
                </div>
            )}

            <div
                onClick={e => e.stopPropagation()}
                style={{
                    width: 470,
                    maxWidth: "100%",
                    height: "100%",
                    background: "var(--do-canvas)",
                    borderLeft: "3px solid var(--do-ink)",
                    display: "flex",
                    flexDirection: "column",
                    boxShadow: "var(--do-sh-3)"
                }}
            >
                {/* Drawer Header */}
                <div style={{ padding: "1.25rem 1.5rem", background: "var(--do-ink)", borderBottom: "3px solid var(--do-accent)", display: "flex", justifyContent: "space-between", alignItems: "center" }}>
                    <div style={{ display: "flex", alignItems: "center", gap: 12 }}>
                        <span className="do-reg-avatar" style={{ background: "rgba(148,199,61,0.16)", borderColor: "rgba(148,199,61,0.5)", color: "var(--do-accent)" }}>
                            {placement.learnerName.charAt(0)}
                        </span>
                        <div>
                            <h3 style={{ margin: 0, fontFamily: "var(--font-heading)", fontSize: "1.05rem", color: "var(--do-surface)", textTransform: "uppercase", letterSpacing: "0.05em" }}>
                                {placement.learnerName}
                            </h3>
                            <p style={{ margin: "2px 0 0", fontSize: "0.75rem", color: "rgba(255,255,255,0.72)", fontFamily: "monospace" }}>
                                ID: {placement.idNumber}
                            </p>
                        </div>
                    </div>
                    <button type="button" onClick={onClose} className="do-modal__close" style={{ background: "rgba(255,255,255,0.1)", borderColor: "rgba(255,255,255,0.25)", color: "var(--do-surface)" }}>
                        <X size={16} />
                    </button>
                </div>

                {/* Drawer Body */}
                <div style={{ flex: 1, overflowY: "auto", padding: "1.25rem", display: "flex", flexDirection: "column", gap: "1.15rem" }}>
                    {hasSchema ? (
                        <div className="do-panel">
                            <div className="do-panel__head">
                                <div>
                                    <h3><ShieldCheck size={15} /> Funding & Disbursement Timeline</h3>
                                    <span style={{ fontSize: "0.68rem", color: "var(--do-muted)", display: "block", marginTop: 2 }}>
                                        Schema: {placement.complianceSchema?.schemaName}
                                    </span>
                                </div>
                                <span className={`do-status ${placement.complianceScore === 100 ? "do-t-ok" : "do-t-warn"}`}>
                                    {placement.complianceScore}% Core
                                </span>
                            </div>

                            <div className="do-panel__body" style={{ display: 'flex', flexDirection: 'column', gap: '1.15rem' }}>
                                {placement.complianceSchema?.tranches.map((tranche: any, index: number) => {
                                    const dueDate = moment(placement.startDate).add(tranche.dueAtMonth, 'months');
                                    const isOverdue = moment().isAfter(dueDate) && tranche.requirements.some((r: any) => r.required && !evidenceMap[`${tranche.trancheId}_${r.id}`]);

                                    return (
                                        <div key={tranche.trancheId} style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
                                            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                                                <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                                                    <span className={`do-status ${isOverdue ? 'do-t-crit' : 'do-t-info'}`} style={{ padding: '2px 6px' }}>
                                                        #{index + 1}
                                                    </span>
                                                    <h5 style={{ margin: 0, fontSize: '0.8rem', color: 'var(--do-ink)', fontWeight: 700 }}>{tranche.title}</h5>
                                                </div>
                                                <span className={`do-status ${isOverdue ? 'do-t-crit' : 'do-t-neutral'}`}>
                                                    Due: {dueDate.format('DD MMM YYYY')}
                                                </span>
                                            </div>

                                            <div style={{ display: 'flex', flexDirection: 'column', gap: 6, paddingLeft: 12, borderLeft: `2px solid ${isOverdue ? '#fca5a5' : 'var(--do-line)'}`, marginLeft: 8 }}>
                                                {tranche.requirements.map((req: any) => {
                                                    const compositeKey = `${tranche.trancheId}_${req.id}`;
                                                    const evidence = evidenceMap[compositeKey];
                                                    const isComplete = !!evidence;
                                                    const isUploading = uploadingTrancheKey === compositeKey;

                                                    return (
                                                        <div key={req.id} style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', background: 'var(--do-canvas)', border: '1px solid var(--do-line)', padding: '6px 10px' }}>
                                                            <div style={{ display: 'flex', alignItems: 'center', gap: 6, fontSize: '0.75rem', color: 'var(--do-ink)', fontWeight: 600 }}>
                                                                {isComplete ? <CheckSquare size={13} color="var(--do-accent-deep)" /> : <Square size={13} color="var(--do-muted)" />}
                                                                <span>{req.label}</span>
                                                                {!req.required && <span className="do-chip" style={{ padding: '1px 5px', fontSize: '0.55rem' }}>Optional</span>}
                                                            </div>

                                                            <div>
                                                                {isComplete ? (
                                                                    <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                                                                        {evidence.history && evidence.history.length > 0 && (
                                                                            <span className="do-chip" style={{ padding: '1px 5px', fontSize: '0.58rem' }}>
                                                                                v{evidence.history.length + 1}
                                                                            </span>
                                                                        )}
                                                                        {evidence?.isLinked && <span title="Linked from vault" style={{ display: 'flex' }}><LinkIcon size={10} color="var(--do-muted)" /></span>}

                                                                        <a href={evidence.url} target="_blank" rel="noopener noreferrer" className="do-reg-proof" style={{ padding: '2px 6px', fontSize: '0.6rem' }}>
                                                                            <FileText size={10} /> {evidence.history && evidence.history.length > 0 ? "Latest" : "View"}
                                                                        </a>

                                                                        <label className="do-btn do-btn--outline do-btn--xs" style={{ height: 22, padding: '0 6px', fontSize: '0.58rem', cursor: isUploading ? 'not-allowed' : 'pointer' }}>
                                                                            {isUploading ? <Loader2 size={10} className="spin" /> : <UploadCloud size={10} />}
                                                                            {isUploading ? '…' : 'Update'}
                                                                            <input type="file" hidden accept=".pdf,image/*,.doc,.docx" onChange={(e) => triggerTrancheUpload(e, tranche.trancheId, req)} disabled={isUploading} />
                                                                        </label>
                                                                    </div>
                                                                ) : (
                                                                    <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                                                                        {req.type === 'site_visit' ? (
                                                                            <button type="button" className="do-btn do-btn--warn do-btn--xs" onClick={() => setSiteVisitTarget({ trancheId: tranche.trancheId, req })}>
                                                                                <Activity size={10} /> Log Visit
                                                                            </button>
                                                                        ) : req.type === 'report' ? (
                                                                            <span className="do-status do-t-ok">Auto-Generated</span>
                                                                        ) : (
                                                                            <div style={{ display: 'flex', alignItems: 'center', gap: 4 }}>
                                                                                <button type="button" onClick={() => setLinkingReq({ trancheId: tranche.trancheId, req })} className="do-btn do-btn--outline do-btn--xs" style={{ height: 22, padding: '0 5px' }} title="Link existing file from vault">
                                                                                    <LinkIcon size={11} />
                                                                                </button>
                                                                                <label className="do-btn do-btn--ink do-btn--xs" style={{ height: 22, padding: '0 7px', fontSize: '0.6rem', cursor: isUploading ? 'not-allowed' : 'pointer' }}>
                                                                                    {isUploading ? <Loader2 size={10} className="spin" /> : <UploadCloud size={10} />}
                                                                                    {req.type === 'pop' ? 'Upload PoP' : 'Upload'}
                                                                                    <input type="file" hidden accept=".pdf,image/*,.doc,.docx" onChange={(e) => triggerTrancheUpload(e, tranche.trancheId, req)} disabled={isUploading} />
                                                                                </label>
                                                                            </div>
                                                                        )}
                                                                    </div>
                                                                )}
                                                            </div>
                                                        </div>
                                                    );
                                                })}
                                            </div>
                                        </div>
                                    );
                                })}

                                {placement.complianceScore === 100 && (
                                    <button type="button" className="do-btn do-btn--accent" onClick={() => setIsExportModalOpen(true)} disabled={isGeneratingPack} style={{ width: "100%", justifyContent: "center" }}>
                                        {isGeneratingPack ? <Loader2 size={14} className="spin" /> : <DownloadCloud size={14} />}
                                        {isGeneratingPack ? "Compiling Cloud Zip…" : "Download Completed Audit Pack"}
                                    </button>
                                )}
                                {auditPackError && (
                                    <div className="do-status do-t-crit" style={{ width: '100%', whiteSpace: 'normal', padding: '8px 10px' }}>
                                        <AlertTriangle size={14} /> {auditPackError}
                                    </div>
                                )}
                            </div>
                        </div>
                    ) : (
                        <div className="do-panel">
                            <div className="do-panel__head">
                                <h3><ShieldCheck size={15} /> Legacy Compliance Vault</h3>
                                <span className={`do-status ${placement.complianceScore === 100 ? "do-t-ok" : "do-t-warn"}`}>
                                    {placement.complianceScore}% Core
                                </span>
                            </div>
                            <div className="do-panel__body">
                                <div className="do-bar" style={{ marginBottom: '1rem' }}>
                                    <span style={{ width: `${placement.complianceScore}%`, background: placement.complianceScore === 100 ? "var(--do-accent)" : "#f59e0b" }} />
                                </div>
                                <div style={{ display: "flex", flexDirection: "column", gap: 6, marginBottom: "1rem" }}>
                                    {placement.complianceItems.map((item: any) => (
                                        <div key={item.key} style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', background: 'var(--do-canvas)', border: '1px solid var(--do-line)', padding: '7px 10px' }}>
                                            <div style={{ display: 'flex', alignItems: 'center', gap: 6, fontSize: '0.78rem', color: 'var(--do-ink)', fontWeight: 600 }}>
                                                {item.isComplete ? <CheckSquare size={14} color="var(--do-accent-deep)" /> : <Square size={14} color="var(--do-muted)" />}
                                                <span>{item.label}</span>
                                                {!item.isRequired && <span className="do-chip" style={{ padding: '1px 5px', fontSize: '0.55rem' }}>Optional</span>}
                                            </div>
                                            <div>
                                                {item.isComplete ? (
                                                    item.url ? (
                                                        <a href={item.url} target="_blank" rel="noopener noreferrer" className="do-reg-proof" style={{ padding: '2px 6px' }}><FileText size={11} /> View</a>
                                                    ) : (
                                                        <span className="do-status do-t-ok">Verified</span>
                                                    )
                                                ) : (
                                                    item.actionType === 'upload' ? (
                                                        <label className="do-btn do-btn--ink do-btn--xs" style={{ cursor: uploadingDocKey === item.key ? 'not-allowed' : 'pointer' }}>
                                                            {uploadingDocKey === item.key ? <Loader2 size={10} className="spin" /> : <UploadCloud size={10} />}
                                                            {uploadingDocKey === item.key ? '…' : 'Upload'}
                                                            <input type="file" hidden accept=".pdf,image/*,.doc,.docx" onChange={e => handleUploadComplianceDoc(e, item)} disabled={uploadingDocKey === item.key} />
                                                        </label>
                                                    ) : item.actionType === 'assign' ? (
                                                        <button type="button" className="do-btn do-btn--warn do-btn--xs" onClick={() => onEditPlacement(placement)}><User size={10} /> Assign</button>
                                                    ) : null
                                                )}
                                            </div>
                                        </div>
                                    ))}
                                </div>
                                {placement.complianceScore === 100 && (
                                    <button type="button" className="do-btn do-btn--accent" onClick={() => setIsExportModalOpen(true)} disabled={isGeneratingPack} style={{ width: "100%", justifyContent: "center" }}>
                                        {isGeneratingPack ? <Loader2 size={14} className="spin" /> : <DownloadCloud size={14} />}
                                        {isGeneratingPack ? "Compiling Cloud Zip…" : "Download SETA Audit Pack (.zip)"}
                                    </button>
                                )}
                                {auditPackError && (
                                    <div className="do-status do-t-crit" style={{ marginTop: 8, width: '100%', whiteSpace: 'normal', padding: '8px 10px' }}>
                                        <AlertTriangle size={14} /> {auditPackError}
                                    </div>
                                )}
                            </div>
                        </div>
                    )}

                    {/* Placement Trajectory */}
                    <div className="do-panel">
                        <div className="do-panel__head">
                            <h3><Briefcase size={15} /> Placement Trajectory</h3>
                        </div>
                        <div className="do-panel__body">
                            <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 12 }}>
                                <div className="do-modal__subject">
                                    <span>Start Date</span>
                                    <strong>{formatDate(placement.startDate)}</strong>
                                </div>
                                <div className="do-modal__subject">
                                    <span>Expected End</span>
                                    <strong>{formatDate(placement.endDate)}</strong>
                                </div>
                                <div className="do-modal__subject" style={{ gridColumn: "1 / -1" }}>
                                    <span>Workplace Supervisor</span>
                                    <strong style={{ color: placement.hasMentor ? "var(--do-ink)" : "#dc2626", display: "flex", alignItems: "center", gap: 6 }}>
                                        {placement.hasMentor ? <><User size={14} /> {placement.mentorName}</> : <><AlertTriangle size={14} /> Unassigned</>}
                                    </strong>
                                </div>
                            </div>
                        </div>
                    </div>

                    {/* Finance & Rebates */}
                    <div className="do-panel">
                        <div className="do-panel__head">
                            <h3><Landmark size={15} /> Finance & Rebates</h3>
                        </div>
                        <div className="do-panel__body" style={{ display: "flex", flexDirection: "column", gap: 10 }}>
                            <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center" }}>
                                <span style={{ fontSize: "0.8rem", color: "var(--do-muted)" }}>Monthly Base Stipend</span>
                                <strong style={{ fontSize: "0.88rem", color: "var(--do-ink)", textDecoration: placement.currentMonthEarnedStipend < (Number(placement.stipendAmount) || 0) ? 'line-through' : 'none' }}>
                                    {formatCurrency(placement.stipendAmount)} /mo
                                </strong>
                            </div>
                            {placement.currentMonthEarnedStipend < (Number(placement.stipendAmount) || 0) && (
                                <div className="do-modal__subject" style={{ borderLeftColor: '#dc2626', background: '#fef2f2', flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center' }}>
                                    <div>
                                        <span style={{ color: '#b91c1c' }}>Earned This Month</span>
                                        <p style={{ margin: '2px 0 0', fontSize: '0.7rem', color: '#991b1b' }}>
                                            Based on {placement.currentMonthApprovedDays} / {placement.expectedWorkingDaysThisMonth} expected days
                                        </p>
                                    </div>
                                    <strong style={{ fontSize: "1rem", color: "#dc2626" }}>{formatCurrency(placement.currentMonthEarnedStipend)}</strong>
                                </div>
                            )}
                            <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", paddingTop: 4 }}>
                                <span style={{ fontSize: "0.8rem", color: "var(--do-muted)" }}>SARS ETI Claim</span>
                                {placement.isEtiEligible && placement.etiMonthlyValue > 0 ? (
                                    <button type="button" onClick={() => onOpenEti(placement)} className="do-btn do-btn--accent do-btn--xs">
                                        <Coins size={12} /> {formatCurrency(placement.etiMonthlyValue)} /mo
                                    </button>
                                ) : (
                                    <span className="do-status do-t-neutral">Ineligible</span>
                                )}
                            </div>

                            <div style={{ paddingTop: 10, borderTop: "1px solid var(--do-line)", marginTop: 4 }}>
                                <div style={{ fontFamily: "var(--font-heading)", fontSize: "0.68rem", fontWeight: 700, color: "var(--do-muted)", textTransform: "uppercase", letterSpacing: "0.1em", marginBottom: 8 }}>
                                    Historical Payments Ledger
                                </div>
                                {isLoadingLedger ? (
                                    <div style={{ fontSize: "0.75rem", color: "var(--do-muted)", display: "flex", alignItems: "center", gap: 6 }}>
                                        <Loader2 size={12} className="spin" /> Loading records…
                                    </div>
                                ) : disbursements.length === 0 ? (
                                    <div style={{ fontSize: "0.75rem", color: "var(--do-muted)", fontStyle: "italic" }}>No disbursements logged yet.</div>
                                ) : (
                                    <div style={{ display: "flex", flexDirection: "column", gap: 6 }}>
                                        <div style={{ background: "var(--do-canvas)", border: "1px solid var(--do-line)", padding: 8, display: "flex", justifyContent: "space-between", alignItems: "center" }}>
                                            <div>
                                                <div style={{ fontSize: "0.76rem", fontWeight: 700, color: "var(--do-ink)" }}>{disbursements[0].monthYear}</div>
                                                <div style={{ fontSize: "0.65rem", color: "var(--do-muted)", fontFamily: "monospace" }}>{disbursements[0].bankReference}</div>
                                            </div>
                                            <div style={{ textAlign: "right" }}>
                                                <div style={{ fontSize: "0.85rem", fontWeight: 800, color: "var(--do-accent-deep)" }}>{formatCurrency(disbursements[0].netPayment)}</div>
                                                {disbursements[0].payslipEftUrl ? (
                                                    <a href={disbursements[0].payslipEftUrl} target="_blank" rel="noreferrer" style={{ fontSize: "0.65rem", color: "var(--do-ink)", textDecoration: "underline" }}>View PoP</a>
                                                ) : (
                                                    <span style={{ fontSize: "0.65rem", color: "var(--do-muted)" }}>Bulk Sync</span>
                                                )}
                                            </div>
                                        </div>
                                        {disbursements.length > 1 && (
                                            <div>
                                                <button type="button" onClick={() => setIsLedgerExpanded(!isLedgerExpanded)} className="do-btn do-btn--outline do-btn--xs" style={{ width: '100%', justifyContent: 'space-between' }}>
                                                    <span>{isLedgerExpanded ? "Hide older payments" : `View ${disbursements.length - 1} older payment(s)`}</span>
                                                    {isLedgerExpanded ? <ChevronUp size={13} /> : <ChevronDown size={13} />}
                                                </button>
                                                {isLedgerExpanded && (
                                                    <div style={{ display: "flex", flexDirection: "column", gap: 6, marginTop: 6, maxHeight: 150, overflowY: "auto" }}>
                                                        {disbursements.slice(1).map((d, i) => (
                                                            <div key={i} style={{ background: "var(--do-canvas)", border: "1px solid var(--do-line)", padding: 8, display: "flex", justifyContent: "space-between", alignItems: "center" }}>
                                                                <div>
                                                                    <div style={{ fontSize: "0.75rem", fontWeight: 700, color: "var(--do-ink)" }}>{d.monthYear}</div>
                                                                    <div style={{ fontSize: "0.65rem", color: "var(--do-muted)", fontFamily: "monospace" }}>{d.bankReference}</div>
                                                                </div>
                                                                <div style={{ textAlign: "right" }}>
                                                                    <div style={{ fontSize: "0.85rem", fontWeight: 800, color: "var(--do-accent-deep)" }}>{formatCurrency(d.netPayment)}</div>
                                                                </div>
                                                            </div>
                                                        ))}
                                                    </div>
                                                )}
                                            </div>
                                        )}
                                    </div>
                                )}
                            </div>
                        </div>
                    </div>

                    {/* Audit & Logbook Activity */}
                    <div className="do-panel">
                        <div className="do-panel__head">
                            <h3><Activity size={15} /> Audit & Logbook Activity</h3>
                        </div>
                        <div className="do-panel__body" style={{ display: "flex", flexDirection: "column", gap: 14 }}>
                            <div>
                                <div style={{ display: "flex", justifyContent: "space-between", fontSize: "0.78rem", color: "var(--do-muted)", marginBottom: 6, fontWeight: 600 }}>
                                    <span style={{ display: "flex", alignItems: "center", gap: 4 }}><Calendar size={13} /> Campus Attendance Ratio</span>
                                    <span style={{ color: placement.attendancePercentage >= 80 ? "var(--do-accent-deep)" : placement.attendancePercentage >= 50 ? "#b45309" : "#dc2626", fontWeight: 700 }}>{placement.attendancePercentage}%</span>
                                </div>
                                <div className="do-bar">
                                    <span style={{ width: `${placement.attendancePercentage}%`, background: placement.attendancePercentage >= 80 ? "var(--do-accent)" : placement.attendancePercentage >= 50 ? "#f59e0b" : "#dc2626" }} />
                                </div>
                            </div>
                            <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 8 }}>
                                <div className="do-modal__subject" style={{ borderLeftColor: 'var(--do-accent-deep)' }}>
                                    <span>Approved Hours</span>
                                    <strong style={{ color: 'var(--do-accent-deep)' }}>{Number(placement.approvedWpHours || 0).toFixed(1)} hrs</strong>
                                </div>
                                <div className="do-modal__subject" style={{ borderLeftColor: '#f59e0b' }}>
                                    <span>Waiting Mentor</span>
                                    <strong style={{ color: '#b45309' }}>{Number(placement.pendingWpHours || 0).toFixed(1)} hrs</strong>
                                </div>
                                <div className="do-modal__subject" style={{ borderLeftColor: '#dc2626' }}>
                                    <span>Rejected Logs</span>
                                    <strong style={{ color: '#dc2626' }}>{Number(placement.rejectedWpHours || 0).toFixed(1)} hrs</strong>
                                </div>
                                <div className="do-modal__subject">
                                    <span>Draft Logs</span>
                                    <strong>{Number(placement.draftWpHours || 0).toFixed(1)} hrs</strong>
                                </div>
                            </div>
                            <button type="button" className="do-btn do-btn--ink" onClick={() => onOpenLogs(placement)} style={{ width: "100%", justifyContent: "center" }}>
                                <FileText size={14} /> Open Complete Logbook Audit
                            </button>
                        </div>
                    </div>
                </div>
            </div>

            {showDisbursementModal && (
                <StipendDisbursementModal placement={placement} workplaceLogs={workplaceLogs} saHolidays={saHolidays} onClose={() => setShowDisbursementModal(false)} />
            )}

            {siteVisitTarget && (
                <LogSiteVisitModal
                    placementId={placement.id}
                    learnerId={placement.learnerId}
                    learnerName={placement.learnerName}
                    employerId={placement.employerId}
                    employerName={companyName}
                    mentorName={placement.mentorName}
                    trancheId={siteVisitTarget.trancheId}
                    requirementId={siteVisitTarget.req.id}
                    approvedWpHours={placement.approvedWpHours}
                    targetWpHours={1600}
                    onClose={() => setSiteVisitTarget(null)}
                    onSaved={() => {
                        toast.success("Site Visit Report Logged!");
                        setSiteVisitTarget(null);
                    }}
                />
            )}
        </div>,
        document.body
    );
};

export const CompanyInsightsView: React.FC<CompanyInsightsViewProps> = ({ company, onBack }) => {
    const { learners, staff, employers = [], cohorts = [], programmes = [], addStaff, fetchStaff } = useStore() as any;
    const placements = useStore(s => (s as unknown as { placements?: PlacementContract[] }).placements) || [];
    const { dockRef } = useStickyDockOffset();

    const toast = useToast();

    // TOGGLE STATES FOR HEAVY INSIGHTS
    const [showTaxBanner, setShowTaxBanner] = useState(false);
    const [showScorecardGrid, setShowScorecardGrid] = useState(false);
    const [showTaxGuideModal, setShowTaxGuideModal] = useState(false);

    const [attendanceRecords, setAttendanceRecords] = useState<any[]>([]);
    const [attendanceLogs, setAttendanceLogs] = useState<any[]>([]);
    const [workplaceLogs, setWorkplaceLogs] = useState<any[]>([]);
    const [isComplianceLoading, setIsComplianceLoading] = useState(true);
    const [saHolidays, setSaHolidays] = useState<string[]>([]);

    const [activeTab, setActiveTab] = useState<"active" | "history" | "all" | "action_required">("active");
    const [searchQuery, setSearchQuery] = useState("");
    const [showExportMenu, setShowExportMenu] = useState(false);

    const [etiBreakdownLearner, setEtiBreakdownLearner] = useState<EnrichedPlacement | null>(null);
    const [auditLearner, setAuditLearner] = useState<EnrichedPlacement | null>(null);
    const [drawerPlacement, setDrawerPlacement] = useState<EnrichedPlacement | null>(null);
    const [editingPlacement, setEditingPlacement] = useState<any | null>(null);

    const [isMentorModalOpen, setIsMentorModalOpen] = useState(false);
    const [activeMentorEmpId, setActiveMentorEmpId] = useState('');

    const menuRef = useRef<HTMLDivElement>(null);
    const [bulkJobId, setBulkJobId] = useState<string | null>(null);
    const [bulkJobStatus, setBulkJobStatus] = useState<{ status: string, completedTasks: number, totalTasks: number, downloadUrl?: string | null } | null>(null);
    const [isRequestingBulk, setIsRequestingBulk] = useState(false);
    const [hasAutoDownloaded, setHasAutoDownloaded] = useState(false);

    const [analyticsIntakeFilter, setAnalyticsIntakeFilter] = useState<string>("all");

    useEffect(() => {
        setAnalyticsIntakeFilter("all");
    }, [activeTab, searchQuery]);

    const companyPlacements = useMemo(() => placements.filter(p => p.employerId === company.id), [placements, company.id]);
    const companyMentors = useMemo(() => staff.filter((s: any) => s.role === "mentor" && s.employerId === company.id && s.status !== "archived"), [staff, company.id]);

    const placementLearnerIdsStr = useMemo(() => companyPlacements.map(p => p.learnerId).sort().join(","), [companyPlacements]);

    useEffect(() => {
        const fetchHolidays = async () => {
            try {
                const year = new Date().getFullYear();
                const res = await fetch(`https://date.nager.at/api/v3/PublicHolidays/${year}/ZA`);
                if (res.ok) setSaHolidays((await res.json()).map((h: any) => h.date));
            } catch (error) { console.error("Error fetching SA holidays:", error); }
        };
        fetchHolidays();
    }, []);

    const fetchDeepComplianceData = async () => {
        setIsComplianceLoading(true);
        try {
            const logsUnifiedMap = new Map<string, any>();
            const wpQueryEmp = query(collection(db, "workplace_logs"), where("employerId", "==", company.id));
            const wpSnapEmp = await getDocs(wpQueryEmp);
            wpSnapEmp.docs.forEach(d => logsUnifiedMap.set(d.id, { id: d.id, ...d.data() }));

            const relevantLearnerIds = new Set<string>();
            companyPlacements.forEach(p => {
                if (p.learnerId) relevantLearnerIds.add(String(p.learnerId).trim());
                const l = learners.find((x: any) => x.id === p.learnerId);
                if (l && l.idNumber && String(l.idNumber).trim() !== "") relevantLearnerIds.add(String(l.idNumber).trim());
            });

            const placementStudentPool = Array.from(relevantLearnerIds).filter(Boolean);
            for (let i = 0; i < placementStudentPool.length; i += 10) {
                const studentChunk = placementStudentPool.slice(i, i + 10);
                if (studentChunk.length === 0) continue;
                const wpQueryLearner = query(collection(db, "workplace_logs"), where("learnerId", "in", studentChunk));
                const wpSnapLearner = await getDocs(wpQueryLearner);
                wpSnapLearner.docs.forEach(d => logsUnifiedMap.set(d.id, { id: d.id, ...d.data() }));
            }
            setWorkplaceLogs(Array.from(logsUnifiedMap.values()));

            const relevantCohortIds = new Set<string>();
            companyPlacements.forEach(p => { if (p.cohortId) relevantCohortIds.add(p.cohortId); });
            const cohortIdsArray = Array.from(relevantCohortIds);
            let fetchedAttLogs: any[] = [];
            let fetchedAttRecords: any[] = [];
            for (const cId of cohortIdsArray) {
                if (!cId) continue;
                const logsQ = query(collection(db, "attendance_logs"), where("cohortId", "==", cId));
                const recsQ = query(collection(db, "attendance_records"), where("cohortId", "==", cId));
                const [lSnap, rSnap] = await Promise.all([getDocs(logsQ), getDocs(recsQ)]);
                fetchedAttLogs.push(...lSnap.docs.map(d => ({ id: d.id, ...d.data() })));
                fetchedAttRecords.push(...rSnap.docs.map(d => ({ id: d.id, ...d.data() })));
            }
            setAttendanceLogs(fetchedAttLogs);
            setAttendanceRecords(fetchedAttRecords);
        } catch (error) {
            console.error("Deep compliance fetch error:", error);
        } finally {
            setIsComplianceLoading(false);
        }
    };

    useEffect(() => {
        if (placementLearnerIdsStr.length > 0) fetchDeepComplianceData();
        else setIsComplianceLoading(false);
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [company.id, placementLearnerIdsStr]);

    const { activeCount, completedCount, droppedCount, missingContracts, nonCompliantCount } = useMemo<PlacementStats>(() => {
        let active = 0, completed = 0, dropped = 0, missing = 0, nonCompliant = 0;
        companyPlacements.forEach(p => {
            const placementRecord = p as PlacementContract & { compliance?: { isAgreementFullyExecuted?: boolean } };
            const statusLower = p.status.toLowerCase();
            if (statusLower.includes("active") || statusLower.includes("pending") || statusLower.includes("interview")) {
                active++;
                const isFullySigned = p.wblAgreementSigned || placementRecord.compliance?.isAgreementFullyExecuted;
                const hasMentor = !!(p.assignedMentorName || (placementRecord as any).mentorId);
                if (!isFullySigned) missing++;
                if (!isFullySigned || !hasMentor) nonCompliant++;
            }
            if (p.status === "Completed" || p.status === "absorbed_permanently") completed++;
            if (p.status === "Terminated") dropped++;
        });
        return { activeCount: active, completedCount: completed, droppedCount: dropped, missingContracts: missing, nonCompliantCount: nonCompliant };
    }, [companyPlacements]);

    const enrichedPlacements = useMemo<EnrichedPlacement[]>(() => {
        return companyPlacements.map(p => {
            const learner = learners.find((l: any) => l.id === p.learnerId) || ({} as Partial<DashboardLearner>);
            const placementRecord = p as PlacementContract & {
                placementType?: string;
                compliance?: { isAgreementFullyExecuted?: boolean; wblpaAgreementUrl?: string; employmentContractUrl?: string; slaUrl?: string; smeAgreementUrl?: string; dueDiligenceUrl?: string; bbbeeSpendCategory?: string; };
                bbbeeSpendCategory?: string; mentorId?: string; cohortId?: string;
            };

            const mentor = companyMentors.find((m: any) => (p.assignedMentorName && m.fullName === p.assignedMentorName) || (placementRecord.mentorId && m.id === placementRecord.mentorId)) || ({} as Partial<StaffMember>);
            const extendedLearner = learner as Partial<DashboardLearner> & { equityGroup?: string; disabilityStatus?: string; };
            const equity = learner.demographics?.equityCode || extendedLearner.equityGroup || "Unknown";
            const disability = learner.demographics?.disabilityStatusCode || extendedLearner.disabilityStatus || "No Disability";

            let isEtiEligible = false, isFemale = false, isYouth = true;
            if (learner.idNumber && learner.idNumber.length >= 13) {
                const yearNum = parseInt(learner.idNumber.substring(0, 2), 10);
                const birthYear = yearNum > 30 ? 1900 + yearNum : 2000 + yearNum;
                const age = new Date().getFullYear() - birthYear;
                if (age >= 18 && age <= 29) isEtiEligible = true;
                if (age > 35) isYouth = false;
                const genderDigit = parseInt(learner.idNumber.substring(6, 7), 10);
                if (genderDigit >= 0 && genderDigit <= 4) isFemale = true;
            } else if ((learner.demographics as any)?.genderCode === "F" || (extendedLearner as any).gender === "Female") {
                isFemale = true;
            }

            const monthsDuration = moment(p.endDate).diff(moment(p.startDate), "months", true);
            const verifiedTimeline = monthsDuration > 0 ? monthsDuration : 12;

            let etiMonthlyValue = 0;
            const wage = Number(p.stipendAmount) || 0;
            if (isEtiEligible && wage > 0) {
                if (wage < 2000) etiMonthlyValue = wage * 0.75;
                else if (wage >= 2000 && wage <= 4499) etiMonthlyValue = 1500;
                else if (wage >= 4500 && wage < 6500) etiMonthlyValue = Math.max(1500 - 0.75 * (wage - 4500), 0);
            }

            const hasDisability = disability !== "No Disability" && disability !== "None" && disability !== "N/A" && disability !== "No" && disability !== "N";
            const s12hAllowanceTotal = hasDisability ? 120000 : 80000;
            const cohortId = learner.cohortId || placementRecord.cohortId;
            const safeLearnerId = String(p.learnerId || "").trim().toLowerCase();
            const safeIdNumber = String(learner.idNumber || "").trim().toLowerCase();

            let attendancePercentage = 0;
            if (cohortId) {
                const learnerAttRecords = attendanceRecords.filter((r: any) => r.cohortId === cohortId && (String(r.learnerId).trim().toLowerCase() === safeLearnerId || String(r.learnerId).trim().toLowerCase() === safeIdNumber));
                const learnerAttPresent = learnerAttRecords.filter((r: any) => r.status === "Present" || r.status === "Partial").length;
                const cohortTotalSessions = attendanceLogs.filter((l: any) => l.cohortId === cohortId).length;
                attendancePercentage = cohortTotalSessions > 0 ? Math.round((learnerAttPresent / cohortTotalSessions) * 100) : 0;
            }

            const learnerWpLogs = workplaceLogs.filter((l: any) => {
                const logLId = String(l.learnerId || "").trim().toLowerCase();
                return (safeLearnerId !== "" && logLId === safeLearnerId) || (safeIdNumber !== "" && logLId === safeIdNumber);
            });

            const approvedWpHours = learnerWpLogs.reduce((sum: number, l: any) => String(l.status || "").trim().toLowerCase() === "approved" ? sum + (Number(l.totalHours) || 0) : sum, 0);
            const pendingWpHours = learnerWpLogs.reduce((sum: number, l: any) => (String(l.status || "").trim().toLowerCase() === "pending_mentor_approval" || String(l.status || "").trim().toLowerCase() === "pending") ? sum + (Number(l.totalHours) || 0) : sum, 0);
            const rejectedWpHours = learnerWpLogs.reduce((sum: number, l: any) => String(l.status || "").trim().toLowerCase() === "rejected" ? sum + (Number(l.totalHours) || 0) : sum, 0);
            const draftWpHours = learnerWpLogs.reduce((sum: number, l: any) => (String(l.status || "").trim().toLowerCase() === "draft" || String(l.status || "").trim().toLowerCase() === "") ? sum + (Number(l.totalHours) || 0) : sum, 0);

            const currentYear = moment().year();
            const currentMonth = moment().month();
            const currentMonthStr = moment().format('YYYY-MM');
            const expectedWorkingDaysThisMonth = getSAWorkingDaysInMonth(currentYear, currentMonth, saHolidays);
            const currentMonthWpLogs = learnerWpLogs.filter((l: any) => l.dateString && l.dateString.startsWith(currentMonthStr));
            const approvedDatesThisMonth = new Set(currentMonthWpLogs.filter((l: any) => String(l.status || "").trim().toLowerCase() === "approved").map((l: any) => l.dateString));
            const currentMonthApprovedDays = approvedDatesThisMonth.size;

            let currentMonthEarnedStipend = wage;
            if (expectedWorkingDaysThisMonth > 0 && wage > 0) {
                const calculatedProRata = (currentMonthApprovedDays / expectedWorkingDaysThisMonth) * wage;
                currentMonthEarnedStipend = Math.round(Math.min(calculatedProRata, wage) * 100) / 100;
            }

            let idUrl = learner.documents?.idDocument || learner.idUrl || learner.idDocumentUrl || "";
            let wblpaUrl = placementRecord.compliance?.wblpaAgreementUrl || p.wblAgreementUrl || "";
            let empContractUrl = placementRecord.compliance?.employmentContractUrl || "";
            let slaUrl = placementRecord.compliance?.slaUrl || "";
            let qualUrl = learner.documents?.qualification || "";
            let affidavitUrl = learner.documents?.affidavit || "";
            let smeAgreUrl = placementRecord.compliance?.smeAgreementUrl || "";
            let dueDilUrl = placementRecord.compliance?.dueDiligenceUrl || "";
            let bankUrl = learner.documents?.bankLetter || "";

            const learnerUserDoc = (useStore.getState() as any).users?.find((u: any) => u.id === learner.authUid) || {};
            const arraysToScan = [...(learner.uploadedDocuments || []), ...((p as any).uploadedDocuments || []), ...(learnerUserDoc?.uploadedDocuments || [])];
            arraysToScan.forEach((doc: any) => {
                const docId = String(doc.id || "").toLowerCase();
                const name = String(doc.name || "").toLowerCase();
                if (!idUrl && (docId === "id" || name.includes("id") || name.includes("identity") || name.includes("passport"))) idUrl = doc.url;
                if (!wblpaUrl && (docId === "wblpa" || docId === "contract" || name.includes("contract") || name.includes("wblpa") || name.includes("agreement"))) wblpaUrl = doc.url;
                if (!empContractUrl && (docId === "emp_contract" || name.includes("employment"))) empContractUrl = doc.url;
                if (!slaUrl && (docId === "sla" || name.includes("sla"))) slaUrl = doc.url;
                if (!qualUrl && (docId === "qualification" || name.includes("qualification") || name.includes("certificate"))) qualUrl = doc.url;
                if (!affidavitUrl && (docId === "affidavit" || name.includes("affidavit"))) affidavitUrl = doc.url;
                if (!smeAgreUrl && (docId === "sme_agreement" || name.includes("host") || name.includes("sme"))) smeAgreUrl = doc.url;
                if (!dueDilUrl && (docId === "due_diligence" || name.includes("diligence"))) dueDilUrl = doc.url;
                if (!bankUrl && (docId === "bank" || name.includes("bank"))) bankUrl = doc.url;
            });

            const hasMentorAssigned = !!(p.assignedMentorName || placementRecord.mentorId || mentor.id);
            const complianceItems: EnrichedPlacement["complianceItems"] = [
                { key: 'idDoc', label: 'Certified ID Document', isComplete: !!idUrl, isRequired: true, url: idUrl, actionType: 'upload', dbTarget: 'learner' },
                { key: 'wblpa', label: 'WBLPA Contract', isComplete: !!wblpaUrl, isRequired: true, url: wblpaUrl, actionType: 'upload', dbTarget: 'placement' },
                { key: 'empContract', label: 'Employment Contract', isComplete: !!empContractUrl, isRequired: true, url: empContractUrl, actionType: 'upload', dbTarget: 'placement' },
                { key: 'mentor', label: 'Workplace Mentor Assigned', isComplete: hasMentorAssigned, isRequired: true, actionType: 'assign', dbTarget: 'placement' },
                { key: 'sla', label: 'Service Level Agreement (SLA)', isComplete: !!slaUrl, isRequired: false, url: slaUrl, actionType: 'upload', dbTarget: 'placement' },
                { key: 'qualification', label: 'Highest Qualification', isComplete: !!qualUrl, isRequired: false, url: qualUrl, actionType: 'upload', dbTarget: 'learner' },
                { key: 'affidavit', label: 'Sworn Affidavit', isComplete: !!affidavitUrl, isRequired: false, url: affidavitUrl, actionType: 'upload', dbTarget: 'learner' },
                { key: 'smeAgreement', label: 'Host Company Agreement', isComplete: !!smeAgreUrl, isRequired: false, url: smeAgreUrl, actionType: 'upload', dbTarget: 'placement' },
                { key: 'dueDiligence', label: 'SME Due Diligence Report', isComplete: !!dueDilUrl, isRequired: false, url: dueDilUrl, actionType: 'upload', dbTarget: 'placement' },
                { key: 'bankLetter', label: 'Bank Confirmation Letter', isComplete: !!bankUrl, isRequired: false, url: bankUrl, actionType: 'upload', dbTarget: 'learner' }
            ];

            const requiredItems = complianceItems.filter(i => i.isRequired);
            const completedRequiredCount = requiredItems.filter(i => i.isComplete).length;
            const complianceScore = Math.round((completedRequiredCount / requiredItems.length) * 100);

            return {
                ...p,
                placementType: placementRecord.placementType || "QCTO Workplace Module",
                bbbeeSpendCategory: placementRecord.compliance?.bbbeeSpendCategory || placementRecord.bbbeeSpendCategory || "Uncategorized",
                compliance: {
                    isAgreementFullyExecuted: typeof placementRecord.compliance?.isAgreementFullyExecuted === "boolean" ? placementRecord.compliance.isAgreementFullyExecuted : p.wblAgreementSigned,
                    wblpaAgreementUrl: wblpaUrl, employmentContractUrl: empContractUrl, slaUrl: slaUrl, smeAgreementUrl: smeAgreUrl, dueDiligenceUrl: dueDilUrl
                },
                complianceScore,
                complianceItems,
                employerName: company.name,
                learnerName: learner.fullName || "Unknown Learner",
                idNumber: learner.idNumber || "—",
                equityGroup: equity,
                isFemale,
                isYouth,
                hasDisability,
                mentorName: mentor.fullName || p.assignedMentorName || "Unassigned",
                hasMentor: hasMentorAssigned,
                isEtiEligible,
                etiMonthlyValue,
                complianceSchema: placementRecord.complianceSchema,
                evidenceMap: placementRecord.evidenceMap,
                projectedStipendSpend: wage * verifiedTimeline,
                s12hAllowanceTotal,
                attendancePercentage,
                approvedWpHours,
                pendingWpHours,
                rejectedWpHours,
                draftWpHours,
                currentMonthApprovedDays,
                expectedWorkingDaysThisMonth,
                currentMonthEarnedStipend
            };
        }).sort((a, b) => new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime());
    }, [companyPlacements, learners, companyMentors, attendanceRecords, attendanceLogs, workplaceLogs, saHolidays, company.name]);

    const displayedPlacements = useMemo(() => {
        return enrichedPlacements.filter(p => {
            const sLower = p.status.toLowerCase();
            if (activeTab === "action_required" && p.complianceScore === 100) return false;
            if (activeTab === "active" && !sLower.includes("active") && !sLower.includes("pending") && !sLower.includes("interview")) return false;
            if (activeTab === "history" && !sLower.includes("complete") && !sLower.includes("terminate") && !sLower.includes("absorb")) return false;
            if (searchQuery) {
                const q = searchQuery.toLowerCase();
                if (!p.learnerName.toLowerCase().includes(q) && !p.idNumber.includes(q)) return false;
            }
            return true;
        });
    }, [enrichedPlacements, activeTab, searchQuery]);

    const groupedPlacements = useMemo(() => {
        const groups: Record<string, EnrichedPlacement[]> = {};
        displayedPlacements.forEach(p => {
            const schemaName = p.complianceSchema?.schemaName || p.placementType || "Uncategorized Placement";
            const intake = p.startDate ? moment(p.startDate).format("MMMM YYYY") : "Unknown Intake";
            const key = `${schemaName} - Intake: ${intake}`;
            if (!groups[key]) groups[key] = [];
            groups[key].push(p);
        });
        return groups;
    }, [displayedPlacements]);

    const [expandedGroups, setExpandedGroups] = useState<Record<string, boolean>>({});
    const toggleGroup = (key: string) => setExpandedGroups(prev => ({ ...prev, [key]: prev[key] === undefined ? false : !prev[key] }));
    const isGroupExpanded = (key: string) => expandedGroups[key] !== false;

    const analyticsPlacements = useMemo(() => {
        if (analyticsIntakeFilter === "all") return displayedPlacements;
        return displayedPlacements.filter(p => {
            const schemaName = p.complianceSchema?.schemaName || p.placementType || "Uncategorized Placement";
            const intake = p.startDate ? moment(p.startDate).format("MMMM YYYY") : "Unknown Intake";
            const key = `${schemaName} - Intake: ${intake}`;
            return key === analyticsIntakeFilter;
        });
    }, [displayedPlacements, analyticsIntakeFilter]);

    const cohortTranches = useMemo(() => {
        const groups: Record<string, { key: string, title: string, intake: string, schema: ComplianceSchema, placements: EnrichedPlacement[], tranchesProgress: any[] }> = {};

        displayedPlacements.forEach(p => {
            const statusLower = p.status.toLowerCase();
            const isLive = statusLower.includes("active") || statusLower.includes("pending") || statusLower.includes("interview");
            if (!isLive || !p.complianceSchema || !p.complianceSchema.tranches) return;

            const schemaName = p.complianceSchema.schemaName || p.placementType || "Unnamed Protocol";
            const intakeStr = p.startDate ? moment(p.startDate).format("MMMM YYYY") : "Unknown Intake";
            const groupKey = `${schemaName}_${intakeStr}`;

            if (!groups[groupKey]) {
                groups[groupKey] = {
                    key: groupKey,
                    title: schemaName,
                    intake: intakeStr,
                    schema: p.complianceSchema,
                    placements: [],
                    tranchesProgress: []
                };
            }
            groups[groupKey].placements.push(p);
        });

        Object.values(groups).forEach(group => {
            const totalLearners = group.placements.length;
            group.tranchesProgress = group.schema.tranches.map(tranche => {
                let completedCount = 0;
                group.placements.forEach(ep => {
                    const em = ep.evidenceMap || {};
                    const isComplete = tranche.requirements.every((req: any) => {
                        if (!req.required) return true;
                        return !!em[`${tranche.trancheId}_${req.id}`];
                    });
                    if (isComplete) completedCount++;
                });

                return {
                    ...tranche,
                    completedCount,
                    totalLearners,
                    isReady: completedCount === totalLearners && totalLearners > 0
                };
            });
        });

        return Object.values(groups).sort((a, b) => new Date(b.placements[0]?.createdAt).getTime() - new Date(a.placements[0]?.createdAt).getTime());
    }, [displayedPlacements]);

    const complianceMetrics = useMemo<ComplianceMetricsData>(() => {
        let blackACI = 0, blackFemale = 0, disabilityCount = 0, youthCount = 0;
        let monthlyEtiSum = 0, accumulatedSpend = 0, totalS12hProjected = 0, activeEtiYielders = 0;
        let totalFemale = 0, totalMale = 0, absorbedFemale = 0, absorbedMale = 0;
        let raceCounts = { African: 0, Coloured: 0, Indian: 0, White: 0, Other: 0 };
        let mentorLoad: Record<string, number> = {};

        let localActiveCount = 0;
        let localCompletedCount = 0;

        analyticsPlacements.forEach(p => {
            const statusLower = p.status.toLowerCase();
            const isLive = statusLower.includes("active") || statusLower.includes("pending") || statusLower.includes("interview");
            const isAbsorbed = p.isAbsorbedPostPlacement || statusLower.includes("absorb") || (p as any).isAbsorbed;

            if (isLive) localActiveCount++;
            if (statusLower.includes("complete") || isAbsorbed) localCompletedCount++;

            if (isLive && p.hasMentor) mentorLoad[p.mentorName] = (mentorLoad[p.mentorName] || 0) + 1;

            const eq = p.equityGroup.trim().toLowerCase();
            if (eq.includes("african") || eq === "black" || eq === "ba") { raceCounts.African++; blackACI++; if (p.isFemale) blackFemale++; }
            else if (eq.includes("coloured") || eq === "bc") { raceCounts.Coloured++; blackACI++; if (p.isFemale) blackFemale++; }
            else if (eq.includes("indian") || eq === "bi") { raceCounts.Indian++; blackACI++; if (p.isFemale) blackFemale++; }
            else if (eq.includes("white") || eq === "w") { raceCounts.White++; }
            else { raceCounts.Other++; }

            if (p.isFemale) totalFemale++; else totalMale++;
            if (p.isYouth) youthCount++;
            if (isAbsorbed) { if (p.isFemale) absorbedFemale++; else absorbedMale++; }
            if (p.hasDisability) disabilityCount++;

            if (isLive) {
                if (p.etiMonthlyValue > 0) activeEtiYielders++;
                monthlyEtiSum += p.etiMonthlyValue;
                accumulatedSpend += p.projectedStipendSpend;
            }
            if (isLive || statusLower.includes("complete") || statusLower.includes("absorb")) {
                totalS12hProjected += p.s12hAllowanceTotal;
            }
        });

        const overloadedMentors = Object.entries(mentorLoad).filter(([_, count]) => count > 4).length;
        const baseLength = analyticsPlacements.length;

        return {
            transformationPercentage: baseLength > 0 ? Math.round((blackACI / baseLength) * 100) : 0,
            disabilityPercentage: baseLength > 0 ? Math.round((disabilityCount / baseLength) * 100) : 0,
            disabilityCount,
            youthPercentage: baseLength > 0 ? Math.round((youthCount / baseLength) * 100) : 0,
            youthCount,
            etiYieldPercentage: localActiveCount > 0 ? Math.round((activeEtiYielders / localActiveCount) * 100) : 0,
            monthlyETITotal: monthlyEtiSum,
            annualizedETIEstimate: monthlyEtiSum * 12,
            absorptionRate: localCompletedCount > 0 ? Math.round(((absorbedFemale + absorbedMale) / localCompletedCount) * 100) : 0,
            totalProjectedSpend: accumulatedSpend,
            totalS12hProjected,
            totalFemale,
            totalMale,
            absorbedFemale,
            absorbedMale,
            raceCounts,
            overloadedMentors,
        };
    }, [analyticsPlacements]);

    const formatCurrency = (val?: number | string | null) =>
        new Intl.NumberFormat("en-ZA", { style: "currency", currency: "ZAR", maximumFractionDigits: 0 }).format(Number(val) || 0);
    const formatDate = (dateStr: any) => dateStr ? moment(dateStr).format("DD MMM YYYY") : "—";

    const handleExportExcel = () => {
        const data = displayedPlacements.map(p => ({
            "Learner Name": p.learnerName, "ID Number": p.idNumber, "Race (EE Code)": p.equityGroup,
            Gender: p.isFemale ? "Female" : "Male", "Placement Type": p.placementType,
            "Monthly Stipend": Number(p.stipendAmount || 0).toFixed(2),
            "ETI Claim Value": p.etiMonthlyValue > 0 ? `Yes (R${Number(p.etiMonthlyValue).toFixed(2)}/mo)` : "No",
            "Compliance Score": `${p.complianceScore}%`,
            "Start Date": p.startDate ? moment(p.startDate).format("YYYY-MM-DD") : "—",
            "Expected End Date": p.endDate ? moment(p.endDate).format("YYYY-MM-DD") : "—",
            "Assigned Mentor": p.mentorName, "Operational Status": p.status.toUpperCase(),
        }));
        if (data.length === 0) return;
        const worksheet = XLSX.utils.json_to_sheet(data);
        const workbook = XLSX.utils.book_new();
        XLSX.utils.book_append_sheet(workbook, worksheet, "Placements Ledger");
        XLSX.writeFile(workbook, `${company.name.replace(/[^a-zA-Z0-9]/g, "_")}_${activeTab}_ledger.xlsx`);
        setShowExportMenu(false);
    };

    const handleExportCSV = () => {
        const data = displayedPlacements.map(p => ({
            "Learner Name": p.learnerName, "ID Number": p.idNumber, "Placement Type": p.placementType,
            "Compliance Score": `${p.complianceScore}%`, "Operational Status": p.status.toUpperCase(),
        }));
        if (data.length === 0) return;
        const headers = Object.keys(data[0]);
        const csvRows = data.map(row => headers.map(header => `"${(row as Record<string, unknown>)[header]}"`).join(","));
        const blob = new Blob([[headers.join(","), ...csvRows].join("\n")], { type: "text/csv;charset=utf-8;" });
        const link = document.createElement("a");
        link.href = URL.createObjectURL(blob);
        link.setAttribute("download", `${company.name.replace(/[^a-zA-Z0-9]/g, "_")}_${activeTab}_ledger.csv`);
        document.body.appendChild(link);
        link.click();
        document.body.removeChild(link);
        setShowExportMenu(false);
    };

    const handleTriggerBulkExport = async () => {
        if (displayedPlacements.length === 0) return;
        setIsRequestingBulk(true);
        setShowExportMenu(false);
        try {
            const fns = getFunctions();
            const requestBulkAuditPacks = httpsCallable(fns, "requestBulkAuditPacks");
            const payloadPlacements = displayedPlacements.map(p => ({ learnerId: p.learnerId, placementId: p.id, learnerName: p.learnerName, idNumber: p.idNumber, mentorName: p.mentorName }));
            const response = await requestBulkAuditPacks({ companyId: company.id, companyName: company.name, placements: payloadPlacements });
            const data = response.data as { success: boolean, jobId: string };
            if (data.success && data.jobId) setBulkJobId(data.jobId);
        } catch (error) {
            console.error("Failed to start bulk export:", error);
            toast.error("Failed to start bulk export process. Check console for details.");
        } finally {
            setIsRequestingBulk(false);
        }
    };

    const handleTriggerTrancheClaim = async (group: any, tranche: any) => {
        if (!tranche.isReady) {
            toast.error("Cannot claim until all active learners have completed the requirements.");
            return;
        }
        setIsRequestingBulk(true);
        try {
            const fns = getFunctions();
            const requestBulkAuditPacks = httpsCallable(fns, "requestBulkAuditPacks");
            const payloadPlacements = group.placements.map((p: any) => ({
                learnerId: p.learnerId, placementId: p.id, learnerName: p.learnerName, idNumber: p.idNumber, mentorName: p.mentorName
            }));

            const response = await requestBulkAuditPacks({
                companyId: company.id,
                companyName: company.name,
                placements: payloadPlacements,
                trancheFilter: {
                    schemaId: group.schema.schemaId,
                    trancheId: tranche.trancheId,
                    trancheTitle: tranche.title
                }
            });
            const data = response.data as { success: boolean, jobId: string };
            if (data.success && data.jobId) {
                setBulkJobId(data.jobId);
                toast.success("Master Tranche Claim compilation started!");
            }
        } catch (error) {
            console.error("Bulk Tranche Claim failed:", error);
            toast.error("Failed to start Master Tranche Claim process.");
        } finally {
            setIsRequestingBulk(false);
        }
    };

    const handleTriggerFullCohortClaim = async (group: any) => {
        setIsRequestingBulk(true);
        try {
            const fns = getFunctions();
            const requestBulkAuditPacks = httpsCallable(fns, "requestBulkAuditPacks");
            const payloadPlacements = group.placements.map((p: any) => ({
                learnerId: p.learnerId, placementId: p.id, learnerName: p.learnerName, idNumber: p.idNumber, mentorName: p.mentorName
            }));

            const response = await requestBulkAuditPacks({
                companyId: company.id,
                companyName: company.name,
                placements: payloadPlacements
            });
            const data = response.data as { success: boolean, jobId: string };
            if (data.success && data.jobId) {
                setBulkJobId(data.jobId);
                toast.success("Complete Cohort Portfolio compilation started!");
            }
        } catch (error) {
            console.error("Bulk Complete Claim failed:", error);
            toast.error("Failed to start Complete Cohort Claim process.");
        } finally {
            setIsRequestingBulk(false);
        }
    };

    useEffect(() => {
        if (!bulkJobId) return;
        const unsubscribe = onSnapshot(doc(db, "compliance_jobs", bulkJobId), (docSnap) => {
            if (docSnap.exists()) {
                const data = docSnap.data() as any;
                setBulkJobStatus({ status: data.status, completedTasks: data.completedTasks || 0, totalTasks: data.totalTasks || 0, downloadUrl: data.downloadUrl || null });
                if (data.status === "complete" && data.downloadUrl && !hasAutoDownloaded) {
                    setHasAutoDownloaded(true);
                    const link = document.createElement("a");
                    link.href = data.downloadUrl;
                    link.target = "_blank";
                    link.download = "Audit_Pack.zip";
                    document.body.appendChild(link);
                    link.click();
                    document.body.removeChild(link);
                }
            }
        });
        return () => unsubscribe();
    }, [bulkJobId, hasAutoDownloaded]);

    const totalTaxPotential = useMemo(() => {
        const activePlacements = analyticsPlacements.filter(p => {
            const s = p.status.toLowerCase();
            return s.includes("active") || s.includes("pending") || s.includes("interview");
        });
        const eligibleEtiLearners = activePlacements.filter(p => p.isEtiEligible && (Number(p.stipendAmount) || 0) > 0);
        const monthlyEti = eligibleEtiLearners.reduce((sum, p) => sum + (p.etiMonthlyValue || 0), 0);
        const annualEti = monthlyEti * 12;
        const totalS12h = analyticsPlacements.reduce((sum, p) => sum + (p.s12hAllowanceTotal || 0), 0);
        return annualEti + totalS12h;
    }, [analyticsPlacements]);

    const internCapacity = (company as any).internCapacity || Math.max(activeCount, 1);
    const capacityPct = internCapacity > 0 ? Math.min(100, Math.round((activeCount / internCapacity) * 100)) : 0;
    const complianceReadyCount = Math.max(activeCount - nonCompliantCount, 0);
    const compliancePct = activeCount > 0 ? Math.round((complianceReadyCount / activeCount) * 100) : 100;
    const totalRecords = companyPlacements.length;
    const completionPct = totalRecords > 0 ? Math.round((completedCount / totalRecords) * 100) : 0;

    return (
        <div className="do-page do-reg-page" style={{ padding: 0 }}>
            <ToastContainer toasts={toast.toasts} onClose={toast.closeToast} />

            {showTaxGuideModal && <TaxAdvisoryModal companyName={company.name} onClose={() => setShowTaxGuideModal(false)} />}

            {etiBreakdownLearner && <EtiBreakdownModal learner={etiBreakdownLearner} onClose={() => setEtiBreakdownLearner(null)} />}
            {auditLearner && <LogbookAuditModal auditLearner={auditLearner} workplaceLogs={workplaceLogs} onClose={() => setAuditLearner(null)} />}
            {drawerPlacement && (
                <PlacementDetailsDrawer
                    placement={drawerPlacement}
                    companyName={company.name}
                    workplaceLogs={workplaceLogs}
                    saHolidays={saHolidays}
                    onClose={() => setDrawerPlacement(null)}
                    onOpenEti={setEtiBreakdownLearner}
                    onOpenLogs={setAuditLearner}
                    onEditPlacement={p => setEditingPlacement(p)}
                />
            )}

            {editingPlacement && (
                <PlacementMasterModal
                    editPlacement={editingPlacement}
                    employers={employers.length > 0 ? employers : [company]}
                    mentors={companyMentors}
                    learners={learners}
                    placements={placements}
                    cohorts={cohorts}
                    programmes={programmes}
                    onClose={() => setEditingPlacement(null)}
                    onSaved={() => fetchDeepComplianceData()}
                    onAddNewMentor={(empId) => {
                        setActiveMentorEmpId(empId);
                        setIsMentorModalOpen(true);
                    }}
                />
            )}

            {isMentorModalOpen && (
                <MentorModal
                    employerId={activeMentorEmpId}
                    editing={null}
                    onClose={() => setIsMentorModalOpen(false)}
                    onSaved={async () => { if (fetchStaff) await fetchStaff(true); }}
                    addStaff={addStaff}
                />
            )}

            {/* ── LAYER 1 · HERO ── */}
            <header className="do-hero">
                <div className="do-hero__left">
                    <div className="do-hero__icon"><Briefcase size={28} /></div>
                    <div>
                        <div style={{ display: 'flex', alignItems: 'center', gap: 10, marginBottom: 4 }}>
                            <button type="button" onClick={onBack} className="do-hero__back">
                                <ChevronLeft size={13} /> Back to Partners
                            </button>
                            <span className="do-hero__eyebrow" style={{ margin: 0 }}>Host Company Profile</span>
                        </div>
                        <h1 className="do-hero__title">{company.name}</h1>
                        <p className="do-hero__sub">
                            {company.physicalAddress || "Address not on file"}
                            {company.registrationNumber ? ` · Reg: ${company.registrationNumber}` : ""}
                            {company.contactEmail ? ` · ${company.contactEmail}` : ""}
                        </p>
                    </div>
                </div>

                <div className="do-hero__right">
                    <span className={`do-pill ${nonCompliantCount > 0 ? 'is-warn' : 'is-ok'}`}>
                        <CheckCircle size={12} /> {activeCount} Active Intern{activeCount !== 1 ? 's' : ''}
                    </span>

                    <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
                        {totalTaxPotential > 0 && (
                            <button
                                type="button"
                                onClick={() => setShowTaxBanner(!showTaxBanner)}
                                className={`do-btn ${showTaxBanner ? 'do-btn--accent' : 'do-btn--hero-ghost'}`}
                                title="Toggle SARS Tax Rebate Engine"
                            >
                                <Coins size={13} />
                                {formatCurrency(totalTaxPotential)} Tax Savings
                                {showTaxBanner ? <ChevronUp size={12} /> : <ChevronDown size={12} />}
                            </button>
                        )}

                        <button
                            type="button"
                            onClick={() => setShowScorecardGrid(!showScorecardGrid)}
                            className={`do-btn ${showScorecardGrid ? 'do-btn--accent' : 'do-btn--hero-ghost'}`}
                            title="Toggle Strategic Scorecard & Demographics"
                        >
                            <BarChart3 size={13} />
                            Scorecard Analytics
                            {showScorecardGrid ? <ChevronUp size={12} /> : <ChevronDown size={12} />}
                        </button>

                        <button
                            type="button"
                            className="do-btn do-btn--hero-ghost"
                            onClick={fetchDeepComplianceData}
                            disabled={isComplianceLoading}
                        >
                            <RefreshCw size={13} className={isComplianceLoading ? 'spin' : ''} /> Sync
                        </button>
                    </div>
                </div>
            </header>

            {/* ── LAYER 2 · FLOATING KPI CARDS ── */}
            <section className="do-actions" aria-label="Host Company Placement Metrics">
                <CompanyStatCard
                    index={0}
                    tone="ok"
                    icon={<Briefcase size={18} />}
                    label="Active Interns"
                    status={`${capacityPct}% capacity`}
                    value={activeCount}
                    pct={capacityPct}
                    ofText={`of ${internCapacity} seats`}
                    hint={`${companyMentors.length} workplace mentor${companyMentors.length !== 1 ? 's' : ''} assigned`}
                    onClick={() => setActiveTab("active")}
                />
                <CompanyStatCard
                    index={1}
                    tone={nonCompliantCount > 0 ? "crit" : "ok"}
                    icon={<ShieldCheck size={18} />}
                    label="Audit Readiness"
                    status={`${compliancePct}% ready`}
                    value={complianceReadyCount}
                    pct={compliancePct}
                    ofText={`of ${activeCount} active`}
                    hint={`${missingContracts} missing contract${missingContracts !== 1 ? 's' : ''} · ${nonCompliantCount} action item${nonCompliantCount !== 1 ? 's' : ''}`}
                    onClick={() => setActiveTab("action_required")}
                />
                <CompanyStatCard
                    index={2}
                    tone="info"
                    icon={<Award size={18} />}
                    label="Completed Programs"
                    status={`${completionPct}% graduated`}
                    value={completedCount}
                    pct={completionPct}
                    ofText={`of ${totalRecords} total`}
                    hint={`${droppedCount} dropped / terminated`}
                    onClick={() => setActiveTab("history")}
                />
            </section>

            {/* ── ANALYTICS SCOPE & EXPANDABLE PANELS ── */}
            {(showTaxBanner || showScorecardGrid) && (
                <div style={{ display: 'flex', justifyContent: 'flex-end', marginBottom: '1rem' }}>
                    <div className="do-field" style={{ borderLeft: '3px solid var(--do-ink)' }}>
                        <Filter size={13} />
                        <span>Analytics Scope:</span>
                        <select
                            value={analyticsIntakeFilter}
                            onChange={(e) => setAnalyticsIntakeFilter(e.target.value)}
                            style={{ maxWidth: 380 }}
                        >
                            <option value="all">Total Combined View ({displayedPlacements.length} Learners)</option>
                            {Object.entries(groupedPlacements).map(([key, group]) => (
                                <option key={key} value={key}>{key} ({group.length} Learners)</option>
                            ))}
                        </select>
                    </div>
                </div>
            )}

            {showTaxBanner && (
                <div style={{ marginBottom: '1.25rem' }}>
                    <UnclaimedEtiBanner
                        placements={analyticsPlacements}
                        companyName={company.name}
                        isSarsCompliant={(company as any).isSarsCompliant ?? false}
                        isClaimingEti={(company as any).isClaimingEti ?? false}
                        onFixComplianceClick={() => setShowTaxGuideModal(true)}
                    />
                </div>
            )}

            {showScorecardGrid && (
                <div style={{ marginBottom: '1.25rem' }}>
                    <ComplianceMetricsGrid complianceMetrics={complianceMetrics} formatCurrency={formatCurrency} />
                </div>
            )}

            {/* ── MASTER TRANCHE CONSOLE ── */}
            {cohortTranches.length > 0 && (
                <div className="do-panel" style={{ marginBottom: '1.25rem' }}>
                    <div className="do-panel__head">
                        <div>
                            <h3><Wallet size={16} /> Master Tranche Console</h3>
                            <span style={{ fontSize: '0.75rem', color: 'var(--do-muted)', display: 'block', marginTop: 3 }}>
                                Automated bulk claim compiler grouped by programme and intake date.
                            </span>
                        </div>
                        <span className="do-chip">{cohortTranches.length} Active Intake{cohortTranches.length !== 1 ? 's' : ''}</span>
                    </div>

                    <div className="do-panel__body" style={{ display: 'flex', flexDirection: 'column', gap: '1.25rem' }}>
                        {cohortTranches.map((group, idx) => (
                            <div key={idx} className="do-panel" style={{ borderTop: '3px solid var(--do-accent-deep)' }}>
                                <div className="do-panel__head" style={{ background: 'var(--do-canvas)', flexWrap: 'wrap', gap: 10 }}>
                                    <div>
                                        <h3><Calendar size={14} /> {group.title} · <span style={{ color: 'var(--do-accent-deep)' }}>{group.intake}</span></h3>
                                    </div>
                                    <div className="do-toolbar__right">
                                        <span className="do-chip">{group.placements.length} Learners</span>
                                        <button
                                            type="button"
                                            className="do-btn do-btn--outline do-btn--xs"
                                            onClick={() => handleTriggerFullCohortClaim(group)}
                                            disabled={isRequestingBulk}
                                        >
                                            {isRequestingBulk ? <Loader2 size={12} className="spin" /> : <Archive size={12} />}
                                            Export Full Portfolio (All Tranches)
                                        </button>
                                    </div>
                                </div>

                                <div className="do-panel__body" style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(260px, 1fr))', gap: '1rem' }}>
                                    {group.tranchesProgress.map((tranche: any, tIdx: number) => {
                                        const pendingLearners = tranche.totalLearners - tranche.completedCount;
                                        const tranchePct = tranche.totalLearners > 0
                                            ? Math.round((tranche.completedCount / tranche.totalLearners) * 100)
                                            : 0;

                                        return (
                                            <div
                                                key={tIdx}
                                                className={tranche.isReady ? 'do-t-ok' : 'do-t-warn'}
                                                style={{
                                                    background: tranche.isReady ? 'var(--do-accent-bg)' : 'var(--do-canvas)',
                                                    border: `1px solid ${tranche.isReady ? 'var(--t-line)' : 'var(--do-line)'}`,
                                                    borderLeft: `3px solid ${tranche.isReady ? 'var(--do-accent-deep)' : '#f59e0b'}`,
                                                    padding: '0.85rem 1rem',
                                                    display: 'flex',
                                                    flexDirection: 'column',
                                                    justifyContent: 'space-between',
                                                    gap: 10
                                                }}
                                            >
                                                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', gap: 8 }}>
                                                    <div>
                                                        <span style={{ fontFamily: 'var(--font-heading)', fontSize: '0.62rem', fontWeight: 700, letterSpacing: '0.1em', textTransform: 'uppercase', color: tranche.isReady ? 'var(--do-accent-deep)' : 'var(--do-muted)' }}>
                                                            Tranche {tIdx + 1}
                                                        </span>
                                                        <div style={{ fontSize: '0.84rem', fontWeight: 700, color: 'var(--do-ink)', marginTop: 2 }}>{tranche.title}</div>
                                                    </div>
                                                    <strong style={{ fontFamily: 'var(--font-heading)', fontSize: '1.1rem', color: tranche.isReady ? 'var(--do-accent-deep)' : '#b45309' }}>
                                                        {tranche.completedCount}/{tranche.totalLearners}
                                                    </strong>
                                                </div>

                                                <div className="do-bar">
                                                    <span style={{ width: `${tranchePct}%`, background: tranche.isReady ? 'var(--do-accent)' : '#f59e0b' }} />
                                                </div>

                                                <div>
                                                    <button
                                                        type="button"
                                                        className={`do-btn do-btn--xs ${tranche.isReady ? 'do-btn--accent' : 'do-btn--outline'}`}
                                                        onClick={() => handleTriggerTrancheClaim(group, tranche)}
                                                        disabled={!tranche.isReady || isRequestingBulk}
                                                        style={{ width: '100%', justifyContent: 'center' }}
                                                    >
                                                        {isRequestingBulk ? <Loader2 size={12} className="spin" /> : tranche.isReady ? <DownloadCloud size={12} /> : <AlertTriangle size={12} />}
                                                        {tranche.isReady ? 'Generate Master Claim (.zip)' : `Waiting on ${pendingLearners} Learner(s)`}
                                                    </button>
                                                    {!tranche.isReady && (
                                                        <div style={{ fontSize: '0.66rem', color: 'var(--do-muted)', textAlign: 'center', marginTop: 5, display: 'flex', alignItems: 'center', justifyContent: 'center', gap: 4 }}>
                                                            <Info size={10} /> Requires all {tranche.totalLearners} learners to upload evidence.
                                                        </div>
                                                    )}
                                                </div>
                                            </div>
                                        );
                                    })}
                                </div>
                            </div>
                        ))}
                    </div>
                </div>
            )}

            {/* ── LAYER 3 · STICKY CONTROL DOCK (Tabs + Search & Export Toolbar) ── */}
            <div ref={dockRef} className="do-sticky-dock">
                <div className="do-att-tabs" role="tablist">
                    <button
                        type="button"
                        className={`do-att-tab ${activeTab === "active" ? "is-active" : ""}`}
                        onClick={() => setActiveTab("active")}
                    >
                        <Users size={14} /> Active Interns <span className="do-chip">{activeCount}</span>
                    </button>
                    <button
                        type="button"
                        className={`do-att-tab ${activeTab === "action_required" ? "is-active" : ""}`}
                        onClick={() => setActiveTab("action_required")}
                    >
                        <AlertTriangle size={14} /> Action Required
                        {nonCompliantCount > 0 ? (
                            <span className="do-att-badge">{nonCompliantCount}</span>
                        ) : (
                            <span className="do-chip">0</span>
                        )}
                    </button>
                    <button
                        type="button"
                        className={`do-att-tab ${activeTab === "history" ? "is-active" : ""}`}
                        onClick={() => setActiveTab("history")}
                    >
                        <History size={14} /> History <span className="do-chip">{completedCount + droppedCount}</span>
                    </button>
                    <button
                        type="button"
                        className={`do-att-tab ${activeTab === "all" ? "is-active" : ""}`}
                        onClick={() => setActiveTab("all")}
                    >
                        <Briefcase size={14} /> All Records <span className="do-chip">{enrichedPlacements.length}</span>
                    </button>
                </div>

                <div className="do-toolbar">
                    <div className="do-toolbar__left" style={{ flex: 1 }}>
                        <div className="do-field" style={{ flex: '1 1 240px', maxWidth: 360 }}>
                            <Search size={14} />
                            <input
                                type="text"
                                placeholder="Search learner name or ID…"
                                value={searchQuery}
                                onChange={e => setSearchQuery(e.target.value)}
                                style={{ width: '100%' }}
                            />
                            {searchQuery && (
                                <button
                                    type="button"
                                    onClick={() => setSearchQuery("")}
                                    style={{ background: 'none', border: 'none', cursor: 'pointer', display: 'flex', padding: 0 }}
                                >
                                    <X size={13} color="var(--do-muted)" />
                                </button>
                            )}
                        </div>
                    </div>

                    <div className="do-toolbar__right">
                        <BulkStipendUploader
                            placements={displayedPlacements}
                            saHolidays={saHolidays}
                            onSuccess={() => { fetchDeepComplianceData(); }}
                        />

                        <div style={{ position: 'relative' }} ref={menuRef}>
                            <button
                                type="button"
                                onClick={() => setShowExportMenu(!showExportMenu)}
                                disabled={displayedPlacements.length === 0}
                                className="do-btn do-btn--outline"
                            >
                                <DownloadCloud size={14} /> Export
                            </button>
                            {showExportMenu && displayedPlacements.length > 0 && (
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
                                        minWidth: 230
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
                                        <FileText size={14} color="#0284c7" /> Download Data as CSV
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
                                        <FileSpreadsheet size={14} color="var(--do-accent-deep)" /> Download Data as Excel
                                    </button>
                                    <button
                                        type="button"
                                        onClick={handleTriggerBulkExport}
                                        disabled={isRequestingBulk || !!bulkJobId}
                                        style={{
                                            width: '100%',
                                            textAlign: 'left',
                                            padding: '9px 12px',
                                            background: 'var(--do-canvas)',
                                            border: 'none',
                                            cursor: (isRequestingBulk || !!bulkJobId) ? 'not-allowed' : 'pointer',
                                            display: 'flex',
                                            alignItems: 'center',
                                            gap: 8,
                                            fontSize: '0.78rem',
                                            color: 'var(--do-ink)',
                                            fontWeight: 700,
                                            opacity: (isRequestingBulk || !!bulkJobId) ? 0.5 : 1
                                        }}
                                    >
                                        <Archive size={14} color="var(--do-ink)" />
                                        {isRequestingBulk ? "Starting Job…" : "Generate Bulk SETA Pack (.zip)"}
                                    </button>
                                </div>
                            )}
                        </div>
                    </div>
                </div>
            </div>

            {/* ── LIVE BULK EXPORT BANNER ── */}
            {bulkJobStatus && (
                <div className="do-panel" style={{ marginTop: '1rem', borderTopColor: bulkJobStatus.status === 'complete' ? 'var(--do-accent-deep)' : 'var(--do-ink)' }}>
                    <div className="do-panel__head">
                        <h3>
                            {bulkJobStatus.status === "processing" || bulkJobStatus.status === "zipping"
                                ? <Loader2 size={15} className="spin" />
                                : <Archive size={15} />}
                            {bulkJobStatus.status === "processing"
                                ? "Compiling Bulk Audit Packs…"
                                : bulkJobStatus.status === "zipping"
                                    ? "Merging Cloud Stream…"
                                    : bulkJobStatus.status === "failed"
                                        ? "Bulk Export Job Failed"
                                        : "SETA Audit Pack Ready"}
                        </h3>
                        <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
                            <span className="do-chip">{bulkJobStatus.completedTasks} / {bulkJobStatus.totalTasks} Processed</span>
                            <button
                                type="button"
                                className="do-modal__close"
                                onClick={() => { setBulkJobId(null); setBulkJobStatus(null); setHasAutoDownloaded(false); }}
                            >
                                <X size={14} />
                            </button>
                        </div>
                    </div>
                    <div className="do-panel__body">
                        <div className="do-bar">
                            <span
                                style={{
                                    width: `${bulkJobStatus.totalTasks > 0 ? (bulkJobStatus.completedTasks / bulkJobStatus.totalTasks) * 100 : 0}%`,
                                    background: bulkJobStatus.status === "complete" ? "var(--do-accent)" : bulkJobStatus.status === "failed" ? "#dc2626" : "var(--do-ink)"
                                }}
                            />
                        </div>
                        {bulkJobStatus.status === "complete" && bulkJobStatus.downloadUrl && (
                            <a href={bulkJobStatus.downloadUrl} target="_blank" rel="noreferrer" className="do-btn do-btn--accent" style={{ marginTop: 10 }}>
                                <DownloadCloud size={14} /> Download Consolidated Audit Pack (.zip)
                            </a>
                        )}
                    </div>
                </div>
            )}

            {/* ── LAYER 4 · PLACEMENT LEDGER TABLE ── */}
            <div className="do-panel do-panel--sticky-table">
                <div className="do-panel__head">
                    <h3><Users size={16} /> Placement Ledger</h3>
                    <span className="do-chip">{displayedPlacements.length} Learner{displayedPlacements.length !== 1 ? 's' : ''}</span>
                </div>

                {isComplianceLoading && (
                    <div style={{ padding: '0.65rem 1.25rem', background: 'var(--do-tint)', borderBottom: '1px solid var(--do-line)', color: 'var(--do-ink)', fontSize: '0.78rem', fontWeight: 600, display: 'flex', alignItems: 'center', gap: 8 }}>
                        <Loader2 size={14} className="spin" /> Verifying deep compliance logs…
                    </div>
                )}

                <div className="do-table-scroll">
                    <table className="mlab-table do-table--fixed">
                        <colgroup>
                            <col style={{ width: '24%' }} />
                            <col style={{ width: '20%' }} />
                            <col style={{ width: '16%' }} />
                            <col style={{ width: '12%' }} />
                            <col style={{ width: '17%' }} />
                            <col style={{ width: '11%' }} />
                        </colgroup>
                        <thead>
                            <tr>
                                <th>Learner Profile</th>
                                <th>Placement Scope</th>
                                <th>Assigned Mentor</th>
                                <th>Status</th>
                                <th>Compliance Progress</th>
                                <th style={{ textAlign: 'right' }}>Actions</th>
                            </tr>
                        </thead>
                        <tbody>
                            {displayedPlacements.length > 0 ? (
                                Object.entries(groupedPlacements).map(([groupName, groupPlacements]) => (
                                    <React.Fragment key={groupName}>
                                        <tr
                                            onClick={() => toggleGroup(groupName)}
                                            style={{ cursor: 'pointer', background: 'var(--do-tint)', borderTop: '2px solid var(--do-line)' }}
                                        >
                                            <td colSpan={6} style={{ padding: '0.65rem 1rem' }}>
                                                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 8 }}>
                                                    <div style={{ display: 'flex', alignItems: 'center', gap: 8, fontFamily: 'var(--font-heading)', fontSize: '0.8rem', fontWeight: 700, letterSpacing: '0.06em', textTransform: 'uppercase', color: 'var(--do-ink)' }}>
                                                        {isGroupExpanded(groupName) ? <ChevronUp size={15} /> : <ChevronDown size={15} />}
                                                        <span>{groupName}</span>
                                                    </div>
                                                    <span className="do-chip">{groupPlacements.length} Learner{groupPlacements.length !== 1 ? 's' : ''}</span>
                                                </div>
                                            </td>
                                        </tr>

                                        {isGroupExpanded(groupName) && groupPlacements.map(p => {
                                            const statusLower = p.status.toLowerCase();
                                            const rowTone: Tone = p.complianceScore === 100
                                                ? 'do-t-ok' as any
                                                : statusLower.includes('terminate')
                                                    ? 'do-t-crit' as any
                                                    : 'do-t-warn' as any;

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

                                                    {/* 2. Placement Scope */}
                                                    <td>
                                                        <div className="do-cell-stack">
                                                            <span className="do-cell-stack__main">
                                                                {formatDate(p.startDate)} → {formatDate(p.endDate)}
                                                            </span>
                                                            <span className="do-cell-stack__sub">{p.placementType}</span>
                                                        </div>
                                                    </td>

                                                    {/* 3. Assigned Mentor */}
                                                    <td>
                                                        {p.hasMentor ? (
                                                            <span className="do-cell-stack__main" title={p.mentorName}>
                                                                <User size={12} color="var(--do-accent-deep)" /> {p.mentorName}
                                                            </span>
                                                        ) : (
                                                            <span className="do-status do-t-crit">
                                                                <AlertTriangle size={10} /> Unassigned
                                                            </span>
                                                        )}
                                                    </td>

                                                    {/* 4. Status */}
                                                    <td>
                                                        <span className={`do-status ${statusLower.includes("active") ? "do-t-ok" : statusLower.includes("terminate") ? "do-t-crit" : statusLower.includes("pending") ? "do-t-warn" : "do-t-neutral"}`}>
                                                            {p.status.replace("_", " ")}
                                                        </span>
                                                    </td>

                                                    {/* 5. Compliance Progress */}
                                                    <td>
                                                        <div className="do-cell-stack">
                                                            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', fontSize: '0.75rem', fontWeight: 700 }}>
                                                                <span style={{ color: p.complianceScore === 100 ? 'var(--do-accent-deep)' : '#b45309' }}>
                                                                    {p.complianceScore}%
                                                                </span>
                                                                <span style={{ color: 'var(--do-muted)', fontSize: '0.68rem' }}>
                                                                    {p.complianceScore === 100 ? 'Audit Ready' : 'Incomplete'}
                                                                </span>
                                                            </div>
                                                            <div className="do-bar">
                                                                <span style={{ width: `${p.complianceScore}%`, background: p.complianceScore === 100 ? 'var(--do-accent)' : '#f59e0b' }} />
                                                            </div>
                                                        </div>
                                                    </td>

                                                    {/* 6. Actions */}
                                                    <td style={{ textAlign: 'right' }}>
                                                        <div className="do-act-row">
                                                            <button
                                                                type="button"
                                                                onClick={() => setDrawerPlacement(p)}
                                                                className="do-btn do-btn--ink"
                                                            >
                                                                Review <ChevronRight size={13} />
                                                            </button>
                                                        </div>
                                                    </td>
                                                </tr>
                                            );
                                        })}
                                    </React.Fragment>
                                ))
                            ) : (
                                <tr>
                                    <td colSpan={6}>
                                        <div className="do-empty">
                                            No placement records match your current filters.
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
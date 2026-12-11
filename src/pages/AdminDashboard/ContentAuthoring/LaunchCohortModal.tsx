// src/pages/AdminDashboard/ContentAuthoring/LaunchCohortModal.tsx

import React, { useState, useEffect, useMemo, useRef } from 'react';
import ReactQuill from 'react-quill-new';
import 'react-quill-new/dist/quill.snow.css';
import {
    X, Rocket, Calendar, Award, Loader2, CheckCircle2, AlertTriangle,
    ListChecks, Layers, Rows3, Settings2, ArrowRight, Eye, Users, Infinity as InfinityIcon, Search, ChevronDown, Check,
    Palette, Send, Layout, RefreshCw, Info, Lock, Target, Tag, BookOpen, ExternalLink, ShieldCheck, FileCheck
} from 'lucide-react';
import { collection, doc, getDocs } from 'firebase/firestore';
import { db } from '../../../lib/firebase';
import { useToast } from '../../../components/common/Toast/Toast';
import { finalizeCohortRunLaunch } from '../../../services/contentService';
import type { CohortRun, AccreditationConfig, AccreditationBody, RunScheduleEntry } from '../../../types/content.types';
import type { ExtendedLearningUnit, EnrichedContentContainer } from './ContentAuthoring';
import { CourseIllustrationGraphic, getThemeStyles } from '../../LearnerPortal/LearnerContentHub/types';
import { COURSE_LEVELS, DynamicListEditor, STANDARD_ACCREDITATIONS, TagSelector } from '../../../components/common/CourseMetadataSettingsPanel/CourseMetadataSettingsPanel';
import { createPortal } from 'react-dom';
import { countDistinctDueDates, generatePacingSchedule, type PacingGranularity } from '../../utils/pacingSchedule';

import './ContentAuthoring.css';

export interface ExtendedCohortRun extends CohortRun {
    description?: string;
    themeColor?: string;
    illustrationType?: string;
    isApplicationWindowEnabled?: boolean;
    applicationStartDate?: string;
    applicationEndDate?: string;
    startDate?: string;
    endDate?: string;
    level?: string;
    cohortIds?: string[];
    isCertificateAwarded?: boolean;
    certificateIssuerMode?: 'mlab_internal' | 'external_authority';
    certificateTemplateId?: string;
    externalIssuerName?: string;
    awaitingExternalNotice?: string;
    learningOutcomes?: string[];
    prerequisites?: string[];
    targetAudience?: string[];
    materialIncludes?: string[];
    tags?: string[];
    isAccredited?: boolean;
    saqaId?: string;
    nqfLevel?: string | number;
    credits?: number;
    framework?: 'qcto' | 'secam';
    contentVersion?: string;
    contentVersionNumber?: number;
}

export interface CohortOption {
    id: string;
    name: string;
    startDate?: string;
    endDate?: string;
}

const normalizeInputDate = (val?: string): string => {
    if (!val) return '';
    return String(val).trim().replace(/\//g, '-').slice(0, 10);
};

const stripUndefinedDeep = <T,>(obj: T): T => {
    return JSON.parse(
        JSON.stringify(obj, (_, value) => (value === undefined ? null : value))
    );
};

export const THEME_COLOR_OPTIONS = [
    { hex: '#0284c7', label: 'Ocean Blue' },
    { hex: '#059669', label: 'Emerald Green' },
    { hex: '#7c3aed', label: 'Royal Purple' },
    { hex: '#d97706', label: 'Amber Gold' },
    { hex: '#be123c', label: 'Rose Red' },
    { hex: '#0d9488', label: 'Teal Cyan' },
    { hex: '#0f172a', label: 'Dark Slate' }
];

export const ILLUSTRATION_OPTIONS = [
    { value: 'code', label: 'Source Code' },
    { value: 'braces', label: 'Code Braces' },
    { value: 'terminal', label: 'Developer Terminal' },
    { value: 'git', label: 'Git Branching' },
    { value: 'ai', label: 'AI & Machine Learning' },
    { value: 'database', label: 'SQL & Database' },
    { value: 'mobile', label: 'Mobile App Dev' },
    { value: 'degree', label: 'Academic Qualification' },
    { value: 'qcto_systems', label: 'QCTO Logbook' },
    { value: 'cloud', label: 'Cloud Infrastructure' },
    { value: 'security', label: 'Cybersecurity' },
    { value: 'agile', label: 'Agile Kanban' },
    { value: 'design', label: 'UI/UX Design' }
];

export interface CohortRunSettingsData {
    runName: string;
    description: string;
    themeColor: string;
    illustrationType: string;
    isApplicationWindowEnabled: boolean;
    applicationStartDate: string;
    applicationEndDate: string;
    level: string;
    isCertificateAwarded: boolean;
    certificateIssuerMode: 'mlab_internal' | 'external_authority';
    certificateTemplateId: string;
    externalIssuerName: string;
    awaitingExternalNotice: string;
    learningOutcomes: string[];
    prerequisites: string[];
    targetAudience: string[];
    materialIncludes?: string[];
    tags: string[];
    isAccredited: boolean;
    accreditationBody: AccreditationBody | string;
    customAccreditationText: string;
    saqaId: string;
    nqfLevel: string | number;
    credits: number;
}

interface CohortRunSettingsFormProps {
    data: CohortRunSettingsData;
    onChange: <K extends keyof CohortRunSettingsData>(field: K, value: CohortRunSettingsData[K]) => void;
    onResetToBlueprintDefaults: () => void;
    framework?: 'qcto' | 'secam';
}

interface CertificateStudioTemplate {
    id: string;
    title?: string;
    programmeName?: string;
    certType?: string;
    [key: string]: unknown;
}

const QUILL_MODULES = {
    toolbar: [
        [{ 'header': [1, 2, 3, false] }],
        ['bold', 'italic', 'underline', 'strike', 'blockquote', 'code-block'],
        [{ 'list': 'ordered' }, { 'list': 'bullet' }],
        ['link', 'clean']
    ]
};

export const CohortRunSettingsForm: React.FC<CohortRunSettingsFormProps> = ({
    data,
    onChange,
    onResetToBlueprintDefaults,
    framework = 'secam'
}) => {
    const activeTheme = getThemeStyles(data.themeColor, framework);

    return (
        <div style={{ display: 'flex', flexDirection: 'column', gap: '1.25rem' }}>

            {/* INHERITANCE INFO BANNER */}
            <div className="ca-panel" style={{ background: 'var(--mlab-light-blue)', borderColor: 'var(--mlab-blue)' }}>
                <div style={{ display: 'flex', alignItems: 'center', gap: '8px', color: 'var(--mlab-blue)', fontSize: '0.8rem', fontWeight: 600 }}>
                    <Info size={16} color="var(--mlab-green-dark)" />
                    <span>Pre-filled with <strong>Master Blueprint</strong> defaults. Customizations apply exclusively to this batch.</span>
                </div>
                <button
                    type="button"
                    onClick={onResetToBlueprintDefaults}
                    className="lfm-btn lfm-btn--ghost"
                    style={{ padding: '4px 10px', fontSize: '0.72rem' }}
                >
                    <RefreshCw size={12} /> Reset Defaults
                </button>
            </div>

            {/* RUN IDENTITY & RICH TEXT DESCRIPTION */}
            <div style={{ background: '#ffffff', border: '1px solid var(--mlab-border)', padding: '1rem', display: 'flex', flexDirection: 'column', gap: '1rem' }}>
                <div className="lfm-section-hdr" style={{ margin: 0, paddingBottom: '6px' }}>
                    <Layout size={14} /> Cohort Run Identity & Overview
                </div>

                <div className="lfm-fg lfm-fg--full">
                    <label>Cohort Batch Title *</label>
                    <input
                        className="lfm-input"
                        type="text"
                        value={data.runName}
                        onChange={e => onChange('runName', e.target.value)}
                        placeholder="e.g. Spring 2026 Batch - Gautrain Cohort"
                        style={{ fontWeight: 700, color: 'var(--mlab-blue)' }}
                    />
                </div>

                <div className="lfm-fg lfm-fg--full">
                    <label>Batch Summary / Custom Description (Rich Text)</label>
                    <div style={{ background: '#ffffff', border: '1px solid var(--mlab-border)', color: 'var(--mlab-text)' }}>
                        <ReactQuill
                            theme="snow"
                            value={data.description || ''}
                            onChange={val => onChange('description', val)}
                            modules={QUILL_MODULES}
                            placeholder="Provide batch-specific instructions, guidelines or schedule notes for learners..."
                        />
                    </div>
                </div>
            </div>

            {/* DIFFICULTY LEVEL */}
            <div style={{ background: '#ffffff', border: '1px solid var(--mlab-border)', padding: '1rem' }}>
                <div className="lfm-fg">
                    <label>Course Difficulty Level</label>
                    <select
                        className="lfm-input lfm-select"
                        value={data.level}
                        onChange={e => onChange('level', e.target.value)}
                        style={{ fontWeight: 700 }}
                    >
                        {COURSE_LEVELS.map(lvl => (
                            <option key={lvl.value} value={lvl.value}>{lvl.label}</option>
                        ))}
                    </select>
                </div>
            </div>

            {/* CURRICULAR METADATA */}
            <div style={{ background: '#ffffff', border: '1px solid var(--mlab-border)', padding: '1rem', display: 'flex', flexDirection: 'column', gap: '1rem' }}>
                <div className="lfm-section-hdr" style={{ margin: 0, paddingBottom: '6px' }}>
                    <BookOpen size={14} /> Outcomes, Prerequisites, Audience & Material Included
                </div>

                <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '1rem' }}>
                    <div className="lfm-fg">
                        <label><ListChecks size={12} style={{ display: 'inline', marginRight: 4 }} /> What You Will Learn (Outcomes)</label>
                        <DynamicListEditor
                            items={data.learningOutcomes}
                            placeholder="e.g. Build React component trees..."
                            buttonLabel="+ Outcome"
                            onChange={newList => onChange('learningOutcomes', newList)}
                        />
                    </div>

                    <div className="lfm-fg">
                        <label><Lock size={12} style={{ display: 'inline', marginRight: 4 }} /> Course Prerequisites</label>
                        <DynamicListEditor
                            items={data.prerequisites}
                            placeholder="e.g. Basic HTML/CSS knowledge..."
                            buttonLabel="+ Req"
                            onChange={newList => onChange('prerequisites', newList)}
                        />
                    </div>
                </div>

                <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '1rem' }}>
                    <div className="lfm-fg">
                        <label><Target size={12} style={{ display: 'inline', marginRight: 4 }} /> Target Audience</label>
                        <DynamicListEditor
                            items={data.targetAudience}
                            placeholder="e.g. Aspiring Full-Stack Developers..."
                            buttonLabel="+ Audience"
                            onChange={newList => onChange('targetAudience', newList)}
                        />
                    </div>

                    <div className="lfm-fg">
                        <label><Check size={12} color="var(--mlab-green-dark)" style={{ display: 'inline', marginRight: 4 }} /> Material Included</label>
                        <DynamicListEditor
                            items={data.materialIncludes || []}
                            placeholder="e.g. Downloadable lab guides & assets..."
                            buttonLabel="+ Item"
                            onChange={newList => onChange('materialIncludes', newList)}
                        />
                    </div>
                </div>

                <div className="lfm-fg">
                    <label><Tag size={12} style={{ display: 'inline', marginRight: 4 }} /> Batch Tags & Keywords</label>
                    <TagSelector
                        selectedTags={data.tags}
                        onChange={newTags => onChange('tags', newTags)}
                    />
                </div>
            </div>

            {/* THEME & GRAPHIC OVERRIDE */}
            <div style={{ background: '#ffffff', border: '1px solid var(--mlab-border)', padding: '1rem', display: 'flex', flexDirection: 'column', gap: '1rem' }}>
                <div className="lfm-section-hdr" style={{ margin: 0, paddingBottom: '6px' }}>
                    <Palette size={14} /> Batch Theme & Visual Branding Override
                </div>

                <div style={{ display: 'grid', gridTemplateColumns: '1.2fr 1fr', gap: '1rem', alignItems: 'center' }}>
                    <div style={{ display: 'flex', flexDirection: 'column', gap: '12px' }}>
                        <div className="lfm-fg">
                            <label>Theme Accent Color</label>
                            <div style={{ display: 'flex', gap: '8px', flexWrap: 'wrap' }}>
                                {THEME_COLOR_OPTIONS.map(opt => {
                                    const isSelected = data.themeColor === opt.hex;
                                    return (
                                        <button
                                            key={opt.hex}
                                            type="button"
                                            title={opt.label}
                                            onClick={() => onChange('themeColor', opt.hex)}
                                            style={{
                                                width: '28px',
                                                height: '28px',
                                                background: opt.hex,
                                                border: isSelected ? '3px solid var(--mlab-blue)' : '1px solid var(--mlab-border)',
                                                boxShadow: isSelected ? '0 0 0 2px var(--mlab-green)' : 'none',
                                                cursor: 'pointer'
                                            }}
                                        />
                                    );
                                })}
                            </div>
                        </div>

                        <div className="lfm-fg">
                            <label>Illustration Graphic Preset</label>
                            <select
                                className="lfm-input lfm-select"
                                value={data.illustrationType}
                                onChange={e => onChange('illustrationType', e.target.value)}
                            >
                                {ILLUSTRATION_OPTIONS.map(ill => (
                                    <option key={ill.value} value={ill.value}>{ill.label}</option>
                                ))}
                            </select>
                        </div>
                    </div>

                    <div style={{ border: '2px solid var(--mlab-blue)', overflow: 'hidden', background: '#ffffff' }}>
                        <div style={{ background: activeTheme.gradient, padding: '12px', height: '110px', display: 'flex', flexDirection: 'column', justifyContent: 'space-between', borderBottom: '2px solid var(--mlab-blue)' }}>
                            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                                <span className="ca-chip" style={{ background: '#ffffff', color: activeTheme.badgeText, borderColor: 'var(--mlab-blue)' }}>
                                    {framework.toUpperCase()}
                                </span>
                                <span className="ca-chip" style={{ background: '#ffffff', borderColor: 'var(--mlab-blue)' }}>
                                    BATCH CARD
                                </span>
                            </div>
                            <div style={{ display: 'flex', justifyContent: 'center', alignItems: 'center' }}>
                                <CourseIllustrationGraphic type={data.illustrationType} themeColor={data.themeColor} framework={framework} size={18} />
                            </div>
                            <div style={{ fontSize: '0.72rem', fontWeight: 700, color: activeTheme.primaryBox, textTransform: 'uppercase', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', fontFamily: 'var(--font-heading)', letterSpacing: '0.04em' }}>
                                {data.runName || 'Run Title Preview'}
                            </div>
                        </div>
                    </div>
                </div>
            </div>

            {/* APPLICATION / INTAKE DATES */}
            <div style={{ background: '#ffffff', border: '1px solid var(--mlab-border)', padding: '1rem', display: 'flex', flexDirection: 'column', gap: '1rem' }}>
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', borderBottom: '1px solid var(--mlab-border)', paddingBottom: '8px' }}>
                    <div className="lfm-section-hdr" style={{ margin: 0, paddingBottom: 0, border: 'none' }}>
                        <Send size={14} /> Application & Intake Window
                    </div>

                    <label style={{ fontSize: '0.76rem', display: 'inline-flex', alignItems: 'center', gap: '8px', cursor: 'pointer', color: 'var(--mlab-blue)', fontWeight: 700, fontFamily: 'var(--font-heading)', letterSpacing: '0.04em', textTransform: 'uppercase' }}>
                        <input
                            type="checkbox"
                            checked={data.isApplicationWindowEnabled}
                            onChange={e => {
                                const enabled = e.target.checked;
                                onChange('isApplicationWindowEnabled', enabled);
                                if (!enabled) {
                                    onChange('applicationStartDate', '');
                                    onChange('applicationEndDate', '');
                                }
                            }}
                            style={{ accentColor: 'var(--mlab-green-dark)', width: '16px', height: '16px' }}
                        />
                        Enable Application Window
                    </label>
                </div>

                {data.isApplicationWindowEnabled ? (
                    <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '1rem' }}>
                        <div className="lfm-fg">
                            <label>Applications Open Date</label>
                            <input
                                type="date"
                                className="lfm-input"
                                value={data.applicationStartDate}
                                onChange={e => onChange('applicationStartDate', e.target.value)}
                            />
                        </div>
                        <div className="lfm-fg">
                            <label>Applications Close Date</label>
                            <input
                                type="date"
                                className="lfm-input"
                                value={data.applicationEndDate}
                                onChange={e => onChange('applicationEndDate', e.target.value)}
                            />
                        </div>
                    </div>
                ) : (
                    <div style={{ fontSize: '0.78rem', color: 'var(--mlab-grey)', background: 'var(--mlab-bg)', padding: '10px 12px', border: '1px dashed var(--mlab-border)', display: 'flex', alignItems: 'center', gap: '8px' }}>
                        <Info size={14} color="var(--mlab-blue)" />
                        <span>Not applicable — learners are assigned directly to this cohort without an external application window.</span>
                    </div>
                )}
            </div>

        </div>
    );
};

interface LaunchCohortModalProps {
    isOpen: boolean;
    onClose: () => void;
    run: ExtendedCohortRun;
    containerTitle: string;
    containerDescription?: string;
    containerThemeColor?: string;
    containerIllustrationType?: string;
    containerData?: EnrichedContentContainer;
    containerDefaultAccreditation?: AccreditationConfig;
    units: ExtendedLearningUnit[];
    cohorts: CohortOption[];
    onLaunched?: () => void;
}

export const LaunchCohortModal: React.FC<LaunchCohortModalProps> = ({
    isOpen,
    onClose,
    run,
    containerTitle,
    containerDescription = '',
    containerThemeColor = '#0284c7',
    containerIllustrationType = 'code',
    containerData,
    containerDefaultAccreditation,
    units,
    cohorts = [],
    onLaunched
}) => {
    const toast = useToast();

    const [savedStudioTemplates, setSavedStudioTemplates] = useState<CertificateStudioTemplate[]>([]);
    const [launchFeedback, setLaunchFeedback] = useState<string | null>(null);

    useEffect(() => {
        const fetchSavedTemplates = async () => {
            try {
                const snap = await getDocs(collection(db, 'certificate_templates'));
                setSavedStudioTemplates(snap.docs.map(docSnap => ({ id: docSnap.id, ...docSnap.data() } as CertificateStudioTemplate)));
            } catch (err: unknown) {
                const errorMsg = err instanceof Error ? err.message : String(err);
                console.warn("Could not fetch certificate_templates for launch modal:", errorMsg);
            }
        };
        fetchSavedTemplates();
    }, []);

    const blueprintDefaults: CohortRunSettingsData = useMemo(() => {
        const rawMode = run.certificateIssuerMode || (containerData?.checkpointMetadata?.certificateIssuerMode as string);
        const normalizedMode: 'mlab_internal' | 'external_authority' = rawMode === 'external_authority' ? 'external_authority' : 'mlab_internal';
        const hasAppDates = Boolean(run.applicationStartDate || run.applicationEndDate);

        return {
            runName: run.name || containerTitle || '',
            description: run.description || containerDescription || containerData?.description || (containerData?.checkpointMetadata?.courseDescription as string) || '',
            themeColor: run.themeColor || containerThemeColor || containerData?.themeColor || (containerData?.checkpointMetadata?.themeColor as string) || '#0284c7',
            illustrationType: run.illustrationType || containerIllustrationType || containerData?.illustrationType || (containerData?.checkpointMetadata?.illustrationType as string) || 'code',
            isApplicationWindowEnabled: run.isApplicationWindowEnabled ?? hasAppDates,
            applicationStartDate: normalizeInputDate(run.applicationStartDate),
            applicationEndDate: normalizeInputDate(run.applicationEndDate),
            level: run.level || containerData?.level || (containerData?.checkpointMetadata?.courseLevel as string) || 'beginner',
            isCertificateAwarded: run.isCertificateAwarded ?? containerData?.isCertificateAwarded ?? (containerData?.checkpointMetadata?.isCertificateAwarded as boolean) ?? true,
            certificateIssuerMode: normalizedMode,
            certificateTemplateId: run.certificateTemplateId || 'default_completion_template',
            externalIssuerName: run.externalIssuerName || 'QCTO / SETA Authorized Body',
            awaitingExternalNotice: run.awaitingExternalNotice || 'Your learner transcript and mLab completion statement have been verified. You will receive an official notification once your parchment is released by the external authorized body.',
            learningOutcomes: run.learningOutcomes || containerData?.learningOutcomes || (containerData?.checkpointMetadata?.learningOutcomes as string[]) || [],
            prerequisites: run.prerequisites || containerData?.prerequisites || (containerData?.checkpointMetadata?.prerequisites as string[]) || [],
            targetAudience: run.targetAudience || containerData?.targetAudience || (containerData?.checkpointMetadata?.targetAudience as string[]) || [],
            materialIncludes: run.materialIncludes || containerData?.materialIncludes || (containerData?.checkpointMetadata?.materialIncludes as string[]) || [
                'Hands-on Video Tutorials & Source Code',
                'Downloadable Lab Guides & Asset Packs',
                'Interactive AI Peer Reviews & Quizzes',
                'Industry Certificate of Completion'
            ],
            tags: run.tags || containerData?.tags || (containerData?.checkpointMetadata?.courseTags as string[]) || [],
            isAccredited: run.isAccredited ?? containerDefaultAccreditation?.isAccredited ?? containerData?.defaultAccreditation?.isAccredited ?? true,
            accreditationBody: run.accreditation?.body || containerDefaultAccreditation?.body || containerData?.defaultAccreditation?.body || 'qcto',
            customAccreditationText: run.accreditation?.customText || containerDefaultAccreditation?.customText || containerData?.defaultAccreditation?.customText || '',
            saqaId: run.saqaId || containerDefaultAccreditation?.saqaId || containerData?.defaultAccreditation?.saqaId || '',
            nqfLevel: run.nqfLevel || containerDefaultAccreditation?.nqfLevel || containerData?.defaultAccreditation?.nqfLevel || 5,
            credits: run.credits || containerDefaultAccreditation?.credits || containerData?.defaultAccreditation?.credits || 120
        };
    }, [run, containerTitle, containerDescription, containerThemeColor, containerIllustrationType, containerData, containerDefaultAccreditation]);

    const [settingsData, setSettingsData] = useState<CohortRunSettingsData>(blueprintDefaults);

    useEffect(() => {
        setSettingsData(blueprintDefaults);
    }, [blueprintDefaults]);

    const handleSettingChange = <K extends keyof CohortRunSettingsData>(field: K, value: CohortRunSettingsData[K]) => {
        setLaunchFeedback(null);
        setSettingsData(prev => ({ ...prev, [field]: value }));
    };

    const handleResetToBlueprintDefaults = () => {
        setSettingsData(blueprintDefaults);
        toast.info("Settings reset to Master Blueprint defaults.");
    };

    const initialCohortIds = run.cohortIds || (run.cohortId ? [run.cohortId] : []);
    const [selectedCohortIds, setSelectedCohortIds] = useState<string[]>(initialCohortIds);

    const [isCohortDropdownOpen, setIsCohortDropdownOpen] = useState(false);
    const [cohortSearchQuery, setCohortSearchQuery] = useState('');
    const cohortDropdownRef = useRef<HTMLDivElement>(null);

    const seedAccreditation = run.accreditation ?? containerDefaultAccreditation ?? { body: 'qcto' as AccreditationBody };
    const isSeedStandard = STANDARD_ACCREDITATIONS.some(a => a.value === seedAccreditation.body);

    const resolvedInitialStart = normalizeInputDate(run.timeBoundConfig?.startDate || run.startDate);
    const resolvedInitialEnd = normalizeInputDate(run.timeBoundConfig?.endDate || run.endDate);

    const [isTimeBound, setIsTimeBound] = useState<boolean>(run.timeBoundConfig?.isTimeBound ?? true);
    const [startDate, setStartDate] = useState(resolvedInitialStart);
    const [endDate, setEndDate] = useState(resolvedInitialEnd);
    const [enforceStrictDeadline, setEnforceStrictDeadline] = useState(run.timeBoundConfig?.enforceStrictDeadline ?? true);
    const [isEditingDates, setIsEditingDates] = useState(!resolvedInitialStart || !resolvedInitialEnd);

    const [activeTab, setActiveTab] = useState<'branding' | 'targeting' | 'schedule'>('branding');

    useEffect(() => {
        const handleClickOutside = (event: MouseEvent) => {
            if (cohortDropdownRef.current && !cohortDropdownRef.current.contains(event.target as Node)) {
                setIsCohortDropdownOpen(false);
            }
        };
        document.addEventListener('mousedown', handleClickOutside);
        return () => document.removeEventListener('mousedown', handleClickOutside);
    }, []);

    useEffect(() => {
        if (!isOpen) return;
        setLaunchFeedback(null);
        const nextStart = normalizeInputDate(run.timeBoundConfig?.startDate || run.startDate);
        const nextEnd = normalizeInputDate(run.timeBoundConfig?.endDate || run.endDate);
        setStartDate(nextStart);
        setEndDate(nextEnd);
        setIsTimeBound(run.timeBoundConfig?.isTimeBound ?? true);
        setEnforceStrictDeadline(run.timeBoundConfig?.enforceStrictDeadline ?? true);
        setIsEditingDates(!nextStart || !nextEnd);
        setSelectedCohortIds(run.cohortIds || (run.cohortId ? [run.cohortId] : []));
    }, [isOpen, run]);

    const [accreditationBody, setAccreditationBody] = useState<AccreditationBody>(isSeedStandard ? seedAccreditation.body : 'other');
    const [customAccreditationText, setCustomAccreditationText] = useState(
        isSeedStandard ? '' : (seedAccreditation.customText || '')
    );

    const [granularity, setGranularity] = useState<PacingGranularity>('group');
    const [previewSchedule, setPreviewSchedule] = useState<RunScheduleEntry[] | null>(
        run.generatedSchedule && run.generatedSchedule.length > 0 ? run.generatedSchedule : null
    );
    const [manualOverrides, setManualOverrides] = useState<Record<string, string>>({});
    const [scheduleError, setScheduleError] = useState<string | null>(null);
    const [launching, setLaunching] = useState(false);
    const [showScheduleDetails, setShowScheduleDetails] = useState(true);

    const distinctDueDates = useMemo(() => previewSchedule ? countDistinctDueDates(previewSchedule) : 0, [previewSchedule]);

    const matchedCohortWithDates = useMemo(() => {
        return cohorts.find(c => selectedCohortIds.includes(c.id) && (c.startDate || c.endDate));
    }, [cohorts, selectedCohortIds]);

    const handleSyncFromCohort = () => {
        if (!matchedCohortWithDates) return;
        const cStart = normalizeInputDate(matchedCohortWithDates.startDate);
        const cEnd = normalizeInputDate(matchedCohortWithDates.endDate);
        if (cStart) setStartDate(cStart);
        if (cEnd) setEndDate(cEnd);
        if (cStart && cEnd) setIsEditingDates(false);
        setManualOverrides({});
        setLaunchFeedback(null);
        toast.info(`Synced dates from "${matchedCohortWithDates.name}".`);
    };

    useEffect(() => {
        if (!isTimeBound) {
            setScheduleError(null);
            return;
        }
        if (!startDate || !endDate || units.length === 0) {
            setPreviewSchedule(null);
            setScheduleError(null);
            return;
        }

        try {
            const generated = generatePacingSchedule(units, startDate, endDate, granularity);
            const merged = generated.map(entry =>
                manualOverrides[entry.unitId]
                    ? { ...entry, dueDate: manualOverrides[entry.unitId] }
                    : entry
            );
            setPreviewSchedule(merged);
            setScheduleError(null);
            setShowScheduleDetails(true);
        } catch (err: unknown) {
            setPreviewSchedule(null);
            const errorMsg = err instanceof Error ? err.message : 'Could not generate a schedule from these dates.';
            setScheduleError(errorMsg);
        }
    }, [isTimeBound, startDate, endDate, granularity, units, manualOverrides]);

    const filteredCohortsForModal = useMemo(() => {
        if (!cohortSearchQuery.trim()) return cohorts;
        const lower = cohortSearchQuery.toLowerCase().trim();
        return cohorts.filter(c => c.name.toLowerCase().includes(lower));
    }, [cohorts, cohortSearchQuery]);

    const toggleTargetCohort = (cohortId: string) => {
        setLaunchFeedback(null);
        if (cohortId === 'ALL') {
            setSelectedCohortIds(prev => prev.includes('ALL') ? [] : ['ALL']);
            return;
        }
        let next = selectedCohortIds.filter(id => id !== 'ALL');
        if (next.includes(cohortId)) {
            next = next.filter(id => id !== cohortId);
        } else {
            next.push(cohortId);
        }
        setSelectedCohortIds(next);
    };

    const handleRecalculateSchedule = () => {
        setManualOverrides({});
        setScheduleError(null);
        try {
            const schedule = generatePacingSchedule(units, startDate, endDate, granularity);
            setPreviewSchedule(schedule);
            setShowScheduleDetails(true);
            toast.success(`Schedule recalculated across ${countDistinctDueDates(schedule)} due date(s).`);
        } catch (err: unknown) {
            setPreviewSchedule(null);
            const errorMsg = err instanceof Error ? err.message : 'Could not generate a schedule from these dates.';
            setScheduleError(errorMsg);
        }
    };

    const handleOverrideDueDate = (unitId: string, newDueDate: string) => {
        if (!newDueDate) return;
        setManualOverrides(prev => ({ ...prev, [unitId]: newDueDate }));
        toast.info("Manual date override applied.");
    };

    const handleLaunch = async () => {
        setLaunchFeedback(null);

        if (!settingsData.runName.trim()) {
            setActiveTab('branding');
            setLaunchFeedback("Step 1 Required: Enter a Cohort Batch Title before launching.");
            return;
        }
        if (selectedCohortIds.length === 0) {
            setActiveTab('targeting');
            setLaunchFeedback("Step 2 Required: Select at least one Target System Cohort before launching.");
            return;
        }
        if (isTimeBound && (!startDate || !endDate || !previewSchedule || previewSchedule.length === 0)) {
            setActiveTab('schedule');
            setLaunchFeedback(
                units.length === 0
                    ? "Step 3 Required: Add at least one lesson to this blueprint or switch to Self-Paced (Evergreen) mode."
                    : "Step 3 Required: Set valid Batch Start and End dates to generate the pacing schedule."
            );
            return;
        }

        setLaunching(true);
        try {
            const accreditation: AccreditationConfig = {
                body: accreditationBody,
                customText: accreditationBody === 'other' && customAccreditationText.trim()
                    ? customAccreditationText.trim()
                    : (null as unknown as string)
            };

            const finalIssuerMode: 'mlab_internal' | 'external_authority' =
                settingsData.certificateIssuerMode === 'external_authority' ? 'external_authority' : 'mlab_internal';

            const resolvedVersion = run.contentVersion || (containerData as any)?.currentVersion || 'v1';
            const resolvedVersionNum = run.contentVersionNumber || (containerData as any)?.versionNumber || 1;
            const targetRunId = run.id && !run.id.startsWith('draft_')
                ? run.id
                : doc(collection(db, 'cohort_runs')).id;

            const cleanPayload = stripUndefinedDeep({
                containerId: run.containerId || containerData?.id || '',
                name: settingsData.runName.trim(),
                description: settingsData.description.trim(),
                themeColor: settingsData.themeColor,
                illustrationType: settingsData.illustrationType,
                applicationStartDate: settingsData.isApplicationWindowEnabled ? settingsData.applicationStartDate : '',
                applicationEndDate: settingsData.isApplicationWindowEnabled ? settingsData.applicationEndDate : '',
                cohortIds: selectedCohortIds,
                isTimeBound: isTimeBound,
                startDate: startDate || '',
                endDate: endDate || '',
                accreditation: accreditation,
                enforceStrictDeadline: enforceStrictDeadline,
                schedule: previewSchedule || [],
                isCertificateAwarded: settingsData.isCertificateAwarded,
                certificateIssuerMode: finalIssuerMode,
                certificateTemplateId: settingsData.certificateTemplateId || 'default_completion_template',
                externalIssuerName: settingsData.externalIssuerName || '',
                awaitingExternalNotice: settingsData.awaitingExternalNotice || '',
                contentVersion: resolvedVersion,
                contentVersionNumber: resolvedVersionNum
            });

            await finalizeCohortRunLaunch(targetRunId, cleanPayload as any);

            toast.success(`"${settingsData.runName}" is now live and assigned!`);
            onLaunched?.();
            onClose();
        } catch (err: unknown) {
            console.error('[LaunchCohortModal] Launch failed:', err);
            const errorMsg = err instanceof Error ? err.message : "Failed to launch cohort run.";
            setLaunchFeedback(errorMsg);
            toast.error(errorMsg);
        } finally {
            setLaunching(false);
        }
    };

    if (!isOpen) return null;

    const canLaunch = Boolean(
        settingsData.runName.trim() &&
        selectedCohortIds.length > 0 &&
        (!isTimeBound || (previewSchedule && previewSchedule.length > 0))
    );

    return createPortal(
        <div className="lfm-overlay ca-modal-scope mlab-staff" onClick={onClose} style={{ zIndex: 100000 }}>
            <div
                className="lfm-modal animate-fade-in"
                onClick={e => e.stopPropagation()}
                style={{
                    maxWidth: '820px',
                    width: '96vw',
                    height: '740px',
                    maxHeight: '94vh'
                }}
            >
                {/* HEADER */}
                <div className="lfm-header" style={{ flexShrink: 0 }}>
                    <div>
                        <h2 className="lfm-header__title">
                            <Rocket size={18} color="var(--mlab-green)" /> Finalize & Launch Cohort Run
                        </h2>
                        <div style={{ fontSize: '0.76rem', color: 'rgba(255,255,255,0.78)', marginTop: '4px', fontFamily: 'var(--font-body)' }}>
                            Blueprint: {containerTitle} • <strong style={{ color: 'var(--mlab-green)' }}>{run.contentVersion || (containerData as any)?.currentVersion || 'v1'}</strong> • <strong style={{ color: '#fff' }}>{units.length}</strong> master lesson{units.length === 1 ? '' : 's'}
                        </div>
                    </div>
                    <button className="lfm-close-btn" type="button" onClick={onClose} disabled={launching} aria-label="Close">
                        <X size={20} />
                    </button>
                </div>

                {/* TAB BAR */}
                <div className="ca-hero__nav" style={{ background: 'var(--mlab-blue)', borderTop: '1px solid rgba(255,255,255,0.12)', flexShrink: 0 }}>
                    <div className="ca-tabs" role="tablist" aria-label="Launch configuration steps">
                        <button
                            type="button"
                            role="tab"
                            aria-selected={activeTab === 'branding'}
                            className={`ca-tab ${activeTab === 'branding' ? 'is-active' : ''}`}
                            onClick={() => setActiveTab('branding')}
                        >
                            <Palette size={13} /> 1. Identity & Branding
                        </button>

                        <button
                            type="button"
                            role="tab"
                            aria-selected={activeTab === 'targeting'}
                            className={`ca-tab ${activeTab === 'targeting' ? 'is-active' : ''}`}
                            onClick={() => setActiveTab('targeting')}
                        >
                            <Users size={13} /> 2. Target & Certification
                            {selectedCohortIds.length === 0 && (
                                <span className="ca-chip ca-chip--amber" style={{ marginLeft: 4 }}>Required</span>
                            )}
                        </button>

                        <button
                            type="button"
                            role="tab"
                            aria-selected={activeTab === 'schedule'}
                            className={`ca-tab ${activeTab === 'schedule' ? 'is-active' : ''}`}
                            onClick={() => setActiveTab('schedule')}
                        >
                            <Calendar size={13} /> 3. Delivery & Schedule
                        </button>
                    </div>
                </div>

                {/* SCROLLABLE BODY */}
                <div className="lfm-body" style={{ background: 'var(--mlab-bg)' }}>

                    {activeTab === 'branding' && (
                        <CohortRunSettingsForm
                            data={settingsData}
                            onChange={handleSettingChange}
                            onResetToBlueprintDefaults={handleResetToBlueprintDefaults}
                            framework={run.framework || 'secam'}
                        />
                    )}

                    {activeTab === 'targeting' && (
                        <div style={{ display: 'flex', flexDirection: 'column', gap: '1.25rem' }}>

                            <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '1.25rem' }}>
                                {/* TARGET COHORTS */}
                                <div style={{ background: '#ffffff', border: '1px solid var(--mlab-border)', padding: '1rem', display: 'flex', flexDirection: 'column' }}>
                                    <div className="lfm-section-hdr" style={{ marginBottom: '10px', paddingBottom: '6px' }}>
                                        <Users size={14} /> Target System Cohorts *
                                    </div>

                                    <div className="lfm-fg lfm-fg--full" style={{ flex: 1, display: 'flex', flexDirection: 'column' }}>
                                        <div style={{ position: 'relative', width: '100%' }} ref={cohortDropdownRef}>
                                            <button
                                                type="button"
                                                onClick={() => setIsCohortDropdownOpen(!isCohortDropdownOpen)}
                                                className="lfm-input"
                                                style={{
                                                    display: 'flex', justifyContent: 'space-between', alignItems: 'center', cursor: 'pointer',
                                                    background: '#fff',
                                                    borderColor: selectedCohortIds.length === 0 ? 'var(--mlab-red)' : 'var(--mlab-border)'
                                                }}
                                            >
                                                <span style={{ whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis', fontWeight: 700, fontSize: '0.82rem', color: 'var(--mlab-blue)' }}>
                                                    {selectedCohortIds.includes('ALL')
                                                        ? 'All Active Cohorts'
                                                        : selectedCohortIds.length === 0
                                                            ? '-- Select Cohorts --'
                                                            : `${selectedCohortIds.length} Cohort(s) Selected`}
                                                </span>
                                                <ChevronDown size={14} color="var(--mlab-grey)" />
                                            </button>

                                            {isCohortDropdownOpen && (
                                                <div style={{ position: 'absolute', top: '100%', left: 0, right: 0, zIndex: 60, background: '#fff', border: '1px solid var(--mlab-border)', boxShadow: '0 10px 20px rgba(7,63,78,0.14)', maxHeight: '200px', overflowY: 'auto' }}>
                                                    <div style={{ position: 'sticky', top: 0, background: 'var(--mlab-bg)', padding: '6px 10px', borderBottom: '1px solid var(--mlab-border)', display: 'flex', alignItems: 'center', gap: '8px', zIndex: 2 }}>
                                                        <Search size={13} color="var(--mlab-grey)" />
                                                        <input
                                                            autoFocus
                                                            type="text"
                                                            value={cohortSearchQuery}
                                                            onChange={e => setCohortSearchQuery(e.target.value)}
                                                            placeholder="Search cohorts..."
                                                            style={{ border: 'none', background: 'transparent', outline: 'none', width: '100%', fontSize: '0.8rem' }}
                                                        />
                                                    </div>

                                                    <div style={{ display: 'flex', flexDirection: 'column', color: 'var(--mlab-blue)' }}>
                                                        <div
                                                            onClick={() => toggleTargetCohort('ALL')}
                                                            style={{ padding: '8px 12px', borderBottom: '1px solid var(--mlab-border)', cursor: 'pointer', display: 'flex', alignItems: 'center', gap: '8px', fontWeight: 700, fontSize: '0.8rem', background: selectedCohortIds.includes('ALL') ? 'var(--mlab-light-blue)' : '#fff' }}
                                                        >
                                                            <input type="checkbox" checked={selectedCohortIds.includes('ALL')} readOnly style={{ accentColor: 'var(--mlab-green-dark)' }} />
                                                            All Active Cohorts
                                                        </div>

                                                        <div
                                                            onClick={() => toggleTargetCohort('Unassigned')}
                                                            style={{ padding: '8px 12px', borderBottom: '1px solid var(--mlab-border)', cursor: 'pointer', display: 'flex', alignItems: 'center', gap: '8px', fontWeight: 700, fontSize: '0.8rem', background: selectedCohortIds.includes('Unassigned') ? 'var(--mlab-light-blue)' : '#fff' }}
                                                        >
                                                            <input type="checkbox" checked={selectedCohortIds.includes('Unassigned')} readOnly style={{ accentColor: 'var(--mlab-green-dark)' }} />
                                                            General Pool (Unassigned)
                                                        </div>

                                                        {filteredCohortsForModal.length > 0 ? (
                                                            filteredCohortsForModal.map(c => {
                                                                const isSelected = selectedCohortIds.includes(c.id);
                                                                return (
                                                                    <div
                                                                        key={c.id}
                                                                        onClick={() => toggleTargetCohort(c.id)}
                                                                        style={{ padding: '8px 12px', borderBottom: '1px solid var(--mlab-border)', cursor: 'pointer', display: 'flex', alignItems: 'center', gap: '8px', fontSize: '0.8rem', background: isSelected ? 'var(--mlab-light-blue)' : '#fff' }}
                                                                    >
                                                                        <input type="checkbox" checked={isSelected} readOnly style={{ accentColor: 'var(--mlab-blue)' }} />
                                                                        <span>{c.name}</span>
                                                                    </div>
                                                                );
                                                            })
                                                        ) : (
                                                            <div style={{ padding: '10px', fontSize: '0.75rem', color: 'var(--mlab-grey)', textAlign: 'center' }}>No cohorts found.</div>
                                                        )}
                                                    </div>
                                                </div>
                                            )}
                                        </div>

                                        <div style={{ marginTop: '8px', minHeight: '32px', display: 'flex', flexWrap: 'wrap', gap: '6px' }}>
                                            {!selectedCohortIds.includes('ALL') && selectedCohortIds.length > 0 ? (
                                                selectedCohortIds.map(id => {
                                                    const match = cohorts.find(c => c.id === id);
                                                    const displayLabel = id === 'Unassigned' ? 'General Pool' : (match?.name || id);
                                                    return (
                                                        <span key={id} className="ca-chip ca-chip--blue">
                                                            {displayLabel}
                                                            <X size={11} style={{ cursor: 'pointer' }} onClick={() => toggleTargetCohort(id)} />
                                                        </span>
                                                    );
                                                })
                                            ) : selectedCohortIds.includes('ALL') ? (
                                                <span className="ca-chip ca-chip--green">
                                                    <Check size={11} /> All Active System Cohorts
                                                </span>
                                            ) : (
                                                <span style={{ fontSize: '0.74rem', color: 'var(--mlab-red)', marginTop: '2px', fontStyle: 'italic' }}>
                                                    Select at least one cohort to enable launch
                                                </span>
                                            )}
                                        </div>
                                    </div>
                                </div>

                                {/* CERTIFICATE ACCREDITATION */}
                                <div style={{ background: '#ffffff', border: '1px solid var(--mlab-border)', padding: '1rem', display: 'flex', flexDirection: 'column' }}>
                                    <div className="lfm-section-hdr" style={{ marginBottom: '10px', paddingBottom: '6px' }}>
                                        <Award size={14} /> Certificate Accreditation & Endorsement
                                    </div>
                                    <div className="lfm-fg" style={{ flex: 1, display: 'flex', flexDirection: 'column', gap: '8px' }}>
                                        <label>Endorsing / Accrediting Body</label>
                                        <select
                                            className="lfm-input lfm-select"
                                            value={accreditationBody}
                                            onChange={e => {
                                                const body = e.target.value as AccreditationBody;
                                                setAccreditationBody(body);
                                                handleSettingChange('accreditationBody', body);
                                            }}
                                        >
                                            {STANDARD_ACCREDITATIONS.map(acc => <option key={acc.value} value={acc.value}>{acc.label}</option>)}
                                            <option value="other">Other (Custom Free Text)...</option>
                                        </select>

                                        {accreditationBody === 'other' && (
                                            <div className="lfm-fg" style={{ marginTop: '4px' }}>
                                                <label>Custom Accreditation Title</label>
                                                <input
                                                    className="lfm-input"
                                                    type="text"
                                                    placeholder="e.g. AWS Certified + mLab"
                                                    value={customAccreditationText}
                                                    onChange={e => {
                                                        setCustomAccreditationText(e.target.value);
                                                        handleSettingChange('customAccreditationText', e.target.value);
                                                    }}
                                                />
                                            </div>
                                        )}

                                        <span style={{ fontSize: '0.72rem', color: 'var(--mlab-grey)', marginTop: 'auto', paddingTop: '6px', borderTop: '1px dashed var(--mlab-border)' }}>
                                            Appears directly on student completion certificates & transcripts.
                                        </span>
                                    </div>
                                </div>
                            </div>

                            {/* DUAL CERTIFICATE ISSUER & FULFILLMENT STRATEGY */}
                            <div style={{ background: '#ffffff', border: '1px solid var(--mlab-border)', borderLeft: '4px solid var(--mlab-blue)', padding: '1.25rem', display: 'flex', flexDirection: 'column', gap: '1rem' }}>
                                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                                    <div className="lfm-section-hdr" style={{ margin: 0, paddingBottom: 0, border: 'none' }}>
                                        <Award size={15} /> Certificate Distribution & Issuing Strategy
                                    </div>

                                    <label style={{ fontSize: '0.76rem', display: 'inline-flex', alignItems: 'center', gap: '8px', cursor: 'pointer', color: 'var(--mlab-blue)', fontWeight: 700, fontFamily: 'var(--font-heading)', letterSpacing: '0.04em', textTransform: 'uppercase' }}>
                                        <input
                                            type="checkbox"
                                            checked={settingsData.isCertificateAwarded}
                                            onChange={e => handleSettingChange('isCertificateAwarded', e.target.checked)}
                                            style={{ accentColor: 'var(--mlab-green-dark)', width: '16px', height: '16px' }}
                                        />
                                        Award Certificates for this Run
                                    </label>
                                </div>

                                {settingsData.isCertificateAwarded && (
                                    <div style={{ display: 'flex', flexDirection: 'column', gap: '1rem', borderTop: '1px solid var(--mlab-border)', paddingTop: '1rem' }}>

                                        <div className="ca-choice-grid">
                                            <button
                                                type="button"
                                                onClick={() => handleSettingChange('certificateIssuerMode', 'mlab_internal')}
                                                className={`ca-choice ${settingsData.certificateIssuerMode === 'mlab_internal' ? 'is-checked' : ''}`}
                                                style={{ textAlign: 'left' }}
                                            >
                                                <div>
                                                    <strong><ShieldCheck size={14} color="var(--mlab-blue)" /> mLab Auto-Issued Digital Cert</strong>
                                                    <span>Instant digital parchment generated via Certificate Studio upon 100% completion & competency sign-off.</span>
                                                </div>
                                            </button>

                                            <button
                                                type="button"
                                                onClick={() => handleSettingChange('certificateIssuerMode', 'external_authority')}
                                                className={`ca-choice ${settingsData.certificateIssuerMode === 'external_authority' ? 'is-checked' : ''}`}
                                                style={{ textAlign: 'left' }}
                                            >
                                                <div>
                                                    <strong><FileCheck size={14} color="var(--mlab-green-dark)" /> External Authorized Body (QCTO/SETA)</strong>
                                                    <span>Learners receive immediate mLab Completion Transcripts while flagged as "Awaiting Official External Certificate".</span>
                                                </div>
                                            </button>
                                        </div>

                                        {settingsData.certificateIssuerMode === 'mlab_internal' && (
                                            <div className="ca-panel" style={{ flexDirection: 'column', alignItems: 'stretch', gap: '8px', background: 'var(--mlab-light-blue)' }}>
                                                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                                                    <span className="lfm-section-hdr" style={{ margin: 0, border: 'none', padding: 0 }}>
                                                        Certificate Studio Template Selection
                                                    </span>

                                                    <button
                                                        type="button"
                                                        onClick={() => window.open('/admin?tab=studio', '_blank')}
                                                        className="ca-link-btn"
                                                        style={{ display: 'inline-flex', alignItems: 'center', gap: '4px' }}
                                                    >
                                                        <ExternalLink size={12} /> Open Certificate Studio
                                                    </button>
                                                </div>

                                                <select
                                                    className="lfm-input lfm-select"
                                                    value={settingsData.certificateTemplateId}
                                                    onChange={e => handleSettingChange('certificateTemplateId', e.target.value)}
                                                    style={{ fontWeight: 700, color: 'var(--mlab-blue)' }}
                                                >
                                                    <option value="default_completion_template">Default mLab Standard Certificate Template</option>

                                                    {savedStudioTemplates.length > 0 && (
                                                        <optgroup label="Saved Certificate Studio Templates">
                                                            {savedStudioTemplates.map((tmpl: CertificateStudioTemplate) => (
                                                                <option key={tmpl.id} value={tmpl.id}>
                                                                    {tmpl.title || tmpl.programmeName || tmpl.id} ({tmpl.certType || 'Certificate'})
                                                                </option>
                                                            ))}
                                                        </optgroup>
                                                    )}

                                                    <optgroup label="System Preset Templates">
                                                        <option value="secam_bootcamp_template">SECAM Agile Bootcamp High-Honors Template</option>
                                                        <option value="qcto_occupational_template">QCTO Occupational Skills Certificate Template</option>
                                                        <option value="custom_partner_template">Custom Sponsor / Employer Partner Template</option>
                                                    </optgroup>
                                                </select>

                                                <span style={{ fontSize: '0.74rem', color: 'var(--mlab-blue)' }}>
                                                    System will automatically verify project competency and email PDF certificates to learners.
                                                </span>
                                            </div>
                                        )}

                                        {settingsData.certificateIssuerMode === 'external_authority' && (
                                            <div className="ca-panel" style={{ flexDirection: 'column', alignItems: 'stretch', gap: '10px', background: 'var(--mlab-bg)' }}>
                                                <div className="lfm-fg">
                                                    <label>Authorized External Body Title</label>
                                                    <input
                                                        className="lfm-input"
                                                        type="text"
                                                        value={settingsData.externalIssuerName}
                                                        onChange={e => handleSettingChange('externalIssuerName', e.target.value)}
                                                        placeholder="e.g. QCTO Council / MICT SETA / AWS Academy"
                                                        style={{ fontWeight: 700, color: 'var(--mlab-blue)' }}
                                                    />
                                                </div>

                                                <div className="lfm-fg">
                                                    <label>Student Status Notice (Displayed while awaiting external parchment)</label>
                                                    <textarea
                                                        className="lfm-input"
                                                        rows={2}
                                                        value={settingsData.awaitingExternalNotice}
                                                        onChange={e => handleSettingChange('awaitingExternalNotice', e.target.value)}
                                                    />
                                                </div>

                                                <div className="ca-notice">
                                                    <Info size={14} style={{ flexShrink: 0, marginTop: 2 }} />
                                                    <span>
                                                        <strong>Hybrid Fulfillment Note:</strong> Learners will be able to download their immediate mLab Verification Statement while staff track external certification issuance in the Admin Dashboard.
                                                    </span>
                                                </div>
                                            </div>
                                        )}

                                    </div>
                                )}
                            </div>

                        </div>
                    )}

                    {activeTab === 'schedule' && (
                        <div style={{ background: '#ffffff', border: '1px solid var(--mlab-border)', padding: '1.25rem' }}>

                            <div className="lfm-section-hdr" style={{ marginBottom: '12px' }}>
                                <Calendar size={14} /> Delivery Mode & Pacing Strategy
                            </div>

                            <div className="ca-choice-grid" style={{ marginBottom: '16px' }}>
                                <button
                                    type="button"
                                    onClick={() => { setIsTimeBound(true); setLaunchFeedback(null); }}
                                    className={`ca-choice ${isTimeBound ? 'is-checked' : ''}`}
                                    style={{ textAlign: 'left' }}
                                >
                                    <div>
                                        <strong><Calendar size={14} color="var(--mlab-blue)" /> Time-Bound Cohort</strong>
                                        <span>Schedule lessons sequentially between strict start and end dates.</span>
                                    </div>
                                </button>

                                <button
                                    type="button"
                                    onClick={() => { setIsTimeBound(false); setLaunchFeedback(null); }}
                                    className={`ca-choice ${!isTimeBound ? 'is-checked' : ''}`}
                                    style={{ textAlign: 'left' }}
                                >
                                    <div>
                                        <strong><InfinityIcon size={14} color="var(--mlab-green-dark)" /> Self-Paced (Evergreen)</strong>
                                        <span>Open-access delivery with no strict start or end dates.</span>
                                    </div>
                                </button>
                            </div>

                            {isTimeBound ? (
                                <div style={{ display: 'flex', flexDirection: 'column', gap: '1rem' }}>
                                    <div>
                                        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: '6px' }}>
                                            <span className="lfm-section-hdr" style={{ margin: 0, border: 'none', padding: 0 }}>
                                                Batch Schedule Window
                                            </span>
                                            <div style={{ display: 'flex', alignItems: 'center', gap: '10px' }}>
                                                {matchedCohortWithDates && (
                                                    <button
                                                        type="button"
                                                        onClick={handleSyncFromCohort}
                                                        className="lfm-btn lfm-btn--ghost"
                                                        style={{ padding: '4px 10px', fontSize: '0.7rem' }}
                                                    >
                                                        <RefreshCw size={11} /> Sync Cohort Dates
                                                    </button>
                                                )}
                                                {!isEditingDates && (
                                                    <button
                                                        type="button"
                                                        onClick={() => setIsEditingDates(true)}
                                                        className="ca-link-btn"
                                                        style={{ display: 'inline-flex', alignItems: 'center', gap: '4px' }}
                                                    >
                                                        <Settings2 size={12} /> Edit Dates
                                                    </button>
                                                )}
                                            </div>
                                        </div>

                                        {!isEditingDates ? (
                                            <div className="ca-panel" style={{ background: 'var(--mlab-light-blue)' }}>
                                                <div style={{ display: 'flex', alignItems: 'center', gap: '14px' }}>
                                                    <span style={{ fontSize: '0.88rem', fontWeight: 700, color: 'var(--mlab-blue)' }}>{startDate}</span>
                                                    <ArrowRight size={14} color="var(--mlab-grey)" />
                                                    <span style={{ fontSize: '0.88rem', fontWeight: 700, color: 'var(--mlab-blue)' }}>{endDate}</span>
                                                </div>
                                                <span className="ca-chip ca-chip--blue">Active Window</span>
                                            </div>
                                        ) : (
                                            <div style={{ display: 'flex', gap: '12px', background: 'var(--mlab-bg)', padding: '12px', border: '1px solid var(--mlab-border)' }}>
                                                <div className="lfm-fg" style={{ flex: 1 }}>
                                                    <label>Batch Start Date</label>
                                                    <input type="date" className="lfm-input" value={startDate} onChange={e => { setStartDate(e.target.value); setLaunchFeedback(null); }} />
                                                </div>
                                                <div className="lfm-fg" style={{ flex: 1 }}>
                                                    <label>Batch End Date</label>
                                                    <input type="date" className="lfm-input" value={endDate} onChange={e => { setEndDate(e.target.value); setLaunchFeedback(null); }} />
                                                </div>
                                                {(startDate && endDate) && (
                                                    <div style={{ display: 'flex', alignItems: 'flex-end' }}>
                                                        <button type="button" onClick={() => setIsEditingDates(false)} className="lfm-btn lfm-btn--primary">Done</button>
                                                    </div>
                                                )}
                                            </div>
                                        )}

                                        <div className="lfm-flags-panel" style={{ marginTop: '10px', padding: '10px 12px' }}>
                                            <label className="lfm-checkbox-row" style={{ margin: 0, fontSize: '0.8rem' }}>
                                                <input type="checkbox" checked={enforceStrictDeadline} onChange={e => setEnforceStrictDeadline(e.target.checked)} />
                                                Enforce strict deadline (Lock lessons after due date)
                                            </label>
                                        </div>
                                    </div>

                                    <div style={{ borderTop: '1px dashed var(--mlab-border)', paddingTop: '1rem' }}>
                                        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: '8px' }}>
                                            <div className="lfm-section-hdr" style={{ borderBottom: 'none', paddingBottom: 0, marginBottom: 0 }}>
                                                <ListChecks size={13} /> Lesson Pacing Schedule
                                            </div>

                                            <button
                                                type="button"
                                                onClick={handleRecalculateSchedule}
                                                disabled={!startDate || !endDate || units.length === 0}
                                                className="lfm-btn lfm-btn--ghost"
                                                style={{ padding: '4px 10px', fontSize: '0.7rem' }}
                                            >
                                                <RefreshCw size={11} /> Recalculate Pacing
                                            </button>
                                        </div>

                                        <div className="ca-choice-grid" style={{ marginBottom: '10px' }}>
                                            <button
                                                type="button"
                                                onClick={() => setGranularity('group')}
                                                className={`ca-choice ${granularity === 'group' ? 'is-checked' : ''}`}
                                                style={{ textAlign: 'left' }}
                                            >
                                                <div>
                                                    <strong><Layers size={13} /> Group by Topic</strong>
                                                    <span>Assign same due date to lessons in the same topic module.</span>
                                                </div>
                                            </button>

                                            <button
                                                type="button"
                                                onClick={() => setGranularity('lesson')}
                                                className={`ca-choice ${granularity === 'lesson' ? 'is-checked' : ''}`}
                                                style={{ textAlign: 'left' }}
                                            >
                                                <div>
                                                    <strong><Rows3 size={13} /> Per Lesson</strong>
                                                    <span>Distribute unique due dates evenly across individual lessons.</span>
                                                </div>
                                            </button>
                                        </div>

                                        {(!startDate || !endDate) && (
                                            <div style={{ fontSize: '0.78rem', color: 'var(--mlab-grey)', background: 'var(--mlab-bg)', padding: '10px 12px', border: '1px dashed var(--mlab-border)' }}>
                                                Select a <strong>Batch Start Date</strong> and <strong>Batch End Date</strong> above to automatically calculate lesson due dates.
                                            </div>
                                        )}

                                        {scheduleError && (
                                            <div className="lfm-error-banner" style={{ marginTop: '10px' }}>
                                                <AlertTriangle size={14} /> {scheduleError}
                                            </div>
                                        )}

                                        {previewSchedule && previewSchedule.length > 0 && !scheduleError && (
                                            <div style={{ marginTop: '10px', background: 'var(--mlab-green-bg)', border: '1px solid var(--mlab-green)', padding: '10px 12px' }}>
                                                <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
                                                    <div style={{ display: 'flex', alignItems: 'center', gap: '6px', color: 'var(--mlab-green-dark)', fontSize: '0.8rem', fontWeight: 700 }}>
                                                        <CheckCircle2 size={16} />
                                                        <span>
                                                            {previewSchedule.length} lesson(s) mapped across {distinctDueDates} distinct date(s)
                                                            {Object.keys(manualOverrides).length > 0 ? ` (${Object.keys(manualOverrides).length} custom override)` : ''}.
                                                        </span>
                                                    </div>
                                                    <button
                                                        type="button"
                                                        onClick={() => setShowScheduleDetails(!showScheduleDetails)}
                                                        className="ca-link-btn"
                                                        style={{ display: 'inline-flex', alignItems: 'center', gap: '4px' }}
                                                    >
                                                        <Eye size={12} /> {showScheduleDetails ? 'Hide' : 'Adjust Dates'}
                                                    </button>
                                                </div>

                                                {showScheduleDetails && (
                                                    <div style={{ marginTop: '10px', borderTop: '1px dashed var(--mlab-green)', paddingTop: '10px' }}>
                                                        <div style={{ maxHeight: '280px', overflowY: 'auto', background: '#ffffff', border: '1px solid var(--mlab-border)' }}>
                                                            <table style={{ width: '100%', fontSize: '0.75rem', borderCollapse: 'collapse', textAlign: 'left', fontFamily: 'var(--font-body)' }}>
                                                                <thead>
                                                                    <tr style={{ background: 'var(--mlab-bg)', borderBottom: '1px solid var(--mlab-border)', color: 'var(--mlab-grey)', position: 'sticky', top: 0, zIndex: 1 }}>
                                                                        <th style={{ padding: '6px 10px', width: '60%' }}>Lesson Title</th>
                                                                        <th style={{ padding: '6px 10px', width: '40%' }}>Due Date (Adjustable)</th>
                                                                    </tr>
                                                                </thead>
                                                                <tbody>
                                                                    {previewSchedule.map((entry, idx) => {
                                                                        const matchedUnit = units.find(u => u.id === entry.unitId) || units[idx];
                                                                        const isOverridden = Boolean(manualOverrides[entry.unitId]);
                                                                        return (
                                                                            <tr key={entry.unitId} style={{ borderBottom: '1px solid var(--mlab-border)', background: isOverridden ? '#fefce8' : 'transparent' }}>
                                                                                <td style={{ padding: '6px 10px', fontWeight: 700, color: 'var(--mlab-blue)' }}>
                                                                                    #{matchedUnit?.orderIndex || idx + 1} • {matchedUnit?.title}
                                                                                </td>
                                                                                <td style={{ padding: '4px 10px' }}>
                                                                                    <input
                                                                                        type="date"
                                                                                        className="lfm-input"
                                                                                        value={entry.dueDate}
                                                                                        min={startDate || undefined}
                                                                                        max={endDate || undefined}
                                                                                        onChange={e => handleOverrideDueDate(entry.unitId, e.target.value)}
                                                                                        style={{ padding: '3px 6px', fontSize: '0.75rem', width: '100%' }}
                                                                                    />
                                                                                </td>
                                                                            </tr>
                                                                        );
                                                                    })}
                                                                </tbody>
                                                            </table>
                                                        </div>
                                                    </div>
                                                )}
                                            </div>
                                        )}

                                    </div>
                                </div>
                            ) : (
                                <div style={{ padding: '24px 20px', background: 'var(--mlab-green-bg)', border: '2px solid var(--mlab-green)', color: 'var(--mlab-green-dark)', display: 'flex', flexDirection: 'column', alignItems: 'center', textAlign: 'center', gap: '8px' }}>
                                    <InfinityIcon size={36} color="var(--mlab-green-dark)" />
                                    <strong style={{ fontFamily: 'var(--font-heading)', fontSize: '1.05rem', textTransform: 'uppercase', letterSpacing: '0.05em' }}>
                                        Evergreen Mode Active
                                    </strong>
                                    <span style={{ fontSize: '0.84rem', maxWidth: '420px', lineHeight: 1.45 }}>
                                        Learners will gain immediate, unrestricted access to all <strong>{units.length}</strong> master lessons upon enrollment without hard expiry deadlines.
                                    </span>
                                </div>
                            )}

                        </div>
                    )}

                </div>

                {/* INLINE VALIDATION / ERROR BAR */}
                {launchFeedback && (
                    <div className="lfm-error-banner" style={{ margin: '0 1.5rem 0.75rem', flexShrink: 0 }}>
                        <AlertTriangle size={15} /> <span>{launchFeedback}</span>
                    </div>
                )}

                {/* FOOTER */}
                <div className="lfm-footer" style={{ flexShrink: 0 }}>
                    <button type="button" className="lfm-btn lfm-btn--ghost" onClick={onClose} disabled={launching}>
                        Cancel
                    </button>
                    <button
                        type="button"
                        onClick={handleLaunch}
                        disabled={launching}
                        className={`lfm-btn ${canLaunch ? 'lfm-btn--primary' : 'lfm-btn--green'}`}
                        style={{ minWidth: '170px', justifyContent: 'center' }}
                    >
                        {launching ? (
                            <><Loader2 size={14} className="lfm-spin" /> Launching…</>
                        ) : (
                            <><Rocket size={14} /> Launch This Run</>
                        )}
                    </button>
                </div>

            </div>
        </div>,
        document.body
    );
};
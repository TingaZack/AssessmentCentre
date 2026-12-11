// src/components/views/DashboardOverview/DashboardOverview.tsx

import React, { useMemo, useState, useEffect, useCallback } from 'react';
import { createPortal } from 'react-dom';
import { useNavigate } from 'react-router-dom';
import {
    LayoutDashboard, MapPin, BarChart2,
    FileSignature, Scale, MonitorPlay, BookOpen, Layers, Users, Building2,
    GraduationCap, AlertTriangle, ShieldCheck, ArrowUpRight, Activity, CheckCircle2, X
} from 'lucide-react';
import {
    BarChart, Bar, XAxis, YAxis, CartesianGrid, Tooltip as RechartsTooltip, ResponsiveContainer, Legend
} from 'recharts';
import { collection, query, where, getCountFromServer, getDocs } from 'firebase/firestore';

import { db } from '../../../lib/firebase';
import { useStore } from '../../../store/useStore';
import { CohortGeoMap, extractGeoLevels } from '../../common/CohortMap/CohortGeoMap';
import { AdvancedMapFilters, type AdvancedMapFilterState } from '../../common/CohortMap/AdvancedMapFilters';
import { ExportAnalyticsModal } from '../../common/ExportModal/ExportAnalyticsModal';
import './DashboardOverview.css';

/* ============================================================
   CONSTANTS
   ============================================================ */

const getAgeFromId = (idNumber?: string): number | null => {
    if (!idNumber || idNumber.length < 6) return null;
    const yearStr = idNumber.substring(0, 2);
    const monthStr = idNumber.substring(2, 4);
    const dayStr = idNumber.substring(4, 6);
    const currentYear = new Date().getFullYear();
    let year = parseInt(yearStr, 10);
    year += (year > currentYear % 100) ? 1900 : 2000;
    const birthDate = new Date(year, parseInt(monthStr, 10) - 1, parseInt(dayStr, 10));
    if (isNaN(birthDate.getTime())) return null;
    const ageDiffMs = Date.now() - birthDate.getTime();
    const ageDate = new Date(ageDiffMs);
    return Math.abs(ageDate.getUTCFullYear() - 1970);
};

/** Where each action card goes when clicked. Set a path to make a card clickable. */
const ROUTES: Record<'marking' | 'appeals' | 'live', string | undefined> = {
    marking: undefined,   // e.g. '/admin?tab=assessments'
    appeals: undefined,   // e.g. '/admin?tab=assessments'
    live: '/admin?tab=attendance',
};

type Tone = 'ok' | 'info' | 'warn' | 'crit' | 'neutral' | 'violet';

const pctOf = (value: number, total: number) =>
    total > 0 ? Math.min(100, Math.round((value / total) * 100)) : 0;

const SEGMENTS = 24;

/* ============================================================
   SMALL UI PIECES  (class names map 1:1 to DashboardOverview.theme.css)
   ============================================================ */

const Skel: React.FC<{ w?: number | string; h?: number | string }> = ({ w = '100%', h = 12 }) => (
    <span className="do-skel" style={{ width: w, height: h }} />
);

/** A square-segmented progress meter. Reads like a gauge, stays inside the square design language. */
const SegmentedMeter: React.FC<{ pct: number; value: number; loading?: boolean }> = ({ pct, value, loading }) => {
    const filled = loading ? 0 : value > 0 ? Math.max(1, Math.round((pct / 100) * SEGMENTS)) : 0;
    return (
        <div className="do-meter" role="img" aria-label={`${pct} percent`}>
            {Array.from({ length: SEGMENTS }).map((_, i) => (
                <span key={i} className={`do-meter__seg ${i < filled ? 'is-on' : ''}`} style={{ ['--i' as any]: i }} />
            ))}
        </div>
    );
};

/** The signature stat card: icon tile, status chip, big figure, segmented meter, footer. */
const OverviewCard: React.FC<{
    index?: number;
    tone: Tone;
    icon: React.ReactNode;
    label: string;
    status: string;
    live?: boolean;
    value: number;
    of?: number;
    ofLabel?: string;
    display?: 'count' | 'percent';
    hint: string;
    loading?: boolean;
    onClick?: () => void;
}> = ({ index = 0, tone, icon, label, status, live, value, of, ofLabel = '', display = 'count', hint, loading, onClick }) => {
    const Tag: any = onClick ? 'button' : 'div';
    const pct = of !== undefined ? pctOf(value, of) : 0;
    const big = display === 'percent' ? `${pct}%` : value.toLocaleString();
    const small = of === undefined
        ? null
        : display === 'percent'
            ? `${value.toLocaleString()} of ${of.toLocaleString()} ${ofLabel}`
            : `of ${of.toLocaleString()} ${ofLabel}`;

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
                <span className="do-status">{live && <i className="do-dot" />}{status}</span>
            </span>

            <span className="do-card__figure">
                {loading ? <Skel w={86} h={40} /> : <span className="do-card__value">{big}</span>}
                {small && !loading && <span className="do-card__of">{small}</span>}
            </span>

            <SegmentedMeter pct={pct} value={value} loading={loading} />

            <span className="do-card__foot">
                <span>{loading ? 'Checking…' : hint}</span>
                {onClick && <span className="do-card__go">Open <ArrowUpRight size={13} /></span>}
            </span>
        </Tag>
    );
};

/** A compact cell for the connected capacity strip. */
const StripCell: React.FC<{
    icon: React.ReactNode;
    label: string;
    value: number;
    of: number;
    ofLabel: string;
    hint: string;
    tone: Tone;
}> = ({ icon, label, value, of, ofLabel, hint, tone }) => {
    const pct = pctOf(value, of);
    return (
        <div className={`do-cell do-t-${tone}`}>
            <span className="do-cell__icon">{icon}</span>
            <span className="do-cell__body">
                <span className="do-cell__label">{label}</span>
                <span className="do-cell__figure">
                    <span className="do-cell__value">{value.toLocaleString()}</span>
                    <span className="do-cell__of">/ {of.toLocaleString()} {ofLabel}</span>
                </span>
                <span className="do-bar"><span style={{ width: `${pct}%` }} /></span>
                <span className="do-cell__hint">{hint}</span>
            </span>
        </div>
    );
};

const Section: React.FC<{ title: string; sub?: string; children: React.ReactNode }> = ({ title, sub, children }) => (
    <section className="do-section">
        <header className="do-section__head">
            <h2>{title}</h2>
            {sub && <p>{sub}</p>}
        </header>
        {children}
    </section>
);

const Panel: React.FC<{
    icon: React.ReactNode;
    title: string;
    chip?: React.ReactNode;
    className?: string;
    children: React.ReactNode;
}> = ({ icon, title, chip, className = '', children }) => (
    <div className={`do-panel ${className}`}>
        <div className="do-panel__head">
            <h3>{icon}{title}</h3>
            {chip}
        </div>
        {children}
    </div>
);

/** Square stacked bar + legend. Replaces the donut charts so everything stays on the same grid. */
const SplitBar: React.FC<{
    segments: { name: string; value: number; color: string }[];
    totalLabel: string;
    empty: string;
}> = ({ segments, totalLabel, empty }) => {
    const total = segments.reduce((a, s) => a + s.value, 0);
    if (total === 0) return <div className="do-panel__body"><div className="do-empty">{empty}</div></div>;
    return (
        <div className="do-panel__body do-split">
            <div className="do-split__total">
                <strong>{total.toLocaleString()}</strong>
                <span>{totalLabel}</span>
            </div>
            <div className="do-split__bar" role="img" aria-label={segments.map(s => `${s.name}: ${s.value}`).join(', ')}>
                {segments.map(s => (
                    <span key={s.name} title={`${s.name}: ${s.value}`} style={{ flexGrow: s.value, background: s.color }} />
                ))}
            </div>
            <ul className="do-legend">
                {segments.map(s => (
                    <li key={s.name}>
                        <i style={{ background: s.color }} />
                        <span className="do-legend__name">{s.name}</span>
                        <strong>{s.value.toLocaleString()}</strong>
                        <em>{pctOf(s.value, total)}%</em>
                    </li>
                ))}
            </ul>
        </div>
    );
};

/* ============================================================
   MAIN COMPONENT
   ============================================================ */

export const DashboardOverview: React.FC = () => {
    // Destructure fetch actions to guarantee data loads on direct navigation
    const { learners, cohorts, programmes, settings, fetchLearners, fetchCohorts, fetchProgrammes } = useStore();
    const navigate = useNavigate();

    const [totalSubmissions, setTotalSubmissions] = useState(0);
    const [pendingAppealsCount, setPendingAppealsCount] = useState(0);
    const [pendingGradingCount, setPendingGradingCount] = useState(0);
    const [liveClassesCount, setLiveClassesCount] = useState(0);
    const [metricsLoading, setMetricsLoading] = useState(true);

    const [isMapFullscreen, setIsMapFullscreen] = useState(false);
    const [selectedMapLocation, setSelectedMapLocation] = useState<string | null>(null);
    const [mapProgrammeId, setMapProgrammeId] = useState<string>('all');
    const [mapCohortId, setMapCohortId] = useState<string>('all');
    const [showExportAnalyticsModal, setShowExportAnalyticsModal] = useState(false);
    const [surveyTemplates, setSurveyTemplates] = useState<any[]>([]);
    const [allSurveyResponses, setAllSurveyResponses] = useState<any[]>([]);

    const [mapFilters, setMapFilters] = useState<AdvancedMapFilterState>({
        statuses: [],
        genders: [],
        equityGroups: [],
        performance: [],
        minAge: 16,
        maxAge: 65,
        geoLevels: ['province', 'district', 'municipality', 'city']
    });

    // ─── INITIALIZE GLOBAL STORE DATA ───
    useEffect(() => {
        if (learners.length === 0 && fetchLearners) fetchLearners();
        if (cohorts.length === 0 && fetchCohorts) fetchCohorts();
        if (programmes.length === 0 && fetchProgrammes) fetchProgrammes();
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, []);

    // ─── LIVE ACTIONABLE METRICS & SURVEYS ───
    useEffect(() => {
        let cancelled = false;
        const run = async () => {
            try {
                const subs = collection(db, 'learner_submissions');
                const todayStr = new Date().toISOString().split('T')[0];
                const [all, appealed, submitted, live, surveysSnap, responsesSnap] = await Promise.all([
                    getCountFromServer(subs),
                    getCountFromServer(query(subs, where('status', '==', 'appealed'))),
                    getCountFromServer(query(subs, where('status', '==', 'submitted'))),
                    getCountFromServer(query(
                        collection(db, 'kiosk_sessions'),
                        where('date', '==', todayStr),
                        where('status', '==', 'active')
                    )),
                    getDocs(collection(db, 'surveys')),
                    getDocs(collection(db, 'survey_responses')),
                ]);
                if (cancelled) return;
                setTotalSubmissions(all.data().count);
                setPendingAppealsCount(appealed.data().count);
                setPendingGradingCount(submitted.data().count);
                setLiveClassesCount(live.data().count);
                setSurveyTemplates(surveysSnap.docs.map(d => ({ id: d.id, ...d.data() })).filter((s: any) => s.isActive !== false));
                setAllSurveyResponses(responsesSnap.docs.map(d => ({ id: d.id, ...d.data() })));
            } catch (err) {
                console.error('Failed to fetch live admin metrics:', err);
            } finally {
                if (!cancelled) setMetricsLoading(false);
            }
        };
        run();
        return () => { cancelled = true; };
    }, []);

    // Escape exits the full-screen map
    useEffect(() => {
        if (!isMapFullscreen) return;
        const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') setIsMapFullscreen(false); };
        window.addEventListener('keydown', onKey);
        return () => window.removeEventListener('keydown', onKey);
    }, [isMapFullscreen]);

    // ─── CORE ACADEMIC KPIs ───
    const activeLearners = useMemo(() => learners.filter(l => !l.isArchived), [learners]);
    const totalEnrollments = activeLearners.length;
    const securedCertificates = useMemo(() => activeLearners.filter(l => l.isBlockchainVerified).length, [activeLearners]);
    const eisaReadyCount = useMemo(() => activeLearners.filter(l => l.eisaAdmission).length, [activeLearners]);

    // ─── SYSTEM THROUGHPUT ───
    const activeProgrammesCount = useMemo(() => programmes.filter(p => !p.isArchived).length, [programmes]);

    // Memoised so downstream memos don't recompute on every render
    const today = useMemo(() => {
        const d = new Date();
        d.setHours(0, 0, 0, 0);
        return d;
    }, []);

    const { upcomingCohorts, ongoingCohorts, concludedCohorts, activeCampusesCount } = useMemo(() => {
        let upcoming = 0, ongoing = 0, concluded = 0;
        const campusIds = new Set<string>();
        cohorts.filter(c => !c.isArchived).forEach(c => {
            const startDate = new Date(c.startDate);
            const endDate = new Date(c.endDate);
            if (startDate > today) upcoming++;
            else if (endDate < today) concluded++;
            else ongoing++;
            if (c.campusId) campusIds.add(c.campusId);
        });
        return { upcomingCohorts: upcoming, ongoingCohorts: ongoing, concludedCohorts: concluded, activeCampusesCount: campusIds.size };
    }, [cohorts, today]);

    // ─── AT-RISK & QA INTELLIGENCE ───
    const atRiskLearnersCount = useMemo(() => {
        let count = 0;
        activeLearners.forEach(l => {
            if (l.eisaAdmission) return;
            let hasNYC = false;
            const checkNYC = (mod: any) => {
                const s = mod.status?.toLowerCase();
                if (s === 'not yet competent' || s === 'nyc' || s === 'fail') hasNYC = true;
            };
            l.knowledgeModules?.forEach(checkNYC);
            l.practicalModules?.forEach(checkNYC);
            l.workExperienceModules?.forEach(checkNYC);

            let isOverdue = false;
            if (l.trainingEndDate) {
                const parts = l.trainingEndDate.split('-');
                if (parts.length === 3) {
                    const isYearFirst = parts[0].length === 4;
                    const endDate = isYearFirst
                        ? new Date(Number(parts[0]), Number(parts[1]) - 1, Number(parts[2]))
                        : new Date(Number(parts[2]), Number(parts[1]) - 1, Number(parts[0]));
                    if (endDate < today) isOverdue = true;
                }
            }
            if (hasNYC || isOverdue) count++;
        });
        return count;
    }, [activeLearners, today]);

    // ─── GEOGRAPHIC DATA AGGREGATION (CohortGeoMap + AdvancedMapFilters) ───
    const uniqueActiveLearners = useMemo(() => {
        const map = new Map<string, any>();
        activeLearners.forEach(l => {
            const id = l.idNumber || l.learnerId || l.id;
            if (!map.has(id)) map.set(id, l);
        });
        return Array.from(map.values());
    }, [activeLearners]);

    const activeProgrammesList = useMemo(() => programmes.filter(p => !p.isArchived), [programmes]);
    const activeCohortsList = useMemo(() => cohorts.filter(c => !c.isArchived), [cohorts]);

    const availableMapCohorts = useMemo(() => {
        if (mapProgrammeId === 'all') return activeCohortsList;
        return activeCohortsList.filter(c => c.programmeId === mapProgrammeId);
    }, [activeCohortsList, mapProgrammeId]);

    const programmeScopedLearners = useMemo(() => {
        return uniqueActiveLearners.filter(l => {
            const learnerCohort = activeCohortsList.find(c => c.id === l.cohortId);
            const resolvedProgId = (l as any).programmeId || (l as any).qualificationId || learnerCohort?.programmeId;
            if (mapProgrammeId !== 'all' && resolvedProgId !== mapProgrammeId) return false;
            if (mapCohortId !== 'all' && l.cohortId !== mapCohortId) return false;
            return true;
        });
    }, [uniqueActiveLearners, activeCohortsList, mapProgrammeId, mapCohortId]);

    const advancedFilteredLearners = useMemo(() => {
        return programmeScopedLearners.filter(l => {
            const demos = l.demographics || (l as any);

            if (mapFilters.statuses.length > 0) {
                const s = String(l.status || 'active').toLowerCase();
                const isDropped = s.includes('drop') || s.includes('withdrawn') || s.includes('inactive');
                const normalized = isDropped ? 'dropped' : 'active';
                if (!mapFilters.statuses.includes(normalized)) return false;
            }

            if (mapFilters.genders.length > 0) {
                const rawGender = String(demos.genderCode || demos.gender || (l as any).gender || '').toUpperCase().trim();
                const gender = rawGender.startsWith('F') ? 'F' : rawGender.startsWith('M') ? 'M' : 'U';
                if (!mapFilters.genders.includes(gender)) return false;
            }

            if (mapFilters.equityGroups.length > 0) {
                const equity = String(demos.equityCode || '');
                if (!mapFilters.equityGroups.includes(equity)) return false;
            }

            const age = getAgeFromId(l.idNumber);
            if (age !== null && (age < mapFilters.minAge || age > mapFilters.maxAge)) return false;

            if (mapFilters.surveyId) {
                const learnerEmail = String(l.email || demos.learnerEmailAddress || '').toLowerCase().trim();
                const learnerId = l.learnerId || l.id;

                const learnerResponses = allSurveyResponses.filter(r => {
                    if (r.surveyId !== mapFilters.surveyId) return false;
                    const rEmail = String(r.learnerEmail || '').toLowerCase().trim();
                    return Boolean((r.learnerId && r.learnerId === learnerId) || (rEmail && learnerEmail && rEmail === learnerEmail));
                });

                const hasCompleted = learnerResponses.length > 0;
                if (mapFilters.surveyStatus === 'completed' && !hasCompleted) return false;
                if (mapFilters.surveyStatus === 'pending' && hasCompleted) return false;

                if (hasCompleted && mapFilters.surveyQuestionId && mapFilters.surveyAnswerValues && mapFilters.surveyAnswerValues.length > 0) {
                    const filterValuesLower = mapFilters.surveyAnswerValues.map(v => String(v).trim().toLowerCase());
                    const hasMatchingAnswer = learnerResponses.some(response => {
                        const rawAnswer = response.answers?.[mapFilters.surveyQuestionId as string];
                        if (rawAnswer === undefined || rawAnswer === null || rawAnswer === '') return false;
                        if (Array.isArray(rawAnswer)) {
                            return rawAnswer.some(val => filterValuesLower.includes(String(val).trim().toLowerCase()));
                        }
                        return filterValuesLower.includes(String(rawAnswer).trim().toLowerCase());
                    });
                    if (!hasMatchingAnswer) return false;
                }
            }

            return true;
        });
    }, [programmeScopedLearners, mapFilters, allSurveyResponses]);

    const fullyFilteredMapLearners = useMemo(() => {
        if (!selectedMapLocation || selectedMapLocation === 'all') return advancedFilteredLearners;

        return advancedFilteredLearners.filter(learner => {
            const demos = learner.demographics || (learner as any);
            const provName = String(demos.provinceName || demos.province || '').trim();
            const district = String(demos.districtOrMetro || demos.districtMunicipality || demos.district || '').trim();
            const muni = String(demos.localMunicipality || demos.municipality || '').trim();
            const town = String(demos.learnerHomeAddress2 || demos.city || demos.town || '').trim();

            if (selectedMapLocation === 'Not specified') {
                return !provName && !district && !muni && !town;
            }

            const filterLower = selectedMapLocation.toLowerCase().trim();
            if (provName && provName.toLowerCase() === filterLower) return true;
            if (district && district.toLowerCase() === filterLower) return true;
            if (muni && muni.toLowerCase() === filterLower) return true;
            if (town && town.toLowerCase() === filterLower) return true;

            const allGeoParts = [provName, district, muni, town].filter(Boolean).join(', ').toLowerCase();
            return allGeoParts.includes(filterLower);
        });
    }, [advancedFilteredLearners, selectedMapLocation]);

    const geoTree = useMemo(() => {
        const tree: Record<string, any> = {};
        advancedFilteredLearners.forEach(l => {
            const demos = l.demographics || (l as any);
            const prov = String(demos.provinceName || demos.province || 'Unspecified').trim();
            const dist = String(demos.districtOrMetro || demos.districtMunicipality || demos.district || 'Unspecified').trim();
            const muni = String(demos.localMunicipality || demos.municipality || 'Unspecified').trim();

            if (!tree[prov]) tree[prov] = { count: 0, districts: {} };
            tree[prov].count++;
            if (!tree[prov].districts[dist]) tree[prov].districts[dist] = { count: 0, municipalities: {} };
            tree[prov].districts[dist].count++;
            if (!tree[prov].districts[dist].municipalities[muni]) tree[prov].districts[dist].municipalities[muni] = 0;
            tree[prov].districts[dist].municipalities[muni]++;
        });
        return tree;
    }, [advancedFilteredLearners]);

    const locationStats = useMemo(() => {
        const counts = new Map<string, number>();
        advancedFilteredLearners.forEach(l => {
            const demos = l.demographics || (l as any);
            const label =
                String(demos.provinceName || demos.province || '').trim() ||
                String(demos.districtOrMetro || demos.district || '').trim() ||
                String(demos.learnerHomeAddress2 || demos.city || '').trim() ||
                'Not specified';
            counts.set(label, (counts.get(label) || 0) + 1);
        });
        return Array.from(counts.entries())
            .map(([name, count]) => ({ name, count }))
            .sort((a, b) => b.count - a.count);
    }, [advancedFilteredLearners]);

    const activeLocationsCount = useMemo(() => {
        const uniqueGroups = new Set<string>();
        fullyFilteredMapLearners.forEach(l => {
            const demos = l.demographics || (l as any);
            let groupName = 'Not specified';
            if (mapFilters.geoLevels.includes('city')) {
                const city = String(demos.learnerHomeAddress2 || demos.city || demos.town || '').trim();
                if (city) groupName = city;
            }
            if (groupName === 'Not specified' && mapFilters.geoLevels.includes('municipality')) {
                const muni = String(demos.localMunicipality || demos.municipality || '').trim();
                if (muni) groupName = muni;
            }
            if (groupName === 'Not specified' && mapFilters.geoLevels.includes('district')) {
                const district = String(demos.districtOrMetro || demos.districtMunicipality || demos.district || '').trim();
                if (district) groupName = district;
            }
            if (groupName === 'Not specified' && mapFilters.geoLevels.includes('province')) {
                const provName = String(demos.provinceName || demos.province || '').trim();
                if (provName) groupName = provName;
            }
            uniqueGroups.add(groupName);
        });
        return uniqueGroups.size;
    }, [fullyFilteredMapLearners, mapFilters.geoLevels]);

    const { mapFemaleCount, mapMaleCount } = useMemo(() => {
        let f = 0, m = 0;
        programmeScopedLearners.forEach(l => {
            const demos = l.demographics || (l as any);
            const g = String(demos.genderCode || demos.gender || (l as any).gender || '').toUpperCase().trim();
            if (g.startsWith('F')) f++;
            else if (g.startsWith('M')) m++;
        });
        return { mapFemaleCount: f, mapMaleCount: m };
    }, [programmeScopedLearners]);

    const handleMapLocationSelect = useCallback((loc: string | null) => {
        setSelectedMapLocation(prev => (prev === loc ? null : loc));
    }, []);

    const dynamicLocations = useMemo(() => extractGeoLevels(programmeScopedLearners), [programmeScopedLearners]);

    // ─── CHART DATA ───
    const assessmentData = useMemo(() => {
        const stats = {
            Knowledge: { Competent: 0, NYC: 0, InProgress: 0 },
            Practical: { Competent: 0, NYC: 0, InProgress: 0 },
            Workplace: { Competent: 0, NYC: 0, InProgress: 0 }
        };
        const categorize = (status: string, category: 'Knowledge' | 'Practical' | 'Workplace') => {
            const s = status?.toLowerCase() || '';
            if (s === 'competent' || s === 'c' || s === 'pass') stats[category].Competent += 1;
            else if (s === 'not yet competent' || s === 'nyc' || s === 'fail') stats[category].NYC += 1;
            else stats[category].InProgress += 1;
        };
        activeLearners.forEach(l => {
            l.knowledgeModules?.forEach(m => categorize(m.status, 'Knowledge'));
            l.practicalModules?.forEach(m => categorize(m.status, 'Practical'));
            l.workExperienceModules?.forEach(m => categorize(m.status, 'Workplace'));
        });
        return [
            { name: 'Knowledge', ...stats.Knowledge },
            { name: 'Practical', ...stats.Practical },
            { name: 'Workplace', ...stats.Workplace }
        ];
    }, [activeLearners]);

    const assessmentTotal = useMemo(
        () => assessmentData.reduce((a, r) => a + r.Competent + r.NYC + r.InProgress, 0),
        [assessmentData]
    );

    const cohortSegments = [
        { name: 'Ongoing', value: ongoingCohorts, color: 'var(--mlab-blue)' },
        { name: 'Concluded', value: concludedCohorts, color: 'var(--mlab-green)' },
        { name: 'Upcoming', value: upcomingCohorts, color: '#8b5cf6' }
    ];

    const certSegments = [
        { name: 'Secured on blockchain', value: securedCertificates, color: 'var(--mlab-green)' },
        { name: 'Pending mint', value: Math.max(0, totalEnrollments - securedCertificates), color: '#f59e0b' }
    ];

    const tooltipStyle = {
        borderRadius: 0,
        border: '1px solid var(--mlab-border)',
        boxShadow: '0 12px 28px -12px rgba(5,46,58,0.3)',
        fontFamily: 'var(--font-body)',
        fontSize: '0.82rem',
    };
    const axisTick = { fontSize: 12, fill: 'var(--mlab-grey)', fontFamily: 'var(--font-body)' };

    // ─── DERIVED UI STATE ───
    const attentionCount = pendingGradingCount + pendingAppealsCount;
    const dateLabel = today.toLocaleDateString('en-ZA', { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' });

    const markingPct = pctOf(pendingGradingCount, totalSubmissions);
    const appealsPct = pctOf(pendingAppealsCount, totalSubmissions);
    const eisaPct = pctOf(eisaReadyCount, totalEnrollments);
    const riskPct = pctOf(atRiskLearnersCount, totalEnrollments);
    const web3Pct = pctOf(securedCertificates, totalEnrollments);
    const totalCampuses = settings?.campuses?.length || activeCampusesCount;

    const go = (path?: string) => (path ? () => navigate(path) : undefined);

    return (
        <div className="do-page">

            {/* ── LAYER 1 · HERO ── */}
            <header className="do-hero">
                <div className="do-hero__left">
                    <div className="do-hero__icon"><LayoutDashboard size={28} /></div>
                    <div>
                        <span className="do-hero__eyebrow">Operations · Admin</span>
                        <h1 className="do-hero__title">System Overview</h1>
                        <p className="do-hero__sub">High-level insights into academic performance, enrolments and real-time operations.</p>
                    </div>
                </div>

                <div className="do-hero__right">
                    <span className="do-hero__date">{dateLabel}</span>
                    <span className={`do-pill ${metricsLoading ? '' : attentionCount > 0 ? 'is-warn' : 'is-ok'}`}>
                        {metricsLoading
                            ? <><Activity size={13} /> Checking queues…</>
                            : attentionCount > 0
                                ? <><AlertTriangle size={13} /> {attentionCount.toLocaleString()} item{attentionCount !== 1 ? 's' : ''} need attention</>
                                : <><CheckCircle2 size={13} /> All queues clear</>}
                    </span>
                </div>
            </header>

            {/* ── LAYER 2 · ACTION CARDS (float over the hero edge) ── */}
            <section className="do-actions" aria-label="Action and operations">
                <OverviewCard
                    index={0}
                    tone={pendingGradingCount > 0 ? 'warn' : 'ok'}
                    icon={<FileSignature size={18} />}
                    label="Pending Marking"
                    status={pendingGradingCount > 0 ? 'Needs marking' : 'All clear'}
                    value={pendingGradingCount}
                    of={totalSubmissions}
                    ofLabel="submissions"
                    hint={totalSubmissions > 0 ? `${markingPct}% of all submissions await a grade` : 'No submissions yet'}
                    loading={metricsLoading}
                    onClick={go(ROUTES.marking)}
                />
                <OverviewCard
                    index={1}
                    tone={pendingAppealsCount > 0 ? 'crit' : 'ok'}
                    icon={<Scale size={18} />}
                    label="Active Appeals"
                    status={pendingAppealsCount > 0 ? 'Needs review' : 'None open'}
                    value={pendingAppealsCount}
                    of={totalSubmissions}
                    ofLabel="submissions"
                    hint={pendingAppealsCount > 0 ? `${appealsPct}% of submissions are under appeal` : 'No open appeals'}
                    loading={metricsLoading}
                    onClick={go(ROUTES.appeals)}
                />
                <OverviewCard
                    index={2}
                    tone={liveClassesCount > 0 ? 'info' : 'neutral'}
                    icon={<MonitorPlay size={18} />}
                    label="Live Classes"
                    status={liveClassesCount > 0 ? 'Live now' : 'Quiet'}
                    live={liveClassesCount > 0}
                    value={liveClassesCount}
                    of={ongoingCohorts}
                    ofLabel="running cohorts"
                    hint="Kiosk sessions active today"
                    loading={metricsLoading}
                    onClick={go(ROUTES.live)}
                />
            </section>

            {/* ── CAPACITY & THROUGHPUT ── */}
            <Section title="Capacity & Throughput" sub="What is running, against everything on record.">
                <div className="do-strip">
                    <StripCell
                        tone="info" icon={<BookOpen size={18} />} label="Active Qualifications"
                        value={activeProgrammesCount} of={programmes.length} ofLabel="total"
                        hint={`${pctOf(activeProgrammesCount, programmes.length)}% of qualifications are live`}
                    />
                    <StripCell
                        tone="violet" icon={<Layers size={18} />} label="Active Cohorts"
                        value={ongoingCohorts} of={cohorts.length} ofLabel="total"
                        hint={`${upcomingCohorts} upcoming · ${concludedCohorts} concluded`}
                    />
                    <StripCell
                        tone="ok" icon={<Users size={18} />} label="Active Learners"
                        value={totalEnrollments} of={learners.length} ofLabel="on record"
                        hint={`${uniqueActiveLearners.length.toLocaleString()} unique people`}
                    />
                    <StripCell
                        tone="warn" icon={<Building2 size={18} />} label="Active Campuses"
                        value={activeCampusesCount} of={totalCampuses} ofLabel="campuses"
                        hint="With live or scheduled cohorts"
                    />
                </div>
            </Section>

            {/* ── QUALITY ASSURANCE & CERTIFICATION ── */}
            <Section title="Quality Assurance & Certification" sub="Readiness, risk and certificate integrity across active learners.">
                <div className="do-qa">
                    <OverviewCard
                        index={0}
                        tone={eisaPct >= 50 ? 'ok' : 'info'}
                        icon={<GraduationCap size={18} />}
                        label="EISA Readiness"
                        status={eisaPct >= 50 ? 'On track' : eisaReadyCount > 0 ? 'Building' : 'Not started'}
                        value={eisaReadyCount}
                        of={totalEnrollments}
                        ofLabel="learners"
                        display="percent"
                        hint="Learners admitted to the EISA"
                    />
                    <OverviewCard
                        index={1}
                        tone={riskPct >= 20 ? 'crit' : atRiskLearnersCount > 0 ? 'warn' : 'ok'}
                        icon={<AlertTriangle size={18} />}
                        label="At-Risk Analytics"
                        status={riskPct >= 20 ? 'Intervene' : atRiskLearnersCount > 0 ? 'Watch' : 'All clear'}
                        value={atRiskLearnersCount}
                        of={totalEnrollments}
                        ofLabel="learners"
                        display="percent"
                        hint="NYC results or an overdue training end date"
                    />
                    <OverviewCard
                        index={2}
                        tone="violet"
                        icon={<ShieldCheck size={18} />}
                        label="Web3 Certificates"
                        status={totalEnrollments > 0 && web3Pct === 100 ? 'Complete' : 'Minting'}
                        value={securedCertificates}
                        of={totalEnrollments}
                        ofLabel="learners"
                        display="percent"
                        hint="Certificates secured on the blockchain"
                    />
                </div>
            </Section>

            {/* ── FULLSCREEN INTERACTIVE MAP WITH ADVANCED FILTER SIDEBAR ── */}
            {isMapFullscreen && createPortal(
                <div className="do-page" style={{ position: 'fixed', inset: 0, zIndex: 999999, padding: 0, backgroundColor: 'var(--mlab-white)', display: 'flex', flexDirection: 'row' }}>
                    <AdvancedMapFilters
                        filters={mapFilters}
                        setFilters={setMapFilters}
                        activeFemaleCount={mapFemaleCount}
                        activeMaleCount={mapMaleCount}
                        totalActive={programmeScopedLearners.length}
                        availableSurveys={surveyTemplates}
                        cohortSurveyResponses={allSurveyResponses}
                        filteredCount={fullyFilteredMapLearners.length}
                        locationCount={activeLocationsCount}
                        geoTree={geoTree}
                        selectedLocation={selectedMapLocation}
                        onSelectLocation={handleMapLocationSelect}
                        onClose={() => setIsMapFullscreen(false)}
                    />
                    <div style={{ flex: 1, display: 'flex', flexDirection: 'column', minWidth: 0 }}>
                        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 12, padding: '10px 16px', background: 'var(--mlab-bg)', borderBottom: '1px solid var(--mlab-border)', flexWrap: 'wrap' }}>
                            <div style={{ display: 'flex', alignItems: 'center', gap: 10, flexWrap: 'wrap' }}>
                                <span className="do-chip">National Scope</span>
                                <select
                                    value={mapProgrammeId}
                                    onChange={(e) => { setMapProgrammeId(e.target.value); setMapCohortId('all'); setSelectedMapLocation(null); }}
                                    style={{ padding: '6px 10px', border: '1px solid var(--mlab-border)', background: '#fff', fontSize: '0.78rem', fontWeight: 700, color: 'var(--mlab-blue)' }}
                                >
                                    <option value="all">All Programmes ({activeProgrammesCount})</option>
                                    {activeProgrammesList.map(p => <option key={p.id} value={p.id}>{p.name}</option>)}
                                </select>
                                <select
                                    value={mapCohortId}
                                    onChange={(e) => { setMapCohortId(e.target.value); setSelectedMapLocation(null); }}
                                    style={{ padding: '6px 10px', border: '1px solid var(--mlab-border)', background: '#fff', fontSize: '0.78rem', fontWeight: 700, color: 'var(--mlab-blue)' }}
                                >
                                    <option value="all">All Cohorts ({availableMapCohorts.length})</option>
                                    {availableMapCohorts.map(c => <option key={c.id} value={c.id}>{c.name}</option>)}
                                </select>
                                {(mapProgrammeId !== 'all' || mapCohortId !== 'all' || selectedMapLocation) && (
                                    <button type="button" onClick={() => { setMapProgrammeId('all'); setMapCohortId('all'); setSelectedMapLocation(null); }} style={{ display: 'inline-flex', alignItems: 'center', gap: 4, padding: '6px 10px', background: '#fef2f2', color: '#b91c1c', border: '1px solid #fecaca', fontSize: '0.75rem', fontWeight: 700, cursor: 'pointer' }}>
                                        <X size={12} /> Reset
                                    </button>
                                )}
                            </div>
                            <span style={{ fontSize: '0.78rem', fontWeight: 700, color: 'var(--mlab-blue)' }}>
                                Showing {fullyFilteredMapLearners.length} of {uniqueActiveLearners.length} Learners
                            </span>
                        </div>

                        <div style={{ flex: 1, minHeight: 0, display: 'flex', flexDirection: 'column' }}>
                            <CohortGeoMap
                                learners={fullyFilteredMapLearners}
                                allLearners={advancedFilteredLearners}
                                selectedLocation={selectedMapLocation}
                                onSelectLocation={handleMapLocationSelect}
                                isFullscreen={true}
                                onToggleFullscreen={() => setIsMapFullscreen(false)}
                                visibleGeoLevels={mapFilters.geoLevels}
                                onExport={() => setShowExportAnalyticsModal(true)}
                            />
                        </div>
                    </div>
                </div>,
                document.body
            )}

            <ExportAnalyticsModal
                isOpen={showExportAnalyticsModal}
                onClose={() => setShowExportAnalyticsModal(false)}
                allLearners={uniqueActiveLearners}
                filteredLearners={fullyFilteredMapLearners}
                cohortAnalytics={{
                    systemActiveCount: totalEnrollments,
                    droppedCount: learners.length - totalEnrollments,
                    totalCount: learners.length,
                    globalRetention: learners.length > 0 ? Math.round((totalEnrollments / learners.length) * 100) : 100
                }}
                cohortName={
                    mapCohortId !== 'all'
                        ? (activeCohortsList.find(c => c.id === mapCohortId)?.name || 'Selected Cohort')
                        : mapProgrammeId !== 'all'
                            ? (activeProgrammesList.find(p => p.id === mapProgrammeId)?.name || 'Selected Programme')
                            : 'All Programmes (National)'
                }
                surveyTemplates={surveyTemplates}
                cohortSurveyResponses={allSurveyResponses}
            />

            {/* ── GEOGRAPHIC DISTRIBUTION ── */}
            <Section title="Geographic Distribution" sub="Where active applicants and learners are concentrated.">
                <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap', marginBottom: '0.9rem' }}>
                    <select
                        aria-label="Filter geographic distribution by programme"
                        value={mapProgrammeId}
                        onChange={(e) => { setMapProgrammeId(e.target.value); setMapCohortId('all'); setSelectedMapLocation(null); }}
                        style={{ padding: '6px 10px', border: '1px solid var(--mlab-border)', background: '#fff', fontSize: '0.78rem', fontWeight: 700, color: 'var(--mlab-blue)' }}
                    >
                        <option value="all">All Programmes ({activeProgrammesCount})</option>
                        {activeProgrammesList.map(p => <option key={p.id} value={p.id}>{p.name}</option>)}
                    </select>

                    <select
                        aria-label="Filter geographic distribution by region"
                        value={selectedMapLocation || 'all'}
                        onChange={(e) => setSelectedMapLocation(e.target.value === 'all' ? null : e.target.value)}
                        style={{ padding: '6px 10px', border: '1px solid var(--mlab-border)', background: '#fff', fontSize: '0.78rem', fontWeight: 700, color: 'var(--mlab-blue)' }}
                    >
                        <option value="all">All Regions ({programmeScopedLearners.length})</option>
                        {dynamicLocations.provinces.length > 0 && (
                            <optgroup label="Provinces">
                                {dynamicLocations.provinces.map(loc => <option key={loc} value={loc}>{loc}</option>)}
                            </optgroup>
                        )}
                        {dynamicLocations.districts.length > 0 && (
                            <optgroup label="Districts & Metros">
                                {dynamicLocations.districts.map(loc => <option key={loc} value={loc}>{loc}</option>)}
                            </optgroup>
                        )}
                        {dynamicLocations.municipalities.length > 0 && (
                            <optgroup label="Local Municipalities">
                                {dynamicLocations.municipalities.map(loc => <option key={loc} value={loc}>{loc}</option>)}
                            </optgroup>
                        )}
                        {dynamicLocations.cities.length > 0 && (
                            <optgroup label="Cities & Towns">
                                {dynamicLocations.cities.map(loc => <option key={loc} value={loc}>{loc}</option>)}
                            </optgroup>
                        )}
                        {dynamicLocations.hasUnspecified && <option value="Not specified">Not specified</option>}
                    </select>

                    {selectedMapLocation && (
                        <button type="button" onClick={() => setSelectedMapLocation(null)} style={{ display: 'inline-flex', alignItems: 'center', gap: 4, padding: '6px 10px', background: '#fef2f2', color: '#b91c1c', border: '1px solid #fecaca', fontSize: '0.75rem', fontWeight: 700, cursor: 'pointer' }}>
                            <X size={12} /> {selectedMapLocation}
                        </button>
                    )}

                    <span className="do-chip">{fullyFilteredMapLearners.length.toLocaleString()} mapped profiles</span>
                </div>

                <div className="do-geo">
                    <div className="do-panel" style={{ height: '440px', overflow: 'hidden', display: 'flex', flexDirection: 'column' }}>
                        {!isMapFullscreen && (
                            <CohortGeoMap
                                learners={fullyFilteredMapLearners}
                                allLearners={advancedFilteredLearners}
                                selectedLocation={selectedMapLocation}
                                onSelectLocation={handleMapLocationSelect}
                                isFullscreen={false}
                                onToggleFullscreen={() => setIsMapFullscreen(true)}
                                visibleGeoLevels={mapFilters.geoLevels}
                            />
                        )}
                    </div>

                    <Panel icon={<BarChart2 size={16} />} title="Top Active Hubs" chip={<span className="do-chip">{locationStats.length} hubs</span>}>
                        <div className="do-hubs" style={{ flex: '1 1 auto', minHeight: 0, overflowY: 'auto' }}>
                            {locationStats.length > 0 ? locationStats.map((loc, idx) => {
                                const pct = pctOf(loc.count, advancedFilteredLearners.length);
                                const isSelected = selectedMapLocation?.toLowerCase() === loc.name.toLowerCase();
                                return (
                                    <div
                                        key={loc.name}
                                        onClick={() => handleMapLocationSelect(loc.name)}
                                        className={`do-hub ${idx === 0 ? 'is-top' : ''} ${isSelected ? 'is-active' : ''}`}
                                        style={{ cursor: 'pointer', background: isSelected ? 'var(--mlab-green-bg)' : undefined }}
                                        title="Click to filter map by this hub"
                                    >
                                        <span className="do-hub__rank">{String(idx + 1).padStart(2, '0')}</span>
                                        <span className="do-hub__main">
                                            <span className="do-hub__name">{loc.name}</span>
                                            <span className="do-bar"><span style={{ width: `${pct}%` }} /></span>
                                        </span>
                                        <span className="do-hub__num">
                                            <strong>{loc.count}</strong>
                                            <em>{pct}%</em>
                                        </span>
                                    </div>
                                );
                            }) : (
                                <div className="do-empty">No geographic data mapped yet.</div>
                            )}
                        </div>
                    </Panel>
                </div>
            </Section>

            {/* ── PERFORMANCE ANALYTICS ── */}
            <Section title="Performance Analytics" sub="Assessment outcomes, cohort pipeline and certification progress.">
                <div className="do-charts">
                    <Panel
                        icon={<Activity size={16} />}
                        title="Formative Assessment Health"
                        chip={<span className="do-chip">{assessmentTotal.toLocaleString()} module records</span>}
                    >
                        <div className="do-panel__body do-chart">
                            {assessmentTotal === 0 ? (
                                <div className="do-empty">No assessment records yet.</div>
                            ) : (
                                <ResponsiveContainer width="100%" height="100%">
                                    <BarChart data={assessmentData} margin={{ top: 5, right: 16, left: -20, bottom: 5 }}>
                                        <CartesianGrid strokeDasharray="3 3" vertical={false} stroke="var(--mlab-border)" />
                                        <XAxis dataKey="name" tick={axisTick} axisLine={false} tickLine={false} />
                                        <YAxis tick={axisTick} axisLine={false} tickLine={false} />
                                        <RechartsTooltip cursor={{ fill: 'var(--mlab-bg)' }} contentStyle={tooltipStyle} />
                                        <Legend verticalAlign="top" height={36} iconType="square" wrapperStyle={{ fontSize: '12px', fontFamily: 'var(--font-body)' }} />
                                        <Bar dataKey="Competent" stackId="a" fill="var(--mlab-green)" maxBarSize={72} />
                                        <Bar dataKey="InProgress" stackId="a" fill="var(--mlab-blue)" name="In Progress" maxBarSize={72} />
                                        <Bar dataKey="NYC" stackId="a" fill="var(--mlab-red)" name="Not Yet Competent" maxBarSize={72} />
                                    </BarChart>
                                </ResponsiveContainer>
                            )}
                        </div>
                    </Panel>

                    <div className="do-charts__side">
                        <Panel icon={<Layers size={16} />} title="Cohort Lifecycle">
                            <SplitBar segments={cohortSegments} totalLabel="active cohorts" empty="No active cohorts found." />
                        </Panel>
                        <Panel icon={<ShieldCheck size={16} />} title="Certification Status">
                            <SplitBar segments={certSegments} totalLabel="active learners" empty="No enrolments to certify yet." />
                        </Panel>
                    </div>
                </div>
            </Section>
        </div>
    );
};


// // src/components/views/DashboardOverview/DashboardOverview.tsx

// import React, { useMemo, useState, useEffect } from 'react';
// import { useNavigate } from 'react-router-dom';
// import {
//     LayoutDashboard, MapPin, Maximize, Minimize, BarChart2,
//     FileSignature, Scale, MonitorPlay, BookOpen, Layers, Users, Building2,
//     GraduationCap, AlertTriangle, ShieldCheck, ArrowUpRight, Activity, CheckCircle2
// } from 'lucide-react';
// import {
//     BarChart, Bar, XAxis, YAxis, CartesianGrid, Tooltip as RechartsTooltip, ResponsiveContainer, Legend
// } from 'recharts';
// import { collection, query, where, getCountFromServer } from 'firebase/firestore';

// // MAP IMPORTS
// import { MapContainer, TileLayer, CircleMarker, Tooltip as LeafletTooltip, ZoomControl } from 'react-leaflet';
// import 'leaflet/dist/leaflet.css';

// import { db } from '../../../lib/firebase';
// import { useStore } from '../../../store/useStore';
// import './DashboardOverview.css';
// import './DashboardOverview.theme.css';

// /* ============================================================
//    CONSTANTS
//    ============================================================ */

// // Coordinate dictionary for South African hubs
// const SA_LOCATIONS: Record<string, [number, number]> = {
//     'Gauteng': [-26.2041, 28.0473],
//     'Johannesburg': [-26.2041, 28.0473],
//     'Pretoria': [-25.7479, 28.2293],
//     'Soweto': [-26.2678, 27.8585],
//     'Western Cape': [-33.9249, 18.4241],
//     'Cape Town': [-33.9249, 18.4241],
//     'KwaZulu-Natal': [-29.8587, 31.0218],
//     'Durban': [-29.8587, 31.0218],
//     'Pietermaritzburg': [-29.6006, 30.3794],
//     'Limpopo': [-23.9045, 29.4688],
//     'Polokwane': [-23.9045, 29.4688],
//     'Mpumalanga': [-25.4753, 30.9853],
//     'Mbombela': [-25.4753, 30.9853],
//     'Nelspruit': [-25.4753, 30.9853],
//     'Free State': [-29.1141, 26.2208],
//     'Bloemfontein': [-29.1141, 26.2208],
//     'North West': [-25.8640, 25.6442],
//     'Mahikeng': [-25.8640, 25.6442],
//     'Northern Cape': [-28.7282, 24.7630],
//     'Kimberley': [-28.7282, 24.7630],
//     'Eastern Cape': [-33.9608, 25.6022],
//     'Gqeberha': [-33.9608, 25.6022],
//     'Port Elizabeth': [-33.9608, 25.6022],
//     'East London': [-33.9818, 25.6712]
// };

// /** Where each action card goes when clicked. Set a path to make a card clickable. */
// const ROUTES: Record<'marking' | 'appeals' | 'live', string | undefined> = {
//     marking: undefined,   // e.g. '/admin?tab=assessments'
//     appeals: undefined,   // e.g. '/admin?tab=assessments'
//     live: '/admin?tab=attendance',
// };

// type Tone = 'ok' | 'info' | 'warn' | 'crit' | 'neutral' | 'violet';

// const pctOf = (value: number, total: number) =>
//     total > 0 ? Math.min(100, Math.round((value / total) * 100)) : 0;

// const SEGMENTS = 24;

// /* ============================================================
//    SMALL UI PIECES  (class names map 1:1 to DashboardOverview.theme.css)
//    ============================================================ */

// const Skel: React.FC<{ w?: number | string; h?: number | string }> = ({ w = '100%', h = 12 }) => (
//     <span className="do-skel" style={{ width: w, height: h }} />
// );

// /** A square-segmented progress meter. Reads like a gauge, stays inside the square design language. */
// const SegmentedMeter: React.FC<{ pct: number; value: number; loading?: boolean }> = ({ pct, value, loading }) => {
//     const filled = loading ? 0 : value > 0 ? Math.max(1, Math.round((pct / 100) * SEGMENTS)) : 0;
//     return (
//         <div className="do-meter" role="img" aria-label={`${pct} percent`}>
//             {Array.from({ length: SEGMENTS }).map((_, i) => (
//                 <span key={i} className={`do-meter__seg ${i < filled ? 'is-on' : ''}`} style={{ ['--i' as any]: i }} />
//             ))}
//         </div>
//     );
// };

// /** The signature stat card: icon tile, status chip, big figure, segmented meter, footer. */
// const OverviewCard: React.FC<{
//     index?: number;
//     tone: Tone;
//     icon: React.ReactNode;
//     label: string;
//     status: string;
//     live?: boolean;
//     value: number;
//     of?: number;
//     ofLabel?: string;
//     display?: 'count' | 'percent';
//     hint: string;
//     loading?: boolean;
//     onClick?: () => void;
// }> = ({ index = 0, tone, icon, label, status, live, value, of, ofLabel = '', display = 'count', hint, loading, onClick }) => {
//     const Tag: any = onClick ? 'button' : 'div';
//     const pct = of !== undefined ? pctOf(value, of) : 0;
//     const big = display === 'percent' ? `${pct}%` : value.toLocaleString();
//     const small = of === undefined
//         ? null
//         : display === 'percent'
//             ? `${value.toLocaleString()} of ${of.toLocaleString()} ${ofLabel}`
//             : `of ${of.toLocaleString()} ${ofLabel}`;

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
//                 <span className="do-status">{live && <i className="do-dot" />}{status}</span>
//             </span>

//             <span className="do-card__figure">
//                 {loading ? <Skel w={86} h={40} /> : <span className="do-card__value">{big}</span>}
//                 {small && !loading && <span className="do-card__of">{small}</span>}
//             </span>

//             <SegmentedMeter pct={pct} value={value} loading={loading} />

//             <span className="do-card__foot">
//                 <span>{loading ? 'Checking…' : hint}</span>
//                 {onClick && <span className="do-card__go">Open <ArrowUpRight size={13} /></span>}
//             </span>
//         </Tag>
//     );
// };

// /** A compact cell for the connected capacity strip. */
// const StripCell: React.FC<{
//     icon: React.ReactNode;
//     label: string;
//     value: number;
//     of: number;
//     ofLabel: string;
//     hint: string;
//     tone: Tone;
// }> = ({ icon, label, value, of, ofLabel, hint, tone }) => {
//     const pct = pctOf(value, of);
//     return (
//         <div className={`do-cell do-t-${tone}`}>
//             <span className="do-cell__icon">{icon}</span>
//             <span className="do-cell__body">
//                 <span className="do-cell__label">{label}</span>
//                 <span className="do-cell__figure">
//                     <span className="do-cell__value">{value.toLocaleString()}</span>
//                     <span className="do-cell__of">/ {of.toLocaleString()} {ofLabel}</span>
//                 </span>
//                 <span className="do-bar"><span style={{ width: `${pct}%` }} /></span>
//                 <span className="do-cell__hint">{hint}</span>
//             </span>
//         </div>
//     );
// };

// const Section: React.FC<{ title: string; sub?: string; children: React.ReactNode }> = ({ title, sub, children }) => (
//     <section className="do-section">
//         <header className="do-section__head">
//             <h2>{title}</h2>
//             {sub && <p>{sub}</p>}
//         </header>
//         {children}
//     </section>
// );

// const Panel: React.FC<{
//     icon: React.ReactNode;
//     title: string;
//     chip?: React.ReactNode;
//     className?: string;
//     children: React.ReactNode;
// }> = ({ icon, title, chip, className = '', children }) => (
//     <div className={`do-panel ${className}`}>
//         <div className="do-panel__head">
//             <h3>{icon}{title}</h3>
//             {chip}
//         </div>
//         {children}
//     </div>
// );

// /** Square stacked bar + legend. Replaces the donut charts so everything stays on the same grid. */
// const SplitBar: React.FC<{
//     segments: { name: string; value: number; color: string }[];
//     totalLabel: string;
//     empty: string;
// }> = ({ segments, totalLabel, empty }) => {
//     const total = segments.reduce((a, s) => a + s.value, 0);
//     if (total === 0) return <div className="do-panel__body"><div className="do-empty">{empty}</div></div>;
//     return (
//         <div className="do-panel__body do-split">
//             <div className="do-split__total">
//                 <strong>{total.toLocaleString()}</strong>
//                 <span>{totalLabel}</span>
//             </div>
//             <div className="do-split__bar" role="img" aria-label={segments.map(s => `${s.name}: ${s.value}`).join(', ')}>
//                 {segments.map(s => (
//                     <span key={s.name} title={`${s.name}: ${s.value}`} style={{ flexGrow: s.value, background: s.color }} />
//                 ))}
//             </div>
//             <ul className="do-legend">
//                 {segments.map(s => (
//                     <li key={s.name}>
//                         <i style={{ background: s.color }} />
//                         <span className="do-legend__name">{s.name}</span>
//                         <strong>{s.value.toLocaleString()}</strong>
//                         <em>{pctOf(s.value, total)}%</em>
//                     </li>
//                 ))}
//             </ul>
//         </div>
//     );
// };

// /* ============================================================
//    MAIN COMPONENT
//    ============================================================ */

// export const DashboardOverview: React.FC = () => {
//     // Destructure fetch actions to guarantee data loads on direct navigation
//     const { learners, cohorts, programmes, settings, fetchLearners, fetchCohorts, fetchProgrammes } = useStore();
//     const navigate = useNavigate();

//     const [totalSubmissions, setTotalSubmissions] = useState(0);
//     const [pendingAppealsCount, setPendingAppealsCount] = useState(0);
//     const [pendingGradingCount, setPendingGradingCount] = useState(0);
//     const [liveClassesCount, setLiveClassesCount] = useState(0);
//     const [metricsLoading, setMetricsLoading] = useState(true);

//     const [isMapFullscreen, setIsMapFullscreen] = useState(false);

//     // ─── INITIALIZE GLOBAL STORE DATA ───
//     useEffect(() => {
//         if (learners.length === 0 && fetchLearners) fetchLearners();
//         if (cohorts.length === 0 && fetchCohorts) fetchCohorts();
//         if (programmes.length === 0 && fetchProgrammes) fetchProgrammes();
//         // eslint-disable-next-line react-hooks/exhaustive-deps
//     }, []);

//     // ─── LIVE ACTIONABLE METRICS ───
//     // Server-side counts: no documents are downloaded, and all four run in parallel.
//     useEffect(() => {
//         let cancelled = false;
//         const run = async () => {
//             try {
//                 const subs = collection(db, 'learner_submissions');
//                 const todayStr = new Date().toISOString().split('T')[0];
//                 const [all, appealed, submitted, live] = await Promise.all([
//                     getCountFromServer(subs),
//                     getCountFromServer(query(subs, where('status', '==', 'appealed'))),
//                     getCountFromServer(query(subs, where('status', '==', 'submitted'))),
//                     getCountFromServer(query(
//                         collection(db, 'kiosk_sessions'),
//                         where('date', '==', todayStr),
//                         where('status', '==', 'active')
//                     )),
//                 ]);
//                 if (cancelled) return;
//                 setTotalSubmissions(all.data().count);
//                 setPendingAppealsCount(appealed.data().count);
//                 setPendingGradingCount(submitted.data().count);
//                 setLiveClassesCount(live.data().count);
//             } catch (err) {
//                 console.error('Failed to fetch live admin metrics:', err);
//             } finally {
//                 if (!cancelled) setMetricsLoading(false);
//             }
//         };
//         run();
//         return () => { cancelled = true; };
//     }, []);

//     // Escape exits the full-screen map
//     useEffect(() => {
//         if (!isMapFullscreen) return;
//         const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') setIsMapFullscreen(false); };
//         window.addEventListener('keydown', onKey);
//         return () => window.removeEventListener('keydown', onKey);
//     }, [isMapFullscreen]);

//     // ─── CORE ACADEMIC KPIs ───
//     const activeLearners = useMemo(() => learners.filter(l => !l.isArchived), [learners]);
//     const totalEnrollments = activeLearners.length;
//     const securedCertificates = useMemo(() => activeLearners.filter(l => l.isBlockchainVerified).length, [activeLearners]);
//     const eisaReadyCount = useMemo(() => activeLearners.filter(l => l.eisaAdmission).length, [activeLearners]);

//     // ─── SYSTEM THROUGHPUT ───
//     const activeProgrammesCount = useMemo(() => programmes.filter(p => !p.isArchived).length, [programmes]);

//     // Memoised so downstream memos don't recompute on every render
//     const today = useMemo(() => {
//         const d = new Date();
//         d.setHours(0, 0, 0, 0);
//         return d;
//     }, []);

//     const { upcomingCohorts, ongoingCohorts, concludedCohorts, activeCampusesCount } = useMemo(() => {
//         let upcoming = 0, ongoing = 0, concluded = 0;
//         const campusIds = new Set<string>();
//         cohorts.filter(c => !c.isArchived).forEach(c => {
//             const startDate = new Date(c.startDate);
//             const endDate = new Date(c.endDate);
//             if (startDate > today) upcoming++;
//             else if (endDate < today) concluded++;
//             else ongoing++;
//             if (c.campusId) campusIds.add(c.campusId);
//         });
//         return { upcomingCohorts: upcoming, ongoingCohorts: ongoing, concludedCohorts: concluded, activeCampusesCount: campusIds.size };
//     }, [cohorts, today]);

//     // ─── AT-RISK & QA INTELLIGENCE ───
//     const atRiskLearnersCount = useMemo(() => {
//         let count = 0;
//         activeLearners.forEach(l => {
//             if (l.eisaAdmission) return;
//             let hasNYC = false;
//             const checkNYC = (mod: any) => {
//                 const s = mod.status?.toLowerCase();
//                 if (s === 'not yet competent' || s === 'nyc' || s === 'fail') hasNYC = true;
//             };
//             l.knowledgeModules?.forEach(checkNYC);
//             l.practicalModules?.forEach(checkNYC);
//             l.workExperienceModules?.forEach(checkNYC);

//             let isOverdue = false;
//             if (l.trainingEndDate) {
//                 const parts = l.trainingEndDate.split('-');
//                 if (parts.length === 3) {
//                     const isYearFirst = parts[0].length === 4;
//                     const endDate = isYearFirst
//                         ? new Date(Number(parts[0]), Number(parts[1]) - 1, Number(parts[2]))
//                         : new Date(Number(parts[2]), Number(parts[1]) - 1, Number(parts[0]));
//                     if (endDate < today) isOverdue = true;
//                 }
//             }
//             if (hasNYC || isOverdue) count++;
//         });
//         return count;
//     }, [activeLearners, today]);

//     // ─── GEOGRAPHIC DATA AGGREGATION ───
//     // Unique active humans, so multi-enrolments don't skew the map
//     const uniqueActiveLearners = useMemo(() => {
//         const map = new Map();
//         activeLearners.forEach(l => {
//             const id = l.learnerId || l.id;
//             if (!map.has(id)) map.set(id, l);
//         });
//         return Array.from(map.values());
//     }, [activeLearners]);

//     const locationStats = useMemo(() => {
//         const stats = new Map<string, { lat: number, lng: number, count: number, name: string }>();

//         uniqueActiveLearners.forEach(l => {
//             const prov = String(l.demographics?.province || (l as any).province || '').trim();
//             const city = String(l.demographics?.city || l.demographics?.municipality || (l as any).city || '').trim();

//             const matchName = SA_LOCATIONS[city] ? city : (SA_LOCATIONS[prov] ? prov : null);

//             if (matchName) {
//                 if (!stats.has(matchName)) {
//                     stats.set(matchName, { lat: SA_LOCATIONS[matchName][0], lng: SA_LOCATIONS[matchName][1], count: 0, name: matchName });
//                 }
//                 stats.get(matchName)!.count++;
//             } else {
//                 const other = 'Unknown/Other';
//                 if (!stats.has(other)) stats.set(other, { lat: -28.4793, lng: 24.6727, count: 0, name: other });
//                 stats.get(other)!.count++;
//             }
//         });

//         return Array.from(stats.values()).sort((a, b) => b.count - a.count);
//     }, [uniqueActiveLearners]);

//     // ─── CHART DATA ───
//     const assessmentData = useMemo(() => {
//         const stats = {
//             Knowledge: { Competent: 0, NYC: 0, InProgress: 0 },
//             Practical: { Competent: 0, NYC: 0, InProgress: 0 },
//             Workplace: { Competent: 0, NYC: 0, InProgress: 0 }
//         };
//         const categorize = (status: string, category: 'Knowledge' | 'Practical' | 'Workplace') => {
//             const s = status?.toLowerCase() || '';
//             if (s === 'competent' || s === 'c' || s === 'pass') stats[category].Competent += 1;
//             else if (s === 'not yet competent' || s === 'nyc' || s === 'fail') stats[category].NYC += 1;
//             else stats[category].InProgress += 1;
//         };
//         activeLearners.forEach(l => {
//             l.knowledgeModules?.forEach(m => categorize(m.status, 'Knowledge'));
//             l.practicalModules?.forEach(m => categorize(m.status, 'Practical'));
//             l.workExperienceModules?.forEach(m => categorize(m.status, 'Workplace'));
//         });
//         return [
//             { name: 'Knowledge', ...stats.Knowledge },
//             { name: 'Practical', ...stats.Practical },
//             { name: 'Workplace', ...stats.Workplace }
//         ];
//     }, [activeLearners]);

//     const assessmentTotal = useMemo(
//         () => assessmentData.reduce((a, r) => a + r.Competent + r.NYC + r.InProgress, 0),
//         [assessmentData]
//     );

//     const cohortSegments = [
//         { name: 'Ongoing', value: ongoingCohorts, color: 'var(--mlab-blue)' },
//         { name: 'Concluded', value: concludedCohorts, color: 'var(--mlab-green)' },
//         { name: 'Upcoming', value: upcomingCohorts, color: '#8b5cf6' }
//     ];

//     const certSegments = [
//         { name: 'Secured on blockchain', value: securedCertificates, color: 'var(--mlab-green)' },
//         { name: 'Pending mint', value: Math.max(0, totalEnrollments - securedCertificates), color: '#f59e0b' }
//     ];

//     const tooltipStyle = {
//         borderRadius: 0,
//         border: '1px solid var(--mlab-border)',
//         boxShadow: '0 12px 28px -12px rgba(5,46,58,0.3)',
//         fontFamily: 'var(--font-body)',
//         fontSize: '0.82rem',
//     };
//     const axisTick = { fontSize: 12, fill: 'var(--mlab-grey)', fontFamily: 'var(--font-body)' };

//     // ─── DERIVED UI STATE ───
//     const attentionCount = pendingGradingCount + pendingAppealsCount;
//     const dateLabel = today.toLocaleDateString('en-ZA', { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' });

//     const markingPct = pctOf(pendingGradingCount, totalSubmissions);
//     const appealsPct = pctOf(pendingAppealsCount, totalSubmissions);
//     const eisaPct = pctOf(eisaReadyCount, totalEnrollments);
//     const riskPct = pctOf(atRiskLearnersCount, totalEnrollments);
//     const web3Pct = pctOf(securedCertificates, totalEnrollments);
//     const totalCampuses = settings?.campuses?.length || activeCampusesCount;

//     const go = (path?: string) => (path ? () => navigate(path) : undefined);

//     return (
//         <div className="do-page">

//             {/* ── LAYER 1 · HERO ── */}
//             <header className="do-hero">
//                 <div className="do-hero__left">
//                     <div className="do-hero__icon"><LayoutDashboard size={28} /></div>
//                     <div>
//                         <span className="do-hero__eyebrow">Operations · Admin</span>
//                         <h1 className="do-hero__title">System Overview</h1>
//                         <p className="do-hero__sub">High-level insights into academic performance, enrolments and real-time operations.</p>
//                     </div>
//                 </div>

//                 <div className="do-hero__right">
//                     <span className="do-hero__date">{dateLabel}</span>
//                     <span className={`do-pill ${metricsLoading ? '' : attentionCount > 0 ? 'is-warn' : 'is-ok'}`}>
//                         {metricsLoading
//                             ? <><Activity size={13} /> Checking queues…</>
//                             : attentionCount > 0
//                                 ? <><AlertTriangle size={13} /> {attentionCount.toLocaleString()} item{attentionCount !== 1 ? 's' : ''} need attention</>
//                                 : <><CheckCircle2 size={13} /> All queues clear</>}
//                     </span>
//                 </div>
//             </header>

//             {/* ── LAYER 2 · ACTION CARDS (float over the hero edge) ── */}
//             <section className="do-actions" aria-label="Action and operations">
//                 <OverviewCard
//                     index={0}
//                     tone={pendingGradingCount > 0 ? 'warn' : 'ok'}
//                     icon={<FileSignature size={18} />}
//                     label="Pending Marking"
//                     status={pendingGradingCount > 0 ? 'Needs marking' : 'All clear'}
//                     value={pendingGradingCount}
//                     of={totalSubmissions}
//                     ofLabel="submissions"
//                     hint={totalSubmissions > 0 ? `${markingPct}% of all submissions await a grade` : 'No submissions yet'}
//                     loading={metricsLoading}
//                     onClick={go(ROUTES.marking)}
//                 />
//                 <OverviewCard
//                     index={1}
//                     tone={pendingAppealsCount > 0 ? 'crit' : 'ok'}
//                     icon={<Scale size={18} />}
//                     label="Active Appeals"
//                     status={pendingAppealsCount > 0 ? 'Needs review' : 'None open'}
//                     value={pendingAppealsCount}
//                     of={totalSubmissions}
//                     ofLabel="submissions"
//                     hint={pendingAppealsCount > 0 ? `${appealsPct}% of submissions are under appeal` : 'No open appeals'}
//                     loading={metricsLoading}
//                     onClick={go(ROUTES.appeals)}
//                 />
//                 <OverviewCard
//                     index={2}
//                     tone={liveClassesCount > 0 ? 'info' : 'neutral'}
//                     icon={<MonitorPlay size={18} />}
//                     label="Live Classes"
//                     status={liveClassesCount > 0 ? 'Live now' : 'Quiet'}
//                     live={liveClassesCount > 0}
//                     value={liveClassesCount}
//                     of={ongoingCohorts}
//                     ofLabel="running cohorts"
//                     hint="Kiosk sessions active today"
//                     loading={metricsLoading}
//                     onClick={go(ROUTES.live)}
//                 />
//             </section>

//             {/* ── CAPACITY & THROUGHPUT ── */}
//             <Section title="Capacity & Throughput" sub="What is running, against everything on record.">
//                 <div className="do-strip">
//                     <StripCell
//                         tone="info" icon={<BookOpen size={18} />} label="Active Qualifications"
//                         value={activeProgrammesCount} of={programmes.length} ofLabel="total"
//                         hint={`${pctOf(activeProgrammesCount, programmes.length)}% of qualifications are live`}
//                     />
//                     <StripCell
//                         tone="violet" icon={<Layers size={18} />} label="Active Cohorts"
//                         value={ongoingCohorts} of={cohorts.length} ofLabel="total"
//                         hint={`${upcomingCohorts} upcoming · ${concludedCohorts} concluded`}
//                     />
//                     <StripCell
//                         tone="ok" icon={<Users size={18} />} label="Active Learners"
//                         value={totalEnrollments} of={learners.length} ofLabel="on record"
//                         hint={`${uniqueActiveLearners.length.toLocaleString()} unique people`}
//                     />
//                     <StripCell
//                         tone="warn" icon={<Building2 size={18} />} label="Active Campuses"
//                         value={activeCampusesCount} of={totalCampuses} ofLabel="campuses"
//                         hint="With live or scheduled cohorts"
//                     />
//                 </div>
//             </Section>

//             {/* ── QUALITY ASSURANCE & CERTIFICATION ── */}
//             <Section title="Quality Assurance & Certification" sub="Readiness, risk and certificate integrity across active learners.">
//                 <div className="do-qa">
//                     <OverviewCard
//                         index={0}
//                         tone={eisaPct >= 50 ? 'ok' : 'info'}
//                         icon={<GraduationCap size={18} />}
//                         label="EISA Readiness"
//                         status={eisaPct >= 50 ? 'On track' : eisaReadyCount > 0 ? 'Building' : 'Not started'}
//                         value={eisaReadyCount}
//                         of={totalEnrollments}
//                         ofLabel="learners"
//                         display="percent"
//                         hint="Learners admitted to the EISA"
//                     />
//                     <OverviewCard
//                         index={1}
//                         tone={riskPct >= 20 ? 'crit' : atRiskLearnersCount > 0 ? 'warn' : 'ok'}
//                         icon={<AlertTriangle size={18} />}
//                         label="At-Risk Analytics"
//                         status={riskPct >= 20 ? 'Intervene' : atRiskLearnersCount > 0 ? 'Watch' : 'All clear'}
//                         value={atRiskLearnersCount}
//                         of={totalEnrollments}
//                         ofLabel="learners"
//                         display="percent"
//                         hint="NYC results or an overdue training end date"
//                     />
//                     <OverviewCard
//                         index={2}
//                         tone="violet"
//                         icon={<ShieldCheck size={18} />}
//                         label="Web3 Certificates"
//                         status={totalEnrollments > 0 && web3Pct === 100 ? 'Complete' : 'Minting'}
//                         value={securedCertificates}
//                         of={totalEnrollments}
//                         ofLabel="learners"
//                         display="percent"
//                         hint="Certificates secured on the blockchain"
//                     />
//                 </div>
//             </Section>

//             {/* ── GEOGRAPHIC DISTRIBUTION ── */}
//             <Section title="Geographic Distribution" sub="Where active applicants and learners are concentrated.">
//                 <div className="do-geo">
//                     <Panel
//                         className={isMapFullscreen ? 'do-panel--full' : ''}
//                         icon={<MapPin size={16} />}
//                         title={isMapFullscreen ? 'Global Applicant Geo-Concentration · Full Screen' : 'Global Applicant Geo-Concentration'}
//                         chip={isMapFullscreen ? (
//                             <button type="button" className="do-btn-exit" onClick={() => setIsMapFullscreen(false)}>
//                                 <Minimize size={15} /> Exit Full Screen
//                             </button>
//                         ) : (
//                             <span className="do-chip">{uniqueActiveLearners.length.toLocaleString()} profiles</span>
//                         )}
//                     >
//                         <div className="do-map">
//                             {!isMapFullscreen && (
//                                 <button type="button" className="do-map__expand" onClick={() => setIsMapFullscreen(true)} title="View full screen" aria-label="View map full screen">
//                                     <Maximize size={16} />
//                                 </button>
//                             )}

//                             <MapContainer
//                                 key={isMapFullscreen ? 'fullscreen-dashboard-map' : 'inline-dashboard-map'}
//                                 center={[-28.4793, 24.6727]}
//                                 zoom={isMapFullscreen ? 6 : 5}
//                                 style={{ height: '100%', width: '100%', zIndex: 1 }}
//                                 zoomControl={false}
//                             >
//                                 <TileLayer
//                                     url="https://{s}.basemaps.cartocdn.com/light_all/{z}/{x}/{y}{r}.png"
//                                     attribution='&copy; <a href="https://carto.com/">CartoDB</a>'
//                                 />
//                                 {isMapFullscreen && <ZoomControl position="bottomleft" />}

//                                 {locationStats.map((loc, i) => (
//                                     <CircleMarker
//                                         key={i}
//                                         center={[loc.lat, loc.lng]}
//                                         radius={Math.max(8, Math.min(30, loc.count * 1.5))}
//                                         fillColor="var(--mlab-green)"
//                                         color="var(--mlab-green-dark)"
//                                         weight={1}
//                                         opacity={0.8}
//                                         fillOpacity={0.6}
//                                     >
//                                         <LeafletTooltip>
//                                             <div style={{ fontFamily: 'var(--font-body)', fontSize: '0.8rem' }}>
//                                                 <strong>{loc.name}</strong><br />
//                                                 {loc.count} Profile{loc.count !== 1 ? 's' : ''}
//                                             </div>
//                                         </LeafletTooltip>
//                                     </CircleMarker>
//                                 ))}
//                             </MapContainer>
//                         </div>
//                     </Panel>

//                     <Panel icon={<BarChart2 size={16} />} title="Top Active Hubs" chip={<span className="do-chip">{locationStats.length} hubs</span>}>
//                         <div className="do-hubs">
//                             {locationStats.length > 0 ? locationStats.map((loc, idx) => {
//                                 const pct = pctOf(loc.count, uniqueActiveLearners.length);
//                                 return (
//                                     <div key={loc.name} className={`do-hub ${idx === 0 ? 'is-top' : ''}`}>
//                                         <span className="do-hub__rank">{String(idx + 1).padStart(2, '0')}</span>
//                                         <span className="do-hub__main">
//                                             <span className="do-hub__name">{loc.name}</span>
//                                             <span className="do-bar"><span style={{ width: `${pct}%` }} /></span>
//                                         </span>
//                                         <span className="do-hub__num">
//                                             <strong>{loc.count}</strong>
//                                             <em>{pct}%</em>
//                                         </span>
//                                     </div>
//                                 );
//                             }) : (
//                                 <div className="do-empty">No geographic data mapped yet.</div>
//                             )}
//                         </div>
//                     </Panel>
//                 </div>
//             </Section>

//             {/* ── PERFORMANCE ANALYTICS ── */}
//             <Section title="Performance Analytics" sub="Assessment outcomes, cohort pipeline and certification progress.">
//                 <div className="do-charts">
//                     <Panel
//                         icon={<Activity size={16} />}
//                         title="Formative Assessment Health"
//                         chip={<span className="do-chip">{assessmentTotal.toLocaleString()} module records</span>}
//                     >
//                         <div className="do-panel__body do-chart">
//                             {assessmentTotal === 0 ? (
//                                 <div className="do-empty">No assessment records yet.</div>
//                             ) : (
//                                 <ResponsiveContainer width="100%" height="100%">
//                                     <BarChart data={assessmentData} margin={{ top: 5, right: 16, left: -20, bottom: 5 }}>
//                                         <CartesianGrid strokeDasharray="3 3" vertical={false} stroke="var(--mlab-border)" />
//                                         <XAxis dataKey="name" tick={axisTick} axisLine={false} tickLine={false} />
//                                         <YAxis tick={axisTick} axisLine={false} tickLine={false} />
//                                         <RechartsTooltip cursor={{ fill: 'var(--mlab-bg)' }} contentStyle={tooltipStyle} />
//                                         <Legend verticalAlign="top" height={36} iconType="square" wrapperStyle={{ fontSize: '12px', fontFamily: 'var(--font-body)' }} />
//                                         <Bar dataKey="Competent" stackId="a" fill="var(--mlab-green)" maxBarSize={72} />
//                                         <Bar dataKey="InProgress" stackId="a" fill="var(--mlab-blue)" name="In Progress" maxBarSize={72} />
//                                         <Bar dataKey="NYC" stackId="a" fill="var(--mlab-red)" name="Not Yet Competent" maxBarSize={72} />
//                                     </BarChart>
//                                 </ResponsiveContainer>
//                             )}
//                         </div>
//                     </Panel>

//                     <div className="do-charts__side">
//                         <Panel icon={<Layers size={16} />} title="Cohort Lifecycle">
//                             <SplitBar segments={cohortSegments} totalLabel="active cohorts" empty="No active cohorts found." />
//                         </Panel>
//                         <Panel icon={<ShieldCheck size={16} />} title="Certification Status">
//                             <SplitBar segments={certSegments} totalLabel="active learners" empty="No enrolments to certify yet." />
//                         </Panel>
//                     </div>
//                 </div>
//             </Section>
//         </div>
//     );
// };



// // // src/components/views/DashboardOverview/DashboardOverview.tsx

// // import React, { useMemo, useState, useEffect, useCallback } from 'react';
// // import { createPortal } from 'react-dom';
// // import { useNavigate } from 'react-router-dom';
// // import {
// //     LayoutDashboard, MapPin, BarChart2, Users,
// //     FileSignature, Scale, Radio, BookOpen, Layers, Building2,
// //     GraduationCap, AlertTriangle, ShieldCheck, ArrowUpRight, Activity, Sparkles,
// //     DownloadCloud, X
// // } from 'lucide-react';
// // import {
// //     BarChart, Bar, XAxis, YAxis, CartesianGrid,
// //     Tooltip as RechartsTooltip, ResponsiveContainer, Legend
// // } from 'recharts';
// // import { collection, query, where, getDocs } from 'firebase/firestore';

// // import { db } from '../../../lib/firebase';
// // import { useStore } from '../../../store/useStore';
// // import { CohortGeoMap, extractGeoLevels } from '../../common/CohortMap/CohortGeoMap';
// // import { AdvancedMapFilters, type AdvancedMapFilterState } from '../../common/CohortMap/AdvancedMapFilters';
// // import { ExportAnalyticsModal } from '../../common/ExportModal/ExportAnalyticsModal';
// // import './DashboardOverview.css';

// // type Tone = 'blue' | 'green' | 'amber' | 'red' | 'violet';

// // interface SplitSegment {
// //     label: string;
// //     value: number;
// //     color: string;
// //     toneClass: string;
// // }

// // const getAgeFromId = (idNumber?: string): number | null => {
// //     if (!idNumber || idNumber.length < 6) return null;
// //     const yearStr = idNumber.substring(0, 2);
// //     const monthStr = idNumber.substring(2, 4);
// //     const dayStr = idNumber.substring(4, 6);
// //     const currentYear = new Date().getFullYear();
// //     let year = parseInt(yearStr, 10);
// //     year += (year > currentYear % 100) ? 1900 : 2000;
// //     const birthDate = new Date(year, parseInt(monthStr, 10) - 1, parseInt(dayStr, 10));
// //     if (isNaN(birthDate.getTime())) return null;
// //     const ageDiffMs = Date.now() - birthDate.getTime();
// //     const ageDate = new Date(ageDiffMs);
// //     return Math.abs(ageDate.getUTCFullYear() - 1970);
// // };

// // /* ── SEGMENTED METER (10 crisp blocks matching ContentAuthoring's sharp geometry) ── */
// // const SegmentedMeter: React.FC<{ pct: number; tone?: Tone }> = ({ pct, tone = 'blue' }) => {
// //     const clamped = Math.max(0, Math.min(100, pct));
// //     const filled = Math.round(clamped / 10);
// //     return (
// //         <div className={`do-meter do-meter--${tone}`} aria-label={`${clamped}%`}>
// //             {Array.from({ length: 10 }).map((_, idx) => (
// //                 <span key={idx} className={`do-meter__seg ${idx < filled ? 'is-on' : ''}`} />
// //             ))}
// //         </div>
// //     );
// // };

// // /* ── HERO OVERLAPPING ACTION / KPI STAT CARD ── */
// // const ActionStatCard: React.FC<{
// //     icon: React.ReactNode;
// //     eyebrow: string;
// //     label: string;
// //     value: number | string;
// //     total?: number;
// //     hint: string;
// //     tone?: Tone;
// //     badge?: string;
// //     loading?: boolean;
// //     onClick?: () => void;
// // }> = ({ icon, eyebrow, label, value, total, hint, tone = 'blue', badge, loading, onClick }) => {
// //     const Tag: any = onClick ? 'button' : 'div';
// //     const numericVal = typeof value === 'number' ? value : 0;
// //     const pct = total && total > 0 ? Math.round((numericVal / total) * 100) : 0;

// //     return (
// //         <Tag
// //             type={onClick ? 'button' : undefined}
// //             onClick={onClick}
// //             className={`do-stat do-stat--${tone} ${onClick ? 'is-link' : ''}`}
// //         >
// //             <div className="do-stat__top">
// //                 <span className="do-stat__icon">{icon}</span>
// //                 <span className="do-stat__eyebrow">{eyebrow}</span>
// //                 {badge && <span className={`do-chip do-chip--${tone}`}>{badge}</span>}
// //                 {onClick && <ArrowUpRight size={14} className="do-stat__arrow" />}
// //             </div>

// //             <div className="do-stat__main">
// //                 <span className="do-stat__label">{label}</span>
// //                 {loading ? (
// //                     <div className="do-skel" style={{ width: 64, height: 28, margin: '4px 0' }} />
// //                 ) : (
// //                     <div className="do-stat__valrow">
// //                         <span className="do-stat__value">{value}</span>
// //                         {typeof total === 'number' && total > 0 && (
// //                             <span className="do-stat__denom">/ {total}</span>
// //                         )}
// //                     </div>
// //                 )}
// //             </div>

// //             {typeof total === 'number' && total > 0 && (
// //                 <SegmentedMeter pct={pct} tone={tone} />
// //             )}

// //             <div className="do-stat__foot">
// //                 <span className="do-stat__hint">{hint}</span>
// //                 {typeof total === 'number' && total > 0 && (
// //                     <span className="do-stat__pct">{pct}%</span>
// //                 )}
// //             </div>
// //         </Tag>
// //     );
// // };

// // /* ── SQUARE SPLIT BAR (Replaces Pie Charts with Architectural Stacked Bar + Breakdown) ── */
// // const SquareSplitBar: React.FC<{
// //     segments: SplitSegment[];
// //     emptyText: string;
// //     unitLabel?: string;
// // }> = ({ segments, emptyText, unitLabel = 'records' }) => {
// //     const total = segments.reduce((acc, s) => acc + s.value, 0);

// //     if (total === 0) {
// //         return (
// //             <div className="do-empty-chart">
// //                 <span>{emptyText}</span>
// //             </div>
// //         );
// //     }

// //     return (
// //         <div className="do-split">
// //             <div className="do-split__summary">
// //                 <div>
// //                     <span className="do-split__total">{total}</span>
// //                     <span className="do-split__unit">Total {unitLabel}</span>
// //                 </div>
// //                 <div className="do-split__lead">
// //                     {segments[0] && (
// //                         <span className={`do-chip do-chip--${segments[0].toneClass}`}>
// //                             {Math.round((segments[0].value / total) * 100)}% {segments[0].label}
// //                         </span>
// //                     )}
// //                 </div>
// //             </div>

// //             <div className="do-split__track" role="img" aria-label="Distribution breakdown">
// //                 {segments.map((seg, i) => {
// //                     const pct = (seg.value / total) * 100;
// //                     if (pct <= 0) return null;
// //                     return (
// //                         <div
// //                             key={i}
// //                             className="do-split__bar"
// //                             style={{ width: `${pct}%`, backgroundColor: seg.color }}
// //                             title={`${seg.label}: ${seg.value} (${Math.round(pct)}%)`}
// //                         />
// //                     );
// //                 })}
// //             </div>

// //             <div className="do-split__legend">
// //                 {segments.map((seg, i) => {
// //                     const pct = Math.round((seg.value / total) * 100);
// //                     return (
// //                         <div key={i} className="do-split__row">
// //                             <div className="do-split__row-left">
// //                                 <span className="do-split__swatch" style={{ backgroundColor: seg.color }} />
// //                                 <span className="do-split__name">{seg.label}</span>
// //                             </div>
// //                             <div className="do-split__row-right">
// //                                 <strong className="do-split__count">{seg.value}</strong>
// //                                 <span className="do-split__pct">{pct}%</span>
// //                             </div>
// //                         </div>
// //                     );
// //                 })}
// //             </div>
// //         </div>
// //     );
// // };

// // export const DashboardOverview: React.FC = () => {
// //     const { learners, cohorts, programmes, settings, fetchLearners, fetchCohorts, fetchProgrammes } = useStore();
// //     const navigate = useNavigate();

// //     const [totalSubmissions, setTotalSubmissions] = useState(0);
// //     const [pendingAppealsCount, setPendingAppealsCount] = useState(0);
// //     const [pendingGradingCount, setPendingGradingCount] = useState(0);
// //     const [liveClassesCount, setLiveClassesCount] = useState(0);
// //     const [loadingLive, setLoadingLive] = useState(true);

// //     // ─── SURVEY & MAP FILTER STATES (Reusing CohortGeoMap & AdvancedMapFilters) ───
// //     const [surveyTemplates, setSurveyTemplates] = useState<any[]>([]);
// //     const [allSurveyResponses, setAllSurveyResponses] = useState<any[]>([]);
// //     const [isMapFullscreen, setIsMapFullscreen] = useState(false);
// //     const [selectedMapLocation, setSelectedMapLocation] = useState<string | null>(null);
// //     const [mapProgrammeId, setMapProgrammeId] = useState<string>('all');
// //     const [mapCohortId, setMapCohortId] = useState<string>('all');
// //     const [showExportAnalyticsModal, setShowExportAnalyticsModal] = useState(false);

// //     const [mapFilters, setMapFilters] = useState<AdvancedMapFilterState>({
// //         statuses: [],
// //         genders: [],
// //         equityGroups: [],
// //         performance: [],
// //         minAge: 16,
// //         maxAge: 65,
// //         geoLevels: ['province', 'district', 'municipality', 'city']
// //     });

// //     /* ─── INITIALIZE GLOBAL STORE DATA ─── */
// //     useEffect(() => {
// //         if (learners.length === 0 && fetchLearners) fetchLearners();
// //         if (cohorts.length === 0 && fetchCohorts) fetchCohorts();
// //         if (programmes.length === 0 && fetchProgrammes) fetchProgrammes();
// //     }, [learners.length, cohorts.length, programmes.length, fetchLearners, fetchCohorts, fetchProgrammes]);

// //     /* ─── FETCH LIVE ACTIONABLE METRICS & SURVEYS ─── */
// //     useEffect(() => {
// //         let isMounted = true;
// //         const fetchLiveMetrics = async () => {
// //             setLoadingLive(true);
// //             try {
// //                 const todayStr = new Date().toISOString().split('T')[0];
// //                 const [subSnap, appealsSnap, gradingSnap, liveSnap, surveysSnap, responsesSnap] = await Promise.all([
// //                     getDocs(collection(db, 'learner_submissions')),
// //                     getDocs(query(collection(db, 'learner_submissions'), where('status', '==', 'appealed'))),
// //                     getDocs(query(collection(db, 'learner_submissions'), where('status', '==', 'submitted'))),
// //                     getDocs(query(
// //                         collection(db, 'kiosk_sessions'),
// //                         where('date', '==', todayStr),
// //                         where('status', '==', 'active')
// //                     )),
// //                     getDocs(collection(db, 'surveys')),
// //                     getDocs(collection(db, 'survey_responses'))
// //                 ]);

// //                 if (!isMounted) return;
// //                 setTotalSubmissions(subSnap.size);
// //                 setPendingAppealsCount(appealsSnap.size);
// //                 setPendingGradingCount(gradingSnap.size);
// //                 setLiveClassesCount(liveSnap.size);
// //                 setSurveyTemplates(surveysSnap.docs.map(d => ({ id: d.id, ...d.data() })).filter((s: any) => s.isActive !== false));
// //                 setAllSurveyResponses(responsesSnap.docs.map(d => ({ id: d.id, ...d.data() })));
// //             } catch (err) {
// //                 console.error('Failed to fetch live admin metrics:', err);
// //             } finally {
// //                 if (isMounted) setLoadingLive(false);
// //             }
// //         };
// //         fetchLiveMetrics();
// //         return () => { isMounted = false; };
// //     }, []);

// //     /* ─── ESCAPE KEY TO EXIT FULLSCREEN MAP ─── */
// //     useEffect(() => {
// //         if (!isMapFullscreen) return;
// //         const onKey = (e: KeyboardEvent) => {
// //             if (e.key === 'Escape') setIsMapFullscreen(false);
// //         };
// //         window.addEventListener('keydown', onKey);
// //         return () => window.removeEventListener('keydown', onKey);
// //     }, [isMapFullscreen]);

// //     /* ─── CORE ACADEMIC KPIs ─── */
// //     const activeLearners = useMemo(() => learners.filter(l => !l.isArchived), [learners]);
// //     const totalEnrollments = activeLearners.length;
// //     const securedCertificates = useMemo(() => activeLearners.filter(l => l.isBlockchainVerified).length, [activeLearners]);
// //     const eisaReadyCount = useMemo(() => activeLearners.filter(l => l.eisaAdmission).length, [activeLearners]);

// //     /* ─── SYSTEM THROUGHPUT ─── */
// //     const activeProgrammes = useMemo(() => programmes.filter(p => !p.isArchived), [programmes]);
// //     const activeProgrammesCount = activeProgrammes.length;
// //     const activeCohortsList = useMemo(() => cohorts.filter(c => !c.isArchived), [cohorts]);

// //     const { upcomingCohorts, ongoingCohorts, concludedCohorts, activeCampusesCount } = useMemo(() => {
// //         const today = new Date();
// //         today.setHours(0, 0, 0, 0);

// //         let upcoming = 0;
// //         let ongoing = 0;
// //         let concluded = 0;
// //         const campusIds = new Set<string>();

// //         activeCohortsList.forEach(c => {
// //             if (c.campusId) campusIds.add(c.campusId);
// //             const startDate = new Date(c.startDate);
// //             const endDate = new Date(c.endDate);
// //             if (startDate > today) upcoming++;
// //             else if (endDate < today) concluded++;
// //             else ongoing++;
// //         });

// //         return {
// //             upcomingCohorts: upcoming,
// //             ongoingCohorts: ongoing,
// //             concludedCohorts: concluded,
// //             activeCampusesCount: campusIds.size
// //         };
// //     }, [activeCohortsList]);

// //     /* ─── AT-RISK & QA INTELLIGENCE ─── */
// //     const atRiskLearnersCount = useMemo(() => {
// //         const today = new Date();
// //         today.setHours(0, 0, 0, 0);

// //         let count = 0;
// //         activeLearners.forEach(l => {
// //             if (l.eisaAdmission) return;
// //             let hasNYC = false;
// //             const checkNYC = (mod: any) => {
// //                 const s = mod.status?.toLowerCase();
// //                 if (s === 'not yet competent' || s === 'nyc' || s === 'fail') hasNYC = true;
// //             };
// //             l.knowledgeModules?.forEach(checkNYC);
// //             l.practicalModules?.forEach(checkNYC);
// //             l.workExperienceModules?.forEach(checkNYC);

// //             let isOverdue = false;
// //             if (l.trainingEndDate) {
// //                 const parts = l.trainingEndDate.split('-');
// //                 if (parts.length === 3) {
// //                     const isYearFirst = parts[0].length === 4;
// //                     const endDate = isYearFirst
// //                         ? new Date(Number(parts[0]), Number(parts[1]) - 1, Number(parts[2]))
// //                         : new Date(Number(parts[2]), Number(parts[1]) - 1, Number(parts[0]));
// //                     if (endDate < today) isOverdue = true;
// //                 }
// //             }
// //             if (hasNYC || isOverdue) count++;
// //         });
// //         return count;
// //     }, [activeLearners]);

// //     /* ─── NATIONAL LEARNER GEO-FILTERING (Reusing CohortGeoMap & AdvancedMapFilters logic) ─── */
// //     const uniqueActiveLearners = useMemo(() => {
// //         const map = new Map<string, any>();
// //         activeLearners.forEach(l => {
// //             const id = l.idNumber || l.learnerId || l.id;
// //             if (!map.has(id)) map.set(id, l);
// //         });
// //         return Array.from(map.values());
// //     }, [activeLearners]);

// //     // 1. Scope by Programme / Cohort dropdowns
// //     const programmeScopedLearners = useMemo(() => {
// //         return uniqueActiveLearners.filter(l => {
// //             const learnerCohort = activeCohortsList.find(c => c.id === l.cohortId);
// //             const resolvedProgId = (l as any).programmeId || (l as any).qualificationId || learnerCohort?.programmeId;

// //             if (mapProgrammeId !== 'all' && resolvedProgId !== mapProgrammeId) return false;
// //             if (mapCohortId !== 'all' && l.cohortId !== mapCohortId) return false;
// //             return true;
// //         });
// //     }, [uniqueActiveLearners, activeCohortsList, mapProgrammeId, mapCohortId]);

// //     // 2. Apply AdvancedMapFilters (Gender, Equity, Age, Status, Survey Responses)
// //     const advancedFilteredLearners = useMemo(() => {
// //         return programmeScopedLearners.filter(l => {
// //             const demos = l.demographics || (l as any);

// //             if (mapFilters.statuses.length > 0) {
// //                 const s = String(l.status || 'active').toLowerCase();
// //                 const isDropped = s.includes('drop') || s.includes('withdrawn') || s.includes('inactive');
// //                 const normalized = isDropped ? 'dropped' : 'active';
// //                 if (!mapFilters.statuses.includes(normalized)) return false;
// //             }

// //             if (mapFilters.genders.length > 0) {
// //                 const rawGender = String(demos.genderCode || demos.gender || (l as any).gender || '').toUpperCase().trim();
// //                 const gender = rawGender.startsWith('F') ? 'F' : rawGender.startsWith('M') ? 'M' : 'U';
// //                 if (!mapFilters.genders.includes(gender)) return false;
// //             }

// //             if (mapFilters.equityGroups.length > 0) {
// //                 const equity = String(demos.equityCode || '');
// //                 if (!mapFilters.equityGroups.includes(equity)) return false;
// //             }

// //             const age = getAgeFromId(l.idNumber);
// //             if (age !== null) {
// //                 if (age < mapFilters.minAge || age > mapFilters.maxAge) return false;
// //             }

// //             if (mapFilters.surveyId) {
// //                 const learnerEmail = String(l.email || demos.learnerEmailAddress || '').toLowerCase().trim();
// //                 const learnerId = l.learnerId || l.id;

// //                 const learnerResponses = allSurveyResponses.filter(r => {
// //                     if (r.surveyId !== mapFilters.surveyId) return false;
// //                     const rEmail = String(r.learnerEmail || '').toLowerCase().trim();
// //                     const idMatch = Boolean(r.learnerId && r.learnerId === learnerId);
// //                     const emailMatch = Boolean(rEmail && learnerEmail && rEmail === learnerEmail);
// //                     return idMatch || emailMatch;
// //                 });

// //                 const hasCompleted = learnerResponses.length > 0;
// //                 if (mapFilters.surveyStatus === 'completed' && !hasCompleted) return false;
// //                 if (mapFilters.surveyStatus === 'pending' && hasCompleted) return false;

// //                 if (hasCompleted && mapFilters.surveyQuestionId && mapFilters.surveyAnswerValues && mapFilters.surveyAnswerValues.length > 0) {
// //                     const filterValuesLower = mapFilters.surveyAnswerValues.map(v => String(v).trim().toLowerCase());
// //                     const hasMatchingAnswer = learnerResponses.some(response => {
// //                         const rawAnswer = response.answers?.[mapFilters.surveyQuestionId as string];
// //                         if (rawAnswer === undefined || rawAnswer === null || rawAnswer === '') return false;
// //                         if (Array.isArray(rawAnswer)) {
// //                             return rawAnswer.some(val => filterValuesLower.includes(String(val).trim().toLowerCase()));
// //                         }
// //                         return filterValuesLower.includes(String(rawAnswer).trim().toLowerCase());
// //                     });
// //                     if (!hasMatchingAnswer) return false;
// //                 }
// //             }

// //             return true;
// //         });
// //     }, [programmeScopedLearners, mapFilters, allSurveyResponses]);

// //     // 3. Apply Selected Map Region / Hub
// //     const fullyFilteredMapLearners = useMemo(() => {
// //         if (!selectedMapLocation || selectedMapLocation === 'all') return advancedFilteredLearners;

// //         return advancedFilteredLearners.filter(learner => {
// //             const demos = learner.demographics || (learner as any);
// //             const provName = String(demos.provinceName || demos.province || '').trim();
// //             const district = String(demos.districtOrMetro || demos.districtMunicipality || demos.district || '').trim();
// //             const muni = String(demos.localMunicipality || demos.municipality || '').trim();
// //             const town = String(demos.learnerHomeAddress2 || demos.city || demos.town || '').trim();

// //             if (selectedMapLocation === 'Not specified') {
// //                 return !provName && !district && !muni && !town;
// //             }

// //             const filterLower = selectedMapLocation.toLowerCase().trim();
// //             if (provName && provName.toLowerCase() === filterLower) return true;
// //             if (district && district.toLowerCase() === filterLower) return true;
// //             if (muni && muni.toLowerCase() === filterLower) return true;
// //             if (town && town.toLowerCase() === filterLower) return true;

// //             const allGeoParts = [provName, district, muni, town].filter(Boolean).join(', ').toLowerCase();
// //             return allGeoParts.includes(filterLower);
// //         });
// //     }, [advancedFilteredLearners, selectedMapLocation]);

// //     // Geo-tree & Hub Breakdown for AdvancedMapFilters & Top Active Hubs panel
// //     const geoTree = useMemo(() => {
// //         const tree: Record<string, any> = {};
// //         advancedFilteredLearners.forEach(l => {
// //             const demos = l.demographics || (l as any);
// //             const prov = String(demos.provinceName || demos.province || 'Unspecified').trim();
// //             const dist = String(demos.districtOrMetro || demos.districtMunicipality || demos.district || 'Unspecified').trim();
// //             const muni = String(demos.localMunicipality || demos.municipality || 'Unspecified').trim();

// //             if (!tree[prov]) tree[prov] = { count: 0, districts: {} };
// //             tree[prov].count++;

// //             if (!tree[prov].districts[dist]) tree[prov].districts[dist] = { count: 0, municipalities: {} };
// //             tree[prov].districts[dist].count++;

// //             if (!tree[prov].districts[dist].municipalities[muni]) tree[prov].districts[dist].municipalities[muni] = 0;
// //             tree[prov].districts[dist].municipalities[muni]++;
// //         });
// //         return tree;
// //     }, [advancedFilteredLearners]);

// //     const hubConcentrationList = useMemo(() => {
// //         const counts = new Map<string, number>();
// //         advancedFilteredLearners.forEach(l => {
// //             const demos = l.demographics || (l as any);
// //             const label =
// //                 String(demos.provinceName || demos.province || '').trim() ||
// //                 String(demos.districtOrMetro || demos.district || '').trim() ||
// //                 String(demos.learnerHomeAddress2 || demos.city || '').trim() ||
// //                 'Not specified';
// //             counts.set(label, (counts.get(label) || 0) + 1);
// //         });
// //         return Array.from(counts.entries())
// //             .map(([name, count]) => ({ name, count }))
// //             .sort((a, b) => b.count - a.count);
// //     }, [advancedFilteredLearners]);

// //     const activeLocationsCount = useMemo(() => {
// //         const uniqueGroups = new Set<string>();
// //         fullyFilteredMapLearners.forEach(l => {
// //             const demos = l.demographics || (l as any);
// //             let groupName = 'Not specified';
// //             if (mapFilters.geoLevels.includes('city')) {
// //                 const city = String(demos.learnerHomeAddress2 || demos.city || demos.town || '').trim();
// //                 if (city) groupName = city;
// //             }
// //             if (groupName === 'Not specified' && mapFilters.geoLevels.includes('municipality')) {
// //                 const muni = String(demos.localMunicipality || demos.municipality || '').trim();
// //                 if (muni) groupName = muni;
// //             }
// //             if (groupName === 'Not specified' && mapFilters.geoLevels.includes('district')) {
// //                 const district = String(demos.districtOrMetro || demos.districtMunicipality || demos.district || '').trim();
// //                 if (district) groupName = district;
// //             }
// //             if (groupName === 'Not specified' && mapFilters.geoLevels.includes('province')) {
// //                 const provName = String(demos.provinceName || demos.province || '').trim();
// //                 if (provName) groupName = provName;
// //             }
// //             uniqueGroups.add(groupName);
// //         });
// //         return uniqueGroups.size;
// //     }, [fullyFilteredMapLearners, mapFilters.geoLevels]);

// //     const { mapFemaleCount, mapMaleCount } = useMemo(() => {
// //         let f = 0;
// //         let m = 0;
// //         programmeScopedLearners.forEach(l => {
// //             const demos = l.demographics || (l as any);
// //             const g = String(demos.genderCode || demos.gender || (l as any).gender || '').toUpperCase().trim();
// //             if (g.startsWith('F')) f++;
// //             else if (g.startsWith('M')) m++;
// //         });
// //         return { mapFemaleCount: f, mapMaleCount: m };
// //     }, [programmeScopedLearners]);

// //     const handleMapLocationSelect = useCallback((loc: string | null) => {
// //         setSelectedMapLocation(prev => (prev === loc ? null : loc));
// //     }, []);

// //     const dynamicLocations = useMemo(() => extractGeoLevels(programmeScopedLearners), [programmeScopedLearners]);

// //     /* ─── CHART & SPLIT-BAR DATA ─── */
// //     const assessmentData = useMemo(() => {
// //         const stats = {
// //             Knowledge: { Competent: 0, NYC: 0, InProgress: 0 },
// //             Practical: { Competent: 0, NYC: 0, InProgress: 0 },
// //             Workplace: { Competent: 0, NYC: 0, InProgress: 0 }
// //         };
// //         const categorize = (status: string, category: 'Knowledge' | 'Practical' | 'Workplace') => {
// //             const s = status?.toLowerCase() || '';
// //             if (s === 'competent' || s === 'c' || s === 'pass') stats[category].Competent += 1;
// //             else if (s === 'not yet competent' || s === 'nyc' || s === 'fail') stats[category].NYC += 1;
// //             else stats[category].InProgress += 1;
// //         };
// //         activeLearners.forEach(l => {
// //             l.knowledgeModules?.forEach(m => categorize(m.status, 'Knowledge'));
// //             l.practicalModules?.forEach(m => categorize(m.status, 'Practical'));
// //             l.workExperienceModules?.forEach(m => categorize(m.status, 'Workplace'));
// //         });
// //         return [
// //             { name: 'Knowledge (KM)', ...stats.Knowledge },
// //             { name: 'Practical (PM)', ...stats.Practical },
// //             { name: 'Workplace (WM)', ...stats.Workplace }
// //         ];
// //     }, [activeLearners]);

// //     const cohortSplitSegments: SplitSegment[] = [
// //         { label: 'Ongoing Classes', value: ongoingCohorts, color: 'var(--mlab-blue)', toneClass: 'blue' },
// //         { label: 'Concluded Classes', value: concludedCohorts, color: 'var(--mlab-green)', toneClass: 'green' },
// //         { label: 'Upcoming Classes', value: upcomingCohorts, color: '#7c3aed', toneClass: 'violet' }
// //     ];

// //     const web3SplitSegments: SplitSegment[] = [
// //         { label: 'Secured on Blockchain', value: securedCertificates, color: 'var(--mlab-green)', toneClass: 'green' },
// //         { label: 'Pending Minting', value: Math.max(0, totalEnrollments - securedCertificates), color: '#f59e0b', toneClass: 'amber' }
// //     ];

// //     const tooltipStyle = {
// //         borderRadius: '0px',
// //         border: '1px solid var(--mlab-border)',
// //         boxShadow: '0 8px 20px rgba(7, 63, 78, 0.12)',
// //         fontFamily: 'var(--font-body)',
// //         fontSize: '0.82rem',
// //     };

// //     const availableMapCohorts = useMemo(() => {
// //         if (mapProgrammeId === 'all') return activeCohortsList;
// //         return activeCohortsList.filter(c => c.programmeId === mapProgrammeId);
// //     }, [activeCohortsList, mapProgrammeId]);

// //     return (
// //         <div className="do-page mlab-staff animate-fade-in">

// //             {/* ── FULLSCREEN INTERACTIVE MAP WITH ADVANCED FILTER SIDEBAR (Reused from BootcampCohortView) ── */}
// //             {isMapFullscreen && createPortal(
// //                 <div className="do-map-fullscreen">
// //                     <AdvancedMapFilters
// //                         filters={mapFilters}
// //                         setFilters={setMapFilters}
// //                         activeFemaleCount={mapFemaleCount}
// //                         activeMaleCount={mapMaleCount}
// //                         totalActive={programmeScopedLearners.length}
// //                         availableSurveys={surveyTemplates}
// //                         cohortSurveyResponses={allSurveyResponses}
// //                         filteredCount={fullyFilteredMapLearners.length}
// //                         locationCount={activeLocationsCount}
// //                         geoTree={geoTree}
// //                         selectedLocation={selectedMapLocation}
// //                         onSelectLocation={handleMapLocationSelect}
// //                         onClose={() => setIsMapFullscreen(false)}
// //                     />
// //                     <div style={{ flex: 1, display: 'flex', flexDirection: 'column', minWidth: 0 }}>
// //                         {/* Programme & Cohort Scope Ribbon inside Fullscreen Map */}
// //                         <div className="do-map-scopebar">
// //                             <div className="do-map-scopebar__left">
// //                                 <span className="do-chip do-chip--blue">National Programme Scope</span>
// //                                 <select
// //                                     className="do-select"
// //                                     aria-label="Filter map by programme"
// //                                     value={mapProgrammeId}
// //                                     onChange={(e) => {
// //                                         setMapProgrammeId(e.target.value);
// //                                         setMapCohortId('all');
// //                                         setSelectedMapLocation(null);
// //                                     }}
// //                                 >
// //                                     <option value="all">All Programmes ({activeProgrammesCount})</option>
// //                                     {activeProgrammes.map(p => (
// //                                         <option key={p.id} value={p.id}>{p.name}</option>
// //                                     ))}
// //                                 </select>

// //                                 <select
// //                                     className="do-select"
// //                                     aria-label="Filter map by cohort"
// //                                     value={mapCohortId}
// //                                     onChange={(e) => {
// //                                         setMapCohortId(e.target.value);
// //                                         setSelectedMapLocation(null);
// //                                     }}
// //                                 >
// //                                     <option value="all">All Cohorts ({availableMapCohorts.length})</option>
// //                                     {availableMapCohorts.map(c => (
// //                                         <option key={c.id} value={c.id}>{c.name}</option>
// //                                     ))}
// //                                 </select>

// //                                 {(mapProgrammeId !== 'all' || mapCohortId !== 'all' || selectedMapLocation) && (
// //                                     <button
// //                                         type="button"
// //                                         className="do-btn-danger"
// //                                         onClick={() => {
// //                                             setMapProgrammeId('all');
// //                                             setMapCohortId('all');
// //                                             setSelectedMapLocation(null);
// //                                         }}
// //                                     >
// //                                         <X size={12} /> Reset Scope
// //                                     </button>
// //                                 )}
// //                             </div>

// //                             <div className="do-map-scopebar__right">
// //                                 <span style={{ fontSize: '0.78rem', fontWeight: 700, color: 'var(--mlab-blue)' }}>
// //                                     Showing {fullyFilteredMapLearners.length} of {uniqueActiveLearners.length} Learners
// //                                 </span>
// //                             </div>
// //                         </div>

// //                         <div style={{ flex: 1, minHeight: 0, display: 'flex', flexDirection: 'column' }}>
// //                             <CohortGeoMap
// //                                 learners={fullyFilteredMapLearners}
// //                                 allLearners={advancedFilteredLearners}
// //                                 selectedLocation={selectedMapLocation}
// //                                 onSelectLocation={handleMapLocationSelect}
// //                                 isFullscreen={true}
// //                                 onToggleFullscreen={() => setIsMapFullscreen(false)}
// //                                 visibleGeoLevels={mapFilters.geoLevels}
// //                                 onExport={() => setShowExportAnalyticsModal(true)}
// //                             />
// //                         </div>
// //                     </div>
// //                 </div>,
// //                 document.body
// //             )}

// //             {/* ── EXPORT ANALYTICS MODAL (Reused from BootcampCohortView) ── */}
// //             <ExportAnalyticsModal
// //                 isOpen={showExportAnalyticsModal}
// //                 onClose={() => setShowExportAnalyticsModal(false)}
// //                 allLearners={uniqueActiveLearners}
// //                 filteredLearners={fullyFilteredMapLearners}
// //                 cohortAnalytics={{
// //                     systemActiveCount: totalEnrollments,
// //                     droppedCount: learners.length - totalEnrollments,
// //                     totalCount: learners.length,
// //                     globalRetention: learners.length > 0 ? Math.round((totalEnrollments / learners.length) * 100) : 100
// //                 }}
// //                 cohortName={
// //                     mapCohortId !== 'all'
// //                         ? (activeCohortsList.find(c => c.id === mapCohortId)?.name || 'Selected Cohort')
// //                         : mapProgrammeId !== 'all'
// //                             ? (activeProgrammes.find(p => p.id === mapProgrammeId)?.name || 'Selected Programme')
// //                             : 'All Programmes (National)'
// //                 }
// //                 surveyTemplates={surveyTemplates}
// //                 cohortSurveyResponses={allSurveyResponses}
// //             />

// //             {/* ── LAYER 1 · HERO BANNER ── */}
// //             <header className="do-hero">
// //                 <div className="do-hero__top">
// //                     <div className="do-hero__left">
// //                         <div className="do-hero__icon"><LayoutDashboard size={28} /></div>
// //                         <div>
// //                             <span className="do-hero__eyebrow">Operations · Executive Telemetry</span>
// //                             <h1 className="do-hero__title">System Overview</h1>
// //                             <p className="do-hero__sub">
// //                                 Real-time visibility across academic competency, cohort throughput, EISA readiness, and national programme hubs.
// //                             </p>
// //                         </div>
// //                     </div>

// //                     <div className="do-hero__actions">
// //                         <button
// //                             type="button"
// //                             className="do-btn do-btn--glass"
// //                             onClick={() => setShowExportAnalyticsModal(true)}
// //                         >
// //                             <DownloadCloud size={14} /> Export National Data
// //                         </button>
// //                         <button
// //                             type="button"
// //                             className="do-btn do-btn--glass"
// //                             onClick={() => navigate('/admin?tab=assessments')}
// //                         >
// //                             <FileSignature size={14} /> Assessment Queue ({pendingGradingCount})
// //                         </button>
// //                         <button
// //                             type="button"
// //                             className="do-btn do-btn--green"
// //                             onClick={() => navigate('/admin?tab=attendance')}
// //                         >
// //                             <Radio size={14} /> Live Attendance ({liveClassesCount})
// //                         </button>
// //                     </div>
// //                 </div>

// //                 <div className="do-hero__bar">
// //                     <div className="do-hero__pills">
// //                         <span className="do-pill">
// //                             <Activity size={13} color="var(--mlab-green)" />
// //                             <strong>{totalEnrollments}</strong> Active Learners
// //                         </span>
// //                         <span className="do-pill">
// //                             <Layers size={13} color="var(--mlab-green)" />
// //                             <strong>{ongoingCohorts}</strong> Ongoing Cohorts
// //                         </span>
// //                         <span className="do-pill">
// //                             <GraduationCap size={13} color="var(--mlab-green)" />
// //                             <strong>{eisaReadyCount}</strong> EISA Admitted
// //                         </span>
// //                         <span className="do-pill">
// //                             <ShieldCheck size={13} color="var(--mlab-green)" />
// //                             <strong>{securedCertificates}</strong> Web3 Verified
// //                         </span>
// //                     </div>

// //                     <span className="do-hero__stamp">
// //                         {new Date().toLocaleDateString('en-ZA', { weekday: 'short', day: 'numeric', month: 'short', year: 'numeric' })}
// //                     </span>
// //                 </div>
// //             </header>

// //             {/* ── LAYER 2 · OVERLAPPING ACTION & OPERATIONS BAND ── */}
// //             <section className="do-stats" aria-label="Action and Operations">
// //                 <ActionStatCard
// //                     icon={<FileSignature size={18} />}
// //                     eyebrow="Assessments"
// //                     label="Pending Marking"
// //                     value={pendingGradingCount}
// //                     total={totalSubmissions > 0 ? totalSubmissions : undefined}
// //                     hint={totalSubmissions > 0 ? `Out of ${totalSubmissions} total submissions` : 'Awaiting submission intake'}
// //                     tone={pendingGradingCount > 0 ? 'amber' : 'green'}
// //                     badge={pendingGradingCount > 0 ? 'Action Needed' : 'Clear'}
// //                     loading={loadingLive}
// //                     onClick={() => navigate('/admin?tab=assessments')}
// //                 />
// //                 <ActionStatCard
// //                     icon={<Scale size={18} />}
// //                     eyebrow="Moderation"
// //                     label="Active Appeals"
// //                     value={pendingAppealsCount}
// //                     total={totalSubmissions > 0 ? totalSubmissions : undefined}
// //                     hint={pendingAppealsCount > 0 ? 'Requires moderator review' : 'Zero unresolved disputes'}
// //                     tone={pendingAppealsCount > 0 ? 'red' : 'green'}
// //                     badge={pendingAppealsCount > 0 ? 'Priority' : 'Nominal'}
// //                     loading={loadingLive}
// //                     onClick={() => navigate('/admin?tab=assessments')}
// //                 />
// //                 <ActionStatCard
// //                     icon={<Radio size={18} />}
// //                     eyebrow="Attendance"
// //                     label="Live Classes Today"
// //                     value={liveClassesCount}
// //                     total={ongoingCohorts > 0 ? ongoingCohorts : undefined}
// //                     hint={`Active kiosk check-ins across ${ongoingCohorts} ongoing cohorts`}
// //                     tone={liveClassesCount > 0 ? 'blue' : 'violet'}
// //                     badge={liveClassesCount > 0 ? 'Live Now' : 'Standby'}
// //                     loading={loadingLive}
// //                     onClick={() => navigate('/admin?tab=attendance')}
// //                 />
// //                 <ActionStatCard
// //                     icon={<AlertTriangle size={18} />}
// //                     eyebrow="Intervention"
// //                     label="At-Risk Learners"
// //                     value={atRiskLearnersCount}
// //                     total={totalEnrollments > 0 ? totalEnrollments : undefined}
// //                     hint="NYC modules or past training end-date"
// //                     tone={atRiskLearnersCount > 0 ? 'red' : 'green'}
// //                     badge={atRiskLearnersCount > 0 ? 'Monitor' : 'Healthy'}
// //                     onClick={() => navigate('/admin?tab=learners')}
// //                 />
// //             </section>

// //             {/* ── LAYER 3 · MAIN ARCHITECTURAL WORKSPACE CARD ── */}
// //             <section className="do-card">

// //                 {/* Section A: Capacity, Throughput & Quality Assurance */}
// //                 <div className="do-section">
// //                     <div className="do-section__hdr">
// //                         <h2><Sparkles size={15} /> Capacity, Throughput & Quality Assurance</h2>
// //                         <span className="do-chip do-chip--blue">6 Live Indicators</span>
// //                     </div>

// //                     <div className="do-kpi-grid">
// //                         <ActionStatCard
// //                             icon={<BookOpen size={17} />}
// //                             eyebrow="Curriculum"
// //                             label="Active Qualifications"
// //                             value={activeProgrammesCount}
// //                             total={programmes.length > 0 ? programmes.length : undefined}
// //                             hint={`${programmes.length} total SETA / QCTO templates`}
// //                             tone="blue"
// //                             onClick={() => navigate('/admin?tab=programmes')}
// //                         />
// //                         <ActionStatCard
// //                             icon={<Layers size={17} />}
// //                             eyebrow="Delivery"
// //                             label="Ongoing Cohorts"
// //                             value={ongoingCohorts}
// //                             total={activeCohortsList.length || undefined}
// //                             hint={`${upcomingCohorts} upcoming • ${concludedCohorts} concluded`}
// //                             tone="violet"
// //                             onClick={() => navigate('/admin?tab=cohorts')}
// //                         />
// //                         <ActionStatCard
// //                             icon={<Users size={17} />}
// //                             eyebrow="Registry"
// //                             label="Active Enrollments"
// //                             value={totalEnrollments}
// //                             total={learners.length > 0 ? learners.length : undefined}
// //                             hint={`${uniqueActiveLearners.length} unique learner profiles`}
// //                             tone="blue"
// //                             onClick={() => navigate('/admin?tab=learners')}
// //                         />
// //                         <ActionStatCard
// //                             icon={<Building2 size={17} />}
// //                             eyebrow="Infrastructure"
// //                             label="Active Campuses"
// //                             value={activeCampusesCount}
// //                             total={settings?.campuses?.length || activeCampusesCount || undefined}
// //                             hint="Delivery hubs with active cohorts"
// //                             tone="amber"
// //                         />
// //                         <ActionStatCard
// //                             icon={<GraduationCap size={17} />}
// //                             eyebrow="Summative Gate"
// //                             label="EISA Admitted"
// //                             value={eisaReadyCount}
// //                             total={totalEnrollments > 0 ? totalEnrollments : undefined}
// //                             hint="Cleared for external trade exam"
// //                             tone="green"
// //                         />
// //                         <ActionStatCard
// //                             icon={<ShieldCheck size={17} />}
// //                             eyebrow="Credentials"
// //                             label="Web3 Certificates"
// //                             value={securedCertificates}
// //                             total={totalEnrollments > 0 ? totalEnrollments : undefined}
// //                             hint="Anchored & verifiable on-chain"
// //                             tone="green"
// //                         />
// //                     </div>
// //                 </div>

// //                 {/* Section B: Geographic Distribution (CohortGeoMap + Interactive Hub Filter) */}
// //                 <div className="do-section">
// //                     <div className="do-section__hdr" style={{ flexWrap: 'wrap' }}>
// //                         <h2><MapPin size={15} /> National Geographic Distribution</h2>
// //                         <div style={{ display: 'flex', alignItems: 'center', gap: '8px', flexWrap: 'wrap' }}>
// //                             <select
// //                                 className="do-select"
// //                                 aria-label="Filter geographic distribution by programme"
// //                                 value={mapProgrammeId}
// //                                 onChange={(e) => {
// //                                     setMapProgrammeId(e.target.value);
// //                                     setMapCohortId('all');
// //                                     setSelectedMapLocation(null);
// //                                 }}
// //                             >
// //                                 <option value="all">All Programmes ({activeProgrammesCount})</option>
// //                                 {activeProgrammes.map(p => (
// //                                     <option key={p.id} value={p.id}>{p.name}</option>
// //                                 ))}
// //                             </select>

// //                             <select
// //                                 className="do-select"
// //                                 aria-label="Filter geographic distribution by location"
// //                                 value={selectedMapLocation || 'all'}
// //                                 onChange={(e) => setSelectedMapLocation(e.target.value === 'all' ? null : e.target.value)}
// //                             >
// //                                 <option value="all">All Regions ({programmeScopedLearners.length})</option>
// //                                 {dynamicLocations.provinces.length > 0 && (
// //                                     <optgroup label="Provinces">
// //                                         {dynamicLocations.provinces.map(loc => <option key={loc} value={loc}>{loc}</option>)}
// //                                     </optgroup>
// //                                 )}
// //                                 {dynamicLocations.districts.length > 0 && (
// //                                     <optgroup label="Districts & Metros">
// //                                         {dynamicLocations.districts.map(loc => <option key={loc} value={loc}>{loc}</option>)}
// //                                     </optgroup>
// //                                 )}
// //                                 {dynamicLocations.municipalities.length > 0 && (
// //                                     <optgroup label="Local Municipalities">
// //                                         {dynamicLocations.municipalities.map(loc => <option key={loc} value={loc}>{loc}</option>)}
// //                                     </optgroup>
// //                                 )}
// //                                 {dynamicLocations.cities.length > 0 && (
// //                                     <optgroup label="Cities & Towns">
// //                                         {dynamicLocations.cities.map(loc => <option key={loc} value={loc}>{loc}</option>)}
// //                                     </optgroup>
// //                                 )}
// //                                 {dynamicLocations.hasUnspecified && <option value="Not specified">Not specified</option>}
// //                             </select>

// //                             {selectedMapLocation && (
// //                                 <button
// //                                     type="button"
// //                                     className="do-btn-danger"
// //                                     onClick={() => setSelectedMapLocation(null)}
// //                                 >
// //                                     <X size={12} /> {selectedMapLocation}
// //                                 </button>
// //                             )}

// //                             <span className="do-chip do-chip--green">{fullyFilteredMapLearners.length} Mapped Profiles</span>
// //                         </div>
// //                     </div>

// //                     <div className="do-geo-grid">
// //                         {/* Left: Reusable CohortGeoMap with Fullscreen & Advanced Filter Drawer trigger */}
// //                         <div className="do-panel" style={{ overflow: 'hidden' }}>
// //                             {!isMapFullscreen && (
// //                                 <CohortGeoMap
// //                                     learners={fullyFilteredMapLearners}
// //                                     allLearners={advancedFilteredLearners}
// //                                     selectedLocation={selectedMapLocation}
// //                                     onSelectLocation={handleMapLocationSelect}
// //                                     isFullscreen={false}
// //                                     onToggleFullscreen={() => setIsMapFullscreen(true)}
// //                                     visibleGeoLevels={mapFilters.geoLevels}
// //                                 />
// //                             )}
// //                         </div>

// //                         {/* Right: Interactive Top Active Hubs (Clicking filters the map) */}
// //                         <div className="do-panel">
// //                             <div className="do-panel__hdr">
// //                                 <div className="do-panel__title">
// //                                     <BarChart2 size={15} color="var(--mlab-blue)" />
// //                                     <h3>Top Active Hubs</h3>
// //                                 </div>
// //                                 <span className="do-chip">{hubConcentrationList.length} Regions</span>
// //                             </div>

// //                             <div className="do-hubs-list">
// //                                 {hubConcentrationList.length > 0 ? hubConcentrationList.map((loc, idx) => {
// //                                     const pct = advancedFilteredLearners.length > 0
// //                                         ? Math.round((loc.count / advancedFilteredLearners.length) * 100)
// //                                         : 0;
// //                                     const isSelected = selectedMapLocation?.toLowerCase() === loc.name.toLowerCase();

// //                                     return (
// //                                         <div
// //                                             key={idx}
// //                                             onClick={() => handleMapLocationSelect(loc.name)}
// //                                             className={`do-hub-row ${isSelected ? 'is-active' : ''}`}
// //                                             style={{ cursor: 'pointer' }}
// //                                             title="Click to isolate this hub on the map"
// //                                         >
// //                                             <div className="do-hub-row__top">
// //                                                 <span className="do-hub-row__name">
// //                                                     <span className="do-hub-row__rank">#{idx + 1}</span>
// //                                                     <MapPin size={13} color="var(--mlab-green-dark)" />
// //                                                     {loc.name}
// //                                                 </span>
// //                                                 <span className="do-hub-row__meta">
// //                                                     <strong>{loc.count}</strong> profiles ({pct}%)
// //                                                 </span>
// //                                             </div>
// //                                             <div className="do-hub-row__track">
// //                                                 <div className="do-hub-row__fill" style={{ width: `${pct}%` }} />
// //                                             </div>
// //                                         </div>
// //                                     );
// //                                 }) : (
// //                                     <div className="do-empty-chart">
// //                                         <span>No geographic data mapped yet.</span>
// //                                     </div>
// //                                 )}
// //                             </div>
// //                         </div>
// //                     </div>
// //                 </div>

// //                 {/* Section C: Performance Analytics (Bar Chart + Square Split Bars) */}
// //                 <div className="do-section">
// //                     <div className="do-section__hdr">
// //                         <h2><BarChart2 size={15} /> Performance & Credential Analytics</h2>
// //                         <span className="do-chip">Live Cohort Telemetry</span>
// //                     </div>

// //                     <div className="do-charts-grid">
// //                         {/* Stacked Bar Chart: Formative Assessment Health */}
// //                         <div className="do-panel do-panel--wide">
// //                             <div className="do-panel__hdr">
// //                                 <div className="do-panel__title">
// //                                     <BarChart2 size={15} color="var(--mlab-blue)" />
// //                                     <h3>Formative Assessment Health (KM / PM / WM)</h3>
// //                                 </div>
// //                                 <span className="do-chip do-chip--blue">Module Competency</span>
// //                             </div>
// //                             <div style={{ padding: '1.1rem 1.25rem', height: '300px' }}>
// //                                 <ResponsiveContainer width="100%" height="100%">
// //                                     <BarChart data={assessmentData} margin={{ top: 8, right: 24, left: -16, bottom: 4 }}>
// //                                         <CartesianGrid strokeDasharray="3 3" vertical={false} stroke="var(--mlab-border)" />
// //                                         <XAxis
// //                                             dataKey="name"
// //                                             tick={{ fontSize: 12, fill: 'var(--mlab-blue)', fontWeight: 700, fontFamily: 'var(--font-body)' }}
// //                                             axisLine={{ stroke: 'var(--mlab-border)' }}
// //                                             tickLine={false}
// //                                         />
// //                                         <YAxis
// //                                             tick={{ fontSize: 12, fill: 'var(--mlab-grey)', fontFamily: 'var(--font-body)' }}
// //                                             axisLine={false}
// //                                             tickLine={false}
// //                                         />
// //                                         <RechartsTooltip cursor={{ fill: 'var(--mlab-bg)' }} contentStyle={tooltipStyle} />
// //                                         <Legend verticalAlign="top" height={36} iconType="square" wrapperStyle={{ fontSize: '12px', fontFamily: 'var(--font-body)' }} />
// //                                         <Bar dataKey="Competent" stackId="a" fill="var(--mlab-green)" />
// //                                         <Bar dataKey="InProgress" stackId="a" fill="var(--mlab-blue)" name="In Progress" />
// //                                         <Bar dataKey="NYC" stackId="a" fill="var(--mlab-red)" name="Not Yet Competent" />
// //                                     </BarChart>
// //                                 </ResponsiveContainer>
// //                             </div>
// //                         </div>

// //                         {/* Square Split Bar 1: Cohort Lifecycle */}
// //                         <div className="do-panel">
// //                             <div className="do-panel__hdr">
// //                                 <div className="do-panel__title">
// //                                     <Layers size={15} color="var(--mlab-blue)" />
// //                                     <h3>Cohort Lifecycle</h3>
// //                                 </div>
// //                                 <span className="do-chip do-chip--violet">Intakes</span>
// //                             </div>
// //                             <div className="do-panel__body">
// //                                 <SquareSplitBar
// //                                     segments={cohortSplitSegments}
// //                                     emptyText="No active cohorts found."
// //                                     unitLabel="cohorts"
// //                                 />
// //                             </div>
// //                         </div>

// //                         {/* Square Split Bar 2: Certification Status */}
// //                         <div className="do-panel">
// //                             <div className="do-panel__hdr">
// //                                 <div className="do-panel__title">
// //                                     <ShieldCheck size={15} color="var(--mlab-green-dark)" />
// //                                     <h3>Certification Status</h3>
// //                                 </div>
// //                                 <span className="do-chip do-chip--green">Web3 Ledger</span>
// //                             </div>
// //                             <div className="do-panel__body">
// //                                 <SquareSplitBar
// //                                     segments={web3SplitSegments}
// //                                     emptyText="No enrollments to certify yet."
// //                                     unitLabel="learners"
// //                                 />
// //                             </div>
// //                         </div>
// //                     </div>
// //                 </div>
// //             </section>
// //         </div>
// //     );
// // };



// // // // src/components/views/DashboardOverview/DashboardOverview.tsx

// // // import React, { useMemo, useState, useEffect } from 'react';
// // // import { useNavigate } from 'react-router-dom';
// // // import {
// // //     LayoutDashboard, MapPin, Maximize, Minimize, BarChart2, Users
// // // } from 'lucide-react';
// // // import {
// // //     BarChart, Bar, XAxis, YAxis, CartesianGrid, Tooltip as RechartsTooltip, ResponsiveContainer,
// // //     PieChart, Pie, Cell, Legend
// // // } from 'recharts';
// // // import { collection, query, where, getDocs } from 'firebase/firestore';

// // // // 🚀 MAP IMPORTS
// // // import { MapContainer, TileLayer, CircleMarker, Tooltip as LeafletTooltip, ZoomControl } from 'react-leaflet';
// // // import 'leaflet/dist/leaflet.css';

// // // import { db } from '../../../lib/firebase';
// // // import { useStore } from '../../../store/useStore';
// // // import { ModuleProgressCard } from '../../common/ModuleProgressCard/ModuleProgressCard';
// // // import './DashboardOverview.css';

// // // // 🚀 COORDINATE DICTIONARY FOR SOUTH AFRICAN HUBS
// // // const SA_LOCATIONS: Record<string, [number, number]> = {
// // //     'Gauteng': [-26.2041, 28.0473],
// // //     'Johannesburg': [-26.2041, 28.0473],
// // //     'Pretoria': [-25.7479, 28.2293],
// // //     'Soweto': [-26.2678, 27.8585],
// // //     'Western Cape': [-33.9249, 18.4241],
// // //     'Cape Town': [-33.9249, 18.4241],
// // //     'KwaZulu-Natal': [-29.8587, 31.0218],
// // //     'Durban': [-29.8587, 31.0218],
// // //     'Pietermaritzburg': [-29.6006, 30.3794],
// // //     'Limpopo': [-23.9045, 29.4688],
// // //     'Polokwane': [-23.9045, 29.4688],
// // //     'Mpumalanga': [-25.4753, 30.9853],
// // //     'Mbombela': [-25.4753, 30.9853],
// // //     'Nelspruit': [-25.4753, 30.9853],
// // //     'Free State': [-29.1141, 26.2208],
// // //     'Bloemfontein': [-29.1141, 26.2208],
// // //     'North West': [-25.8640, 25.6442],
// // //     'Mahikeng': [-25.8640, 25.6442],
// // //     'Northern Cape': [-28.7282, 24.7630],
// // //     'Kimberley': [-28.7282, 24.7630],
// // //     'Eastern Cape': [-33.9608, 25.6022],
// // //     'Gqeberha': [-33.9608, 25.6022],
// // //     'Port Elizabeth': [-33.9608, 25.6022],
// // //     'East London': [-33.9818, 25.6712]
// // // };

// // // export const DashboardOverview: React.FC = () => {
// // //     // 1. Destructure fetch actions to guarantee data loads on direct navigation
// // //     const { learners, cohorts, programmes, settings, fetchLearners, fetchCohorts, fetchProgrammes } = useStore();
// // //     const navigate = useNavigate();

// // //     const [totalSubmissions, setTotalSubmissions] = useState(0);
// // //     const [pendingAppealsCount, setPendingAppealsCount] = useState(0);
// // //     const [pendingGradingCount, setPendingGradingCount] = useState(0);
// // //     const [liveClassesCount, setLiveClassesCount] = useState(0);

// // //     const [isMapFullscreen, setIsMapFullscreen] = useState(false);

// // //     // ─── INITIALIZE GLOBAL STORE DATA ───
// // //     useEffect(() => {
// // //         if (learners.length === 0 && fetchLearners) fetchLearners();
// // //         if (cohorts.length === 0 && fetchCohorts) fetchCohorts();
// // //         if (programmes.length === 0 && fetchProgrammes) fetchProgrammes();
// // //     }, []);

// // //     // ─── FETCH LIVE ACTIONABLE METRICS ───
// // //     useEffect(() => {
// // //         const fetchLiveMetrics = async () => {
// // //             try {
// // //                 // 0. Fetch Total Submissions for an accurate denominator
// // //                 const subSnap = await getDocs(collection(db, 'learner_submissions'));
// // //                 setTotalSubmissions(subSnap.size);

// // //                 // 1. Fetch Appeals
// // //                 const appealsSnap = await getDocs(query(collection(db, 'learner_submissions'), where('status', '==', 'appealed')));
// // //                 setPendingAppealsCount(appealsSnap.size);

// // //                 // 2. Fetch Pending Grading (Assessments submitted but not yet graded)
// // //                 const gradingSnap = await getDocs(query(collection(db, 'learner_submissions'), where('status', '==', 'submitted')));
// // //                 setPendingGradingCount(gradingSnap.size);

// // //                 // 3. Fetch Live Kiosk Sessions for Today
// // //                 const todayStr = new Date().toISOString().split('T')[0];
// // //                 const liveSnap = await getDocs(query(
// // //                     collection(db, 'kiosk_sessions'),
// // //                     where('date', '==', todayStr),
// // //                     where('status', '==', 'active')
// // //                 ));
// // //                 setLiveClassesCount(liveSnap.size);
// // //             } catch (err) {
// // //                 console.error("Failed to fetch live admin metrics:", err);
// // //             }
// // //         };
// // //         fetchLiveMetrics();
// // //     }, []);

// // //     // ─── CORE ACADEMIC KPIs ───
// // //     const activeLearners = learners.filter(l => !l.isArchived);
// // //     const totalEnrollments = activeLearners.length;
// // //     const securedCertificates = activeLearners.filter(l => l.isBlockchainVerified).length;
// // //     const eisaReadyCount = activeLearners.filter(l => l.eisaAdmission).length;

// // //     // ─── SYSTEM THROUGHPUT ───
// // //     const activeProgrammesCount = programmes.filter(p => !p.isArchived).length;

// // //     const today = new Date();
// // //     today.setHours(0, 0, 0, 0);

// // //     let upcomingCohorts = 0;
// // //     let ongoingCohorts = 0;
// // //     let concludedCohorts = 0;

// // //     cohorts.filter(c => !c.isArchived).forEach(c => {
// // //         const startDate = new Date(c.startDate);
// // //         const endDate = new Date(c.endDate);
// // //         if (startDate > today) upcomingCohorts++;
// // //         else if (endDate < today) concludedCohorts++;
// // //         else ongoingCohorts++;
// // //     });

// // //     const activeCampusIds = new Set(cohorts.filter(c => !c.isArchived).map(c => c.campusId).filter(Boolean));
// // //     const activeCampusesCount = activeCampusIds.size;

// // //     // ─── AT-RISK & QA INTELLIGENCE ───
// // //     const atRiskLearnersCount = useMemo(() => {
// // //         let count = 0;
// // //         activeLearners.forEach(l => {
// // //             if (l.eisaAdmission) return;
// // //             let hasNYC = false;
// // //             const checkNYC = (mod: any) => {
// // //                 const s = mod.status?.toLowerCase();
// // //                 if (s === 'not yet competent' || s === 'nyc' || s === 'fail') hasNYC = true;
// // //             };
// // //             l.knowledgeModules?.forEach(checkNYC);
// // //             l.practicalModules?.forEach(checkNYC);
// // //             l.workExperienceModules?.forEach(checkNYC);

// // //             let isOverdue = false;
// // //             if (l.trainingEndDate) {
// // //                 const parts = l.trainingEndDate.split('-');
// // //                 if (parts.length === 3) {
// // //                     const isYearFirst = parts[0].length === 4;
// // //                     const endDate = isYearFirst
// // //                         ? new Date(Number(parts[0]), Number(parts[1]) - 1, Number(parts[2]))
// // //                         : new Date(Number(parts[2]), Number(parts[1]) - 1, Number(parts[0]));
// // //                     if (endDate < today) isOverdue = true;
// // //                 }
// // //             }
// // //             if (hasNYC || isOverdue) count++;
// // //         });
// // //         return count;
// // //     }, [activeLearners, today]);

// // //     // ─── GEOGRAPHIC DATA AGGREGATION ───
// // //     // Extract unique active humans to prevent multi-enrollments from skewing the map
// // //     const uniqueActiveLearners = useMemo(() => {
// // //         const map = new Map();
// // //         activeLearners.forEach(l => {
// // //             const id = l.learnerId || l.id;
// // //             if (!map.has(id)) map.set(id, l);
// // //         });
// // //         return Array.from(map.values());
// // //     }, [activeLearners]);

// // //     const locationStats = useMemo(() => {
// // //         const stats = new Map<string, { lat: number, lng: number, count: number, name: string }>();

// // //         uniqueActiveLearners.forEach(l => {
// // //             const prov = String(l.demographics?.province || (l as any).province || '').trim();
// // //             const city = String(l.demographics?.city || l.demographics?.municipality || (l as any).city || '').trim();

// // //             let matchName = SA_LOCATIONS[city] ? city : (SA_LOCATIONS[prov] ? prov : null);

// // //             if (matchName) {
// // //                 if (!stats.has(matchName)) {
// // //                     stats.set(matchName, { lat: SA_LOCATIONS[matchName][0], lng: SA_LOCATIONS[matchName][1], count: 0, name: matchName });
// // //                 }
// // //                 stats.get(matchName)!.count++;
// // //             } else {
// // //                 // Fallback generic location for unknown SA addresses
// // //                 const other = 'Unknown/Other';
// // //                 if (!stats.has(other)) stats.set(other, { lat: -28.4793, lng: 24.6727, count: 0, name: other }); // Center SA
// // //                 stats.get(other)!.count++;
// // //             }
// // //         });

// // //         return Array.from(stats.values()).sort((a, b) => b.count - a.count);
// // //     }, [uniqueActiveLearners]);

// // //     // ─── CHART DATA PREPARATION ───
// // //     const assessmentData = useMemo(() => {
// // //         const stats = {
// // //             Knowledge: { Competent: 0, NYC: 0, InProgress: 0 },
// // //             Practical: { Competent: 0, NYC: 0, InProgress: 0 },
// // //             Workplace: { Competent: 0, NYC: 0, InProgress: 0 }
// // //         };
// // //         const categorize = (status: string, category: 'Knowledge' | 'Practical' | 'Workplace') => {
// // //             const s = status?.toLowerCase() || '';
// // //             if (s === 'competent' || s === 'c' || s === 'pass') stats[category].Competent += 1;
// // //             else if (s === 'not yet competent' || s === 'nyc' || s === 'fail') stats[category].NYC += 1;
// // //             else stats[category].InProgress += 1;
// // //         };
// // //         activeLearners.forEach(l => {
// // //             l.knowledgeModules?.forEach(m => categorize(m.status, 'Knowledge'));
// // //             l.practicalModules?.forEach(m => categorize(m.status, 'Practical'));
// // //             l.workExperienceModules?.forEach(m => categorize(m.status, 'Workplace'));
// // //         });
// // //         return [
// // //             { name: 'Knowledge', ...stats.Knowledge },
// // //             { name: 'Practical', ...stats.Practical },
// // //             { name: 'Workplace', ...stats.Workplace }
// // //         ];
// // //     }, [activeLearners]);

// // //     const cohortLifecycleData = [
// // //         { name: 'Ongoing Classes', value: ongoingCohorts, color: 'var(--mlab-blue)' },
// // //         { name: 'Concluded Classes', value: concludedCohorts, color: 'var(--mlab-green)' },
// // //         { name: 'Upcoming Classes', value: upcomingCohorts, color: '#8b5cf6' }
// // //     ].filter(d => d.value > 0);

// // //     const web3Data = [
// // //         { name: 'Secured on Blockchain', value: securedCertificates, color: 'var(--mlab-green)' },
// // //         { name: 'Pending Mint', value: totalEnrollments - securedCertificates, color: '#f59e0b' }
// // //     ].filter(d => d.value > 0);

// // //     const tooltipStyle = {
// // //         borderRadius: '8px',
// // //         border: '1px solid var(--mlab-border)',
// // //         boxShadow: '0 10px 15px -3px rgba(0,0,0,0.1)',
// // //         fontFamily: 'var(--font-body)',
// // //         fontSize: '0.82rem',
// // //     };

// // //     return (
// // //         <div className="wm-root animate-fade-in" style={{ paddingBottom: '2rem' }}>

// // //             {/* ── PAGE HEADER ── */}
// // //             <div className="wm-page-header">
// // //                 <div className="wm-page-header__left">
// // //                     <div className="wm-page-header__icon"><LayoutDashboard size={22} /></div>
// // //                     <div>
// // //                         <h1 className="wm-page-header__title">System Overview</h1>
// // //                         <p className="wm-page-header__desc">High-level insights into academic performance, enrollments, and real-time operations.</p>
// // //                     </div>
// // //                 </div>
// // //             </div>

// // //             {/* ── ACTION REQUIRED (URGENT KPIs) ── */}
// // //             <h3 style={{ fontSize: '0.9rem', color: 'var(--mlab-grey)', textTransform: 'uppercase', letterSpacing: '0.05em', margin: '0 0 1rem 4px' }}>Action & Operations</h3>
// // //             <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(280px, 1fr))', gap: '1.5rem', marginBottom: '2rem' }}>
// // //                 <ModuleProgressCard
// // //                     type="Pending Marking"
// // //                     data={{ total: totalSubmissions > 0 ? totalSubmissions : 1, logged: pendingGradingCount }}
// // //                 // onClick={() => navigate('/admin?tab=assessments')}
// // //                 />
// // //                 <ModuleProgressCard
// // //                     type="Active Appeals"
// // //                     data={{ total: totalSubmissions > 0 ? totalSubmissions : 1, logged: pendingAppealsCount }}
// // //                 // onClick={() => navigate('/admin?tab=assessments')}
// // //                 />
// // //                 <ModuleProgressCard
// // //                     type="Live Classes"
// // //                     data={{ total: ongoingCohorts > 0 ? ongoingCohorts : 1, logged: liveClassesCount }}
// // //                     onClick={() => navigate('/admin?tab=attendance')}
// // //                 />
// // //             </div>

// // //             {/* ── SYSTEM THROUGHPUT ── */}
// // //             <h3 style={{ fontSize: '0.9rem', color: 'var(--mlab-grey)', textTransform: 'uppercase', letterSpacing: '0.05em', margin: '0 0 1rem 4px' }}>Capacity & Throughput</h3>
// // //             <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(280px, 1fr))', gap: '1.5rem', marginBottom: '2rem' }}>
// // //                 <ModuleProgressCard
// // //                     type="Active Qualifications"
// // //                     data={{ total: programmes.length > 0 ? programmes.length : 1, logged: activeProgrammesCount }}
// // //                 />
// // //                 <ModuleProgressCard
// // //                     type="Active Cohorts"
// // //                     data={{ total: cohorts.length > 0 ? cohorts.length : 1, logged: ongoingCohorts }}
// // //                 />
// // //                 <ModuleProgressCard
// // //                     type="Active Learners"
// // //                     data={{ total: learners.length > 0 ? learners.length : 1, logged: totalEnrollments }}
// // //                 />
// // //                 <ModuleProgressCard
// // //                     type="Active Campuses"
// // //                     data={{ total: settings?.campuses?.length || activeCampusesCount || 1, logged: activeCampusesCount }}
// // //                 />
// // //             </div>

// // //             {/* ── ACADEMIC QA & BLOCKCHAIN ── */}
// // //             <h3 style={{ fontSize: '0.9rem', color: 'var(--mlab-grey)', textTransform: 'uppercase', letterSpacing: '0.05em', margin: '0 0 1rem 4px' }}>Quality Assurance & Certification</h3>
// // //             <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(280px, 1fr))', gap: '1.5rem', marginBottom: '2.5rem' }}>
// // //                 <ModuleProgressCard
// // //                     type="EISA Readiness"
// // //                     data={{ total: totalEnrollments > 0 ? totalEnrollments : 1, logged: eisaReadyCount }}
// // //                 />
// // //                 <ModuleProgressCard
// // //                     type="At-Risk Analytics"
// // //                     data={{ total: totalEnrollments > 0 ? totalEnrollments : 1, logged: atRiskLearnersCount }}
// // //                 />
// // //                 <ModuleProgressCard
// // //                     type="Web3 Certificates"
// // //                     data={{ total: totalEnrollments > 0 ? totalEnrollments : 1, logged: securedCertificates }}
// // //                 />
// // //             </div>

// // //             {/* ── MAP & DISTRIBUTION LIST ROW ── */}
// // //             <h3 style={{ fontSize: '0.9rem', color: 'var(--mlab-grey)', textTransform: 'uppercase', letterSpacing: '0.05em', margin: '0 0 1rem 4px' }}>Geographic Distribution</h3>
// // //             <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(400px, 1fr))', gap: '1.5rem', marginBottom: '2.5rem' }}>

// // //                 {/* Left Side: Interactive Fullscreen Map */}
// // //                 <div style={isMapFullscreen ? {
// // //                     position: 'fixed', top: 0, left: 0, right: 0, bottom: 0,
// // //                     zIndex: 999999, backgroundColor: 'var(--mlab-white)',
// // //                     display: 'flex', flexDirection: 'column',
// // //                     height: '400px'
// // //                 } : {
// // //                     border: '2px solid var(--mlab-border)', borderRadius: 0,
// // //                     display: 'flex', flexDirection: 'column'
// // //                 }}>

// // //                     <div style={{ borderBottom: '1px solid var(--mlab-border)', background: 'var(--mlab-bg)', padding: isMapFullscreen ? '1rem 1.5rem' : '1rem', display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: '8px' }}>
// // //                         <div style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
// // //                             <MapPin size={isMapFullscreen ? 20 : 16} color="var(--mlab-blue)" />
// // //                             <h2 style={{ margin: 0, fontFamily: 'var(--font-heading)', fontSize: isMapFullscreen ? '1.2rem' : '0.9rem', fontWeight: 700, color: 'var(--mlab-blue)', textTransform: 'uppercase', letterSpacing: '0.05em' }}>
// // //                                 Global Applicant Geo-Concentration {isMapFullscreen ? "(Full Screen View)" : ""}
// // //                             </h2>
// // //                         </div>

// // //                         {isMapFullscreen && (
// // //                             <button
// // //                                 onClick={() => setIsMapFullscreen(false)}
// // //                                 style={{
// // //                                     background: 'var(--mlab-red)', color: 'white', border: 'none',
// // //                                     padding: '8px 16px', cursor: 'pointer', display: 'flex',
// // //                                     alignItems: 'center', gap: '8px', fontWeight: 700,
// // //                                     fontFamily: 'var(--font-heading)', textTransform: 'uppercase',
// // //                                     borderRadius: 0, boxShadow: '0 2px 8px rgba(239,68,68,0.3)'
// // //                                 }}
// // //                             >
// // //                                 <Minimize size={16} /> Exit Full Screen
// // //                             </button>
// // //                         )}
// // //                     </div>

// // //                     <div style={{ height: isMapFullscreen ? '100%' : '350px', width: '100%', position: 'relative', flex: isMapFullscreen ? 1 : 'none' }}>

// // //                         {/* Inline Maximize Button for standard view */}
// // //                         {!isMapFullscreen && (
// // //                             <button
// // //                                 onClick={() => setIsMapFullscreen(true)}
// // //                                 style={{
// // //                                     position: 'absolute', top: '10px', right: '10px', zIndex: 1000,
// // //                                     background: 'var(--mlab-white)', border: '2px solid var(--mlab-blue)',
// // //                                     padding: '6px', cursor: 'pointer', display: 'flex', alignItems: 'center',
// // //                                     justifyContent: 'center', color: 'var(--mlab-blue)', borderRadius: 0
// // //                                 }}
// // //                                 title="View Full Screen"
// // //                             >
// // //                                 <Maximize size={16} />
// // //                             </button>
// // //                         )}

// // //                         <MapContainer
// // //                             key={isMapFullscreen ? "fullscreen-dashboard-map" : "inline-dashboard-map"}
// // //                             center={[-28.4793, 24.6727]}
// // //                             zoom={isMapFullscreen ? 6 : 5}
// // //                             style={{ height: '100%', width: '100%', zIndex: 1 }}
// // //                             zoomControl={false}
// // //                         >
// // //                             <TileLayer
// // //                                 url="https://{s}.basemaps.cartocdn.com/light_all/{z}/{x}/{y}{r}.png"
// // //                                 attribution='&copy; <a href="https://carto.com/">CartoDB</a>'
// // //                             />
// // //                             {isMapFullscreen && <ZoomControl position="bottomleft" />}

// // //                             {locationStats.map((loc, i) => (
// // //                                 <CircleMarker
// // //                                     key={i}
// // //                                     center={[loc.lat, loc.lng]}
// // //                                     radius={Math.max(8, Math.min(30, loc.count * 1.5))}
// // //                                     fillColor="var(--mlab-green)"
// // //                                     color="var(--mlab-green-dark)"
// // //                                     weight={1}
// // //                                     opacity={0.8}
// // //                                     fillOpacity={0.6}
// // //                                 >
// // //                                     <LeafletTooltip>
// // //                                         <div style={{ fontFamily: 'var(--font-body)', fontSize: '0.8rem' }}>
// // //                                             <strong>{loc.name}</strong><br />
// // //                                             {loc.count} Profile{loc.count !== 1 ? 's' : ''}
// // //                                         </div>
// // //                                     </LeafletTooltip>
// // //                                 </CircleMarker>
// // //                             ))}
// // //                         </MapContainer>
// // //                     </div>
// // //                 </div>

// // //                 {/* Right Side: Concentration List */}
// // //                 <div style={{
// // //                     border: '2px solid var(--mlab-border)',
// // //                     borderRadius: 0, backgroundColor: 'var(--mlab-white)', display: 'flex', flexDirection: 'column',
// // //                     height: '400px'
// // //                 }}>
// // //                     <div style={{
// // //                         borderBottom: '1px solid var(--mlab-border)',
// // //                         background: 'var(--mlab-bg)', padding: '1rem', display: 'flex', alignItems: 'center', gap: '8px'
// // //                     }}>
// // //                         <BarChart2 size={16} color="var(--mlab-blue)" />
// // //                         <h2 style={{ margin: 0, fontFamily: 'var(--font-heading)', fontSize: '0.9rem', fontWeight: 700, color: 'var(--mlab-blue)', textTransform: 'uppercase', letterSpacing: '0.05em' }}>
// // //                             Top Active Hubs
// // //                         </h2>
// // //                     </div>
// // //                     <div className="animate-fade-in" style={{ display: 'flex', flexDirection: 'column', gap: '8px', padding: '1rem 1.5rem', background: 'var(--mlab-white)', overflowY: 'auto' }}>
// // //                         {locationStats.length > 0 ? locationStats.map((loc, idx) => {
// // //                             const pct = uniqueActiveLearners.length > 0 ? Math.round((loc.count / uniqueActiveLearners.length) * 100) : 0;
// // //                             return (
// // //                                 <div key={idx} style={{
// // //                                     display: 'grid', gridTemplateColumns: '1fr', gap: '8px',
// // //                                     padding: '10px 16px', background: 'var(--mlab-bg)',
// // //                                     border: '1px solid var(--mlab-border)', borderLeft: '4px solid var(--mlab-green)'
// // //                                 }}>
// // //                                     <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
// // //                                         <span style={{ fontSize: '0.8rem', fontWeight: 700, color: 'var(--mlab-midnight)', display: 'flex', alignItems: 'center', gap: '6px' }}>
// // //                                             <MapPin size={12} color="var(--mlab-green)" /> {loc.name}
// // //                                         </span>
// // //                                         <span style={{ fontSize: '0.75rem', color: 'var(--mlab-grey)', fontWeight: 600 }}>{loc.count} profiles ({pct}%)</span>
// // //                                     </div>
// // //                                     <div style={{ width: '100%', background: '#e2e8f0', height: '6px', overflow: 'hidden' }}>
// // //                                         <div style={{ width: `${pct}%`, background: 'var(--mlab-green)', height: '100%', transition: 'width 0.5s ease' }} />
// // //                                     </div>
// // //                                 </div>
// // //                             );
// // //                         }) : (
// // //                             <div style={{ textAlign: 'center', padding: '1rem', color: 'var(--mlab-grey)', fontSize: '0.85rem', fontStyle: 'italic' }}>
// // //                                 No geographic data mapped yet.
// // //                             </div>
// // //                         )}
// // //                     </div>
// // //                 </div>
// // //             </div>

// // //             {/* ── CHARTS ── */}
// // //             <h3 style={{ fontSize: '0.9rem', color: 'var(--mlab-grey)', textTransform: 'uppercase', letterSpacing: '0.05em', margin: '0 0 1rem 4px' }}>Performance Analytics</h3>
// // //             <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(450px, 1fr))', gap: '1.5rem' }}>

// // //                 {/* Formative Assessment Health */}
// // //                 <div className="wm-card">
// // //                     <div className="wm-card__header">
// // //                         <h3 className="wm-card__name" style={{ fontSize: '0.9rem' }}>Formative Assessment Health</h3>
// // //                     </div>
// // //                     <div style={{ padding: '1rem 1.1rem', height: '320px' }}>
// // //                         <ResponsiveContainer width="100%" height="100%">
// // //                             <BarChart data={assessmentData} margin={{ top: 5, right: 30, left: -20, bottom: 5 }}>
// // //                                 <CartesianGrid strokeDasharray="3 3" vertical={false} stroke="var(--mlab-border)" />
// // //                                 <XAxis dataKey="name" tick={{ fontSize: 12, fill: 'var(--mlab-grey)', fontFamily: 'var(--font-body)' }} axisLine={false} tickLine={false} />
// // //                                 <YAxis tick={{ fontSize: 12, fill: 'var(--mlab-grey)', fontFamily: 'var(--font-body)' }} axisLine={false} tickLine={false} />
// // //                                 <RechartsTooltip cursor={{ fill: 'var(--mlab-bg)' }} contentStyle={tooltipStyle} />
// // //                                 <Legend verticalAlign="top" height={36} iconType="circle" wrapperStyle={{ fontSize: '12px', fontFamily: 'var(--font-body)' }} />
// // //                                 <Bar dataKey="Competent" stackId="a" fill="var(--mlab-green)" radius={[0, 0, 4, 4]} />
// // //                                 <Bar dataKey="InProgress" stackId="a" fill="var(--mlab-blue)" name="In Progress" />
// // //                                 <Bar dataKey="NYC" stackId="a" fill="var(--mlab-red)" name="Not Yet Competent" radius={[4, 4, 0, 0]} />
// // //                             </BarChart>
// // //                         </ResponsiveContainer>
// // //                     </div>
// // //                 </div>

// // //                 {/* Cohort Lifecycle */}
// // //                 <div className="wm-card">
// // //                     <div className="wm-card__header">
// // //                         <h3 className="wm-card__name" style={{ fontSize: '0.9rem' }}>Cohort Lifecycle</h3>
// // //                     </div>
// // //                     <div style={{ padding: '1rem 1.1rem', height: '320px' }}>
// // //                         {cohortLifecycleData.length === 0 ? (
// // //                             <div style={{ height: '100%', display: 'flex', alignItems: 'center', justifyContent: 'center', color: 'var(--mlab-grey-light)', fontStyle: 'italic', fontSize: '0.85rem' }}>
// // //                                 No active cohorts found.
// // //                             </div>
// // //                         ) : (
// // //                             <ResponsiveContainer width="100%" height="100%">
// // //                                 <PieChart>
// // //                                     <Pie data={cohortLifecycleData} cx="50%" cy="45%" innerRadius={70} outerRadius={100} paddingAngle={2} dataKey="value">
// // //                                         {cohortLifecycleData.map((entry, index) => (
// // //                                             <Cell key={`cell-${index}`} fill={entry.color} />
// // //                                         ))}
// // //                                     </Pie>
// // //                                     <RechartsTooltip contentStyle={tooltipStyle} />
// // //                                     <Legend verticalAlign="bottom" height={36} iconType="circle" wrapperStyle={{ fontFamily: 'var(--font-body)' }} />
// // //                                 </PieChart>
// // //                             </ResponsiveContainer>
// // //                         )}
// // //                     </div>
// // //                 </div>

// // //                 {/* Certification Status */}
// // //                 <div className="wm-card">
// // //                     <div className="wm-card__header">
// // //                         <h3 className="wm-card__name" style={{ fontSize: '0.9rem' }}>Certification Status</h3>
// // //                     </div>
// // //                     <div style={{ padding: '1rem 1.1rem', height: '320px' }}>
// // //                         {totalEnrollments === 0 ? (
// // //                             <div style={{ height: '100%', display: 'flex', alignItems: 'center', justifyContent: 'center', color: 'var(--mlab-grey-light)', fontStyle: 'italic', fontSize: '0.85rem' }}>
// // //                                 No enrollments to certify yet.
// // //                             </div>
// // //                         ) : (
// // //                             <ResponsiveContainer width="100%" height="100%">
// // //                                 <PieChart>
// // //                                     <Pie data={web3Data} cx="50%" cy="45%" innerRadius={70} outerRadius={100} paddingAngle={2} dataKey="value">
// // //                                         {web3Data.map((entry, index) => (
// // //                                             <Cell key={`cell-${index}`} fill={entry.color} />
// // //                                         ))}
// // //                                     </Pie>
// // //                                     <RechartsTooltip contentStyle={tooltipStyle} />
// // //                                     <Legend verticalAlign="bottom" height={36} iconType="circle" wrapperStyle={{ fontFamily: 'var(--font-body)' }} />
// // //                                 </PieChart>
// // //                             </ResponsiveContainer>
// // //                         )}
// // //                     </div>
// // //                 </div>

// // //             </div>
// // //         </div>
// // //     );
// // // };


// // // // // src/components/views/DashboardOverview/DashboardOverview.tsx

// // // // import React, { useMemo, useState, useEffect } from 'react';
// // // // import { useNavigate } from 'react-router-dom';
// // // // import { LayoutDashboard } from 'lucide-react';
// // // // import {
// // // //     BarChart, Bar, XAxis, YAxis, CartesianGrid, Tooltip as RechartsTooltip, ResponsiveContainer,
// // // //     PieChart, Pie, Cell, Legend
// // // // } from 'recharts';
// // // // import { collection, query, where, getDocs } from 'firebase/firestore';
// // // // import { db } from '../../../lib/firebase';
// // // // import { useStore } from '../../../store/useStore';
// // // // import { ModuleProgressCard } from '../../common/ModuleProgressCard/ModuleProgressCard';
// // // // import './DashboardOverview.css';

// // // // export const DashboardOverview: React.FC = () => {
// // // //     // 1. Destructure fetch actions to guarantee data loads on direct navigation
// // // //     const { learners, cohorts, programmes, settings, fetchLearners, fetchCohorts, fetchProgrammes } = useStore();
// // // //     const navigate = useNavigate();

// // // //     const [totalSubmissions, setTotalSubmissions] = useState(0);
// // // //     const [pendingAppealsCount, setPendingAppealsCount] = useState(0);
// // // //     const [pendingGradingCount, setPendingGradingCount] = useState(0);
// // // //     const [liveClassesCount, setLiveClassesCount] = useState(0);

// // // //     // ─── INITIALIZE GLOBAL STORE DATA ───
// // // //     useEffect(() => {
// // // //         if (learners.length === 0 && fetchLearners) fetchLearners();
// // // //         if (cohorts.length === 0 && fetchCohorts) fetchCohorts();
// // // //         if (programmes.length === 0 && fetchProgrammes) fetchProgrammes();
// // // //     }, []);

// // // //     // ─── FETCH LIVE ACTIONABLE METRICS ───
// // // //     useEffect(() => {
// // // //         const fetchLiveMetrics = async () => {
// // // //             try {
// // // //                 // 0. Fetch Total Submissions for an accurate denominator
// // // //                 const subSnap = await getDocs(collection(db, 'learner_submissions'));
// // // //                 setTotalSubmissions(subSnap.size);

// // // //                 // 1. Fetch Appeals
// // // //                 const appealsSnap = await getDocs(query(collection(db, 'learner_submissions'), where('status', '==', 'appealed')));
// // // //                 setPendingAppealsCount(appealsSnap.size);

// // // //                 // 2. Fetch Pending Grading (Assessments submitted but not yet graded)
// // // //                 const gradingSnap = await getDocs(query(collection(db, 'learner_submissions'), where('status', '==', 'submitted')));
// // // //                 setPendingGradingCount(gradingSnap.size);

// // // //                 // 3. Fetch Live Kiosk Sessions for Today
// // // //                 const todayStr = new Date().toISOString().split('T')[0];
// // // //                 const liveSnap = await getDocs(query(
// // // //                     collection(db, 'kiosk_sessions'),
// // // //                     where('date', '==', todayStr),
// // // //                     where('status', '==', 'active')
// // // //                 ));
// // // //                 setLiveClassesCount(liveSnap.size);
// // // //             } catch (err) {
// // // //                 console.error("Failed to fetch live admin metrics:", err);
// // // //             }
// // // //         };
// // // //         fetchLiveMetrics();
// // // //     }, []);

// // // //     // ─── CORE ACADEMIC KPIs ───
// // // //     const activeLearners = learners.filter(l => !l.isArchived);
// // // //     const totalEnrollments = activeLearners.length;
// // // //     const securedCertificates = activeLearners.filter(l => l.isBlockchainVerified).length;
// // // //     const eisaReadyCount = activeLearners.filter(l => l.eisaAdmission).length;

// // // //     // ─── SYSTEM THROUGHPUT ───
// // // //     const activeProgrammesCount = programmes.filter(p => !p.isArchived).length;

// // // //     const today = new Date();
// // // //     today.setHours(0, 0, 0, 0);

// // // //     let upcomingCohorts = 0;
// // // //     let ongoingCohorts = 0;
// // // //     let concludedCohorts = 0;

// // // //     cohorts.filter(c => !c.isArchived).forEach(c => {
// // // //         const startDate = new Date(c.startDate);
// // // //         const endDate = new Date(c.endDate);
// // // //         if (startDate > today) upcomingCohorts++;
// // // //         else if (endDate < today) concludedCohorts++;
// // // //         else ongoingCohorts++;
// // // //     });

// // // //     const activeCampusIds = new Set(cohorts.filter(c => !c.isArchived).map(c => c.campusId).filter(Boolean));
// // // //     const activeCampusesCount = activeCampusIds.size;

// // // //     // ─── AT-RISK & QA INTELLIGENCE ───
// // // //     const atRiskLearnersCount = useMemo(() => {
// // // //         let count = 0;
// // // //         activeLearners.forEach(l => {
// // // //             if (l.eisaAdmission) return;
// // // //             let hasNYC = false;
// // // //             const checkNYC = (mod: any) => {
// // // //                 const s = mod.status?.toLowerCase();
// // // //                 if (s === 'not yet competent' || s === 'nyc' || s === 'fail') hasNYC = true;
// // // //             };
// // // //             l.knowledgeModules?.forEach(checkNYC);
// // // //             l.practicalModules?.forEach(checkNYC);
// // // //             l.workExperienceModules?.forEach(checkNYC);

// // // //             let isOverdue = false;
// // // //             if (l.trainingEndDate) {
// // // //                 const parts = l.trainingEndDate.split('-');
// // // //                 if (parts.length === 3) {
// // // //                     const isYearFirst = parts[0].length === 4;
// // // //                     const endDate = isYearFirst
// // // //                         ? new Date(Number(parts[0]), Number(parts[1]) - 1, Number(parts[2]))
// // // //                         : new Date(Number(parts[2]), Number(parts[1]) - 1, Number(parts[0]));
// // // //                     if (endDate < today) isOverdue = true;
// // // //                 }
// // // //             }
// // // //             if (hasNYC || isOverdue) count++;
// // // //         });
// // // //         return count;
// // // //     }, [activeLearners, today]);

// // // //     // ─── CHART DATA PREPARATION ───
// // // //     const campusData = useMemo(() => {
// // // //         if (!settings?.campuses || settings.campuses.length === 0) return [];
// // // //         const counts: Record<string, number> = {};
// // // //         settings.campuses.forEach(c => { counts[c.id] = 0; });
// // // //         activeLearners.forEach(learner => {
// // // //             const cohort = cohorts.find(c => c.id === learner.cohortId);
// // // //             const campusId = learner.campusId || cohort?.campusId;
// // // //             if (campusId && counts[campusId] !== undefined) {
// // // //                 counts[campusId] += 1;
// // // //             } else {
// // // //                 const defaultCampus = settings.campuses.find(c => c.isDefault);
// // // //                 if (defaultCampus) counts[defaultCampus.id] += 1;
// // // //             }
// // // //         });
// // // //         return settings.campuses.map(c => ({
// // // //             name: c.name.replace('Campus', '').replace('Hub', '').trim(),
// // // //             learners: counts[c.id]
// // // //         })).filter(c => c.learners > 0);
// // // //     }, [activeLearners, cohorts, settings]);

// // // //     const assessmentData = useMemo(() => {
// // // //         const stats = {
// // // //             Knowledge: { Competent: 0, NYC: 0, InProgress: 0 },
// // // //             Practical: { Competent: 0, NYC: 0, InProgress: 0 },
// // // //             Workplace: { Competent: 0, NYC: 0, InProgress: 0 }
// // // //         };
// // // //         const categorize = (status: string, category: 'Knowledge' | 'Practical' | 'Workplace') => {
// // // //             const s = status?.toLowerCase() || '';
// // // //             if (s === 'competent' || s === 'c' || s === 'pass') stats[category].Competent += 1;
// // // //             else if (s === 'not yet competent' || s === 'nyc' || s === 'fail') stats[category].NYC += 1;
// // // //             else stats[category].InProgress += 1;
// // // //         };
// // // //         activeLearners.forEach(l => {
// // // //             l.knowledgeModules?.forEach(m => categorize(m.status, 'Knowledge'));
// // // //             l.practicalModules?.forEach(m => categorize(m.status, 'Practical'));
// // // //             l.workExperienceModules?.forEach(m => categorize(m.status, 'Workplace'));
// // // //         });
// // // //         return [
// // // //             { name: 'Knowledge', ...stats.Knowledge },
// // // //             { name: 'Practical', ...stats.Practical },
// // // //             { name: 'Workplace', ...stats.Workplace }
// // // //         ];
// // // //     }, [activeLearners]);

// // // //     const cohortLifecycleData = [
// // // //         { name: 'Ongoing Classes', value: ongoingCohorts, color: 'var(--mlab-blue)' },
// // // //         { name: 'Concluded Classes', value: concludedCohorts, color: 'var(--mlab-green)' },
// // // //         { name: 'Upcoming Classes', value: upcomingCohorts, color: '#8b5cf6' }
// // // //     ].filter(d => d.value > 0);

// // // //     const web3Data = [
// // // //         { name: 'Secured on Blockchain', value: securedCertificates, color: 'var(--mlab-green)' },
// // // //         { name: 'Pending Mint', value: totalEnrollments - securedCertificates, color: '#f59e0b' }
// // // //     ].filter(d => d.value > 0);

// // // //     const tooltipStyle = {
// // // //         borderRadius: '8px',
// // // //         border: '1px solid var(--mlab-border)',
// // // //         boxShadow: '0 10px 15px -3px rgba(0,0,0,0.1)',
// // // //         fontFamily: 'var(--font-body)',
// // // //         fontSize: '0.82rem',
// // // //     };

// // // //     return (
// // // //         <div className="wm-root animate-fade-in" style={{ paddingBottom: '2rem' }}>

// // // //             {/* ── PAGE HEADER ── */}
// // // //             <div className="wm-page-header">
// // // //                 <div className="wm-page-header__left">
// // // //                     <div className="wm-page-header__icon"><LayoutDashboard size={22} /></div>
// // // //                     <div>
// // // //                         <h1 className="wm-page-header__title">System Overview</h1>
// // // //                         <p className="wm-page-header__desc">High-level insights into academic performance, enrollments, and real-time operations.</p>
// // // //                     </div>
// // // //                 </div>
// // // //             </div>

// // // //             {/* ── ACTION REQUIRED (URGENT KPIs) ── */}
// // // //             <h3 style={{ fontSize: '0.9rem', color: 'var(--mlab-grey)', textTransform: 'uppercase', letterSpacing: '0.05em', margin: '0 0 1rem 4px' }}>Action & Operations</h3>
// // // //             <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(280px, 1fr))', gap: '1.5rem', marginBottom: '2rem' }}>
// // // //                 <ModuleProgressCard
// // // //                     type="Pending Marking"
// // // //                     data={{ total: totalSubmissions > 0 ? totalSubmissions : 1, logged: pendingGradingCount }}
// // // //                 // onClick={() => navigate('/admin?tab=assessments')}
// // // //                 />
// // // //                 <ModuleProgressCard
// // // //                     type="Active Appeals"
// // // //                     data={{ total: totalSubmissions > 0 ? totalSubmissions : 1, logged: pendingAppealsCount }}
// // // //                 // onClick={() => navigate('/admin?tab=assessments')}
// // // //                 />
// // // //                 <ModuleProgressCard
// // // //                     type="Live Classes"
// // // //                     data={{ total: ongoingCohorts > 0 ? ongoingCohorts : 1, logged: liveClassesCount }}
// // // //                     onClick={() => navigate('/admin?tab=attendance')}
// // // //                 />
// // // //             </div>

// // // //             {/* ── SYSTEM THROUGHPUT ── */}
// // // //             <h3 style={{ fontSize: '0.9rem', color: 'var(--mlab-grey)', textTransform: 'uppercase', letterSpacing: '0.05em', margin: '0 0 1rem 4px' }}>Capacity & Throughput</h3>
// // // //             <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(280px, 1fr))', gap: '1.5rem', marginBottom: '2rem' }}>
// // // //                 <ModuleProgressCard
// // // //                     type="Active Qualifications"
// // // //                     data={{ total: programmes.length > 0 ? programmes.length : 1, logged: activeProgrammesCount }}
// // // //                 />
// // // //                 <ModuleProgressCard
// // // //                     type="Active Cohorts"
// // // //                     data={{ total: cohorts.length > 0 ? cohorts.length : 1, logged: ongoingCohorts }}
// // // //                 />
// // // //                 <ModuleProgressCard
// // // //                     type="Active Learners"
// // // //                     data={{ total: learners.length > 0 ? learners.length : 1, logged: totalEnrollments }}
// // // //                 />
// // // //                 <ModuleProgressCard
// // // //                     type="Active Campuses"
// // // //                     data={{ total: settings?.campuses?.length || activeCampusesCount || 1, logged: activeCampusesCount }}
// // // //                 />
// // // //             </div>

// // // //             {/* ── ACADEMIC QA & BLOCKCHAIN ── */}
// // // //             <h3 style={{ fontSize: '0.9rem', color: 'var(--mlab-grey)', textTransform: 'uppercase', letterSpacing: '0.05em', margin: '0 0 1rem 4px' }}>Quality Assurance & Certification</h3>
// // // //             <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(280px, 1fr))', gap: '1.5rem', marginBottom: '2rem' }}>
// // // //                 <ModuleProgressCard
// // // //                     type="EISA Readiness"
// // // //                     data={{ total: totalEnrollments > 0 ? totalEnrollments : 1, logged: eisaReadyCount }}
// // // //                 />
// // // //                 <ModuleProgressCard
// // // //                     type="At-Risk Analytics"
// // // //                     data={{ total: totalEnrollments > 0 ? totalEnrollments : 1, logged: atRiskLearnersCount }}
// // // //                 />
// // // //                 <ModuleProgressCard
// // // //                     type="Web3 Certificates"
// // // //                     data={{ total: totalEnrollments > 0 ? totalEnrollments : 1, logged: securedCertificates }}
// // // //                 />
// // // //             </div>

// // // //             {/* ── CHARTS ── */}
// // // //             <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(450px, 1fr))', gap: '1.5rem' }}>

// // // //                 {/* Formative Assessment Health */}
// // // //                 <div className="wm-card">
// // // //                     <div className="wm-card__header">
// // // //                         <h3 className="wm-card__name" style={{ fontSize: '0.9rem' }}>Formative Assessment Health</h3>
// // // //                     </div>
// // // //                     <div style={{ padding: '1rem 1.1rem', height: '320px' }}>
// // // //                         <ResponsiveContainer width="100%" height="100%">
// // // //                             <BarChart data={assessmentData} margin={{ top: 5, right: 30, left: -20, bottom: 5 }}>
// // // //                                 <CartesianGrid strokeDasharray="3 3" vertical={false} stroke="var(--mlab-border)" />
// // // //                                 <XAxis dataKey="name" tick={{ fontSize: 12, fill: 'var(--mlab-grey)', fontFamily: 'var(--font-body)' }} axisLine={false} tickLine={false} />
// // // //                                 <YAxis tick={{ fontSize: 12, fill: 'var(--mlab-grey)', fontFamily: 'var(--font-body)' }} axisLine={false} tickLine={false} />
// // // //                                 <RechartsTooltip cursor={{ fill: 'var(--mlab-bg)' }} contentStyle={tooltipStyle} />
// // // //                                 <Legend verticalAlign="top" height={36} iconType="circle" wrapperStyle={{ fontSize: '12px', fontFamily: 'var(--font-body)' }} />
// // // //                                 <Bar dataKey="Competent" stackId="a" fill="var(--mlab-green)" radius={[0, 0, 4, 4]} />
// // // //                                 <Bar dataKey="InProgress" stackId="a" fill="var(--mlab-blue)" name="In Progress" />
// // // //                                 <Bar dataKey="NYC" stackId="a" fill="var(--mlab-red)" name="Not Yet Competent" radius={[4, 4, 0, 0]} />
// // // //                             </BarChart>
// // // //                         </ResponsiveContainer>
// // // //                     </div>
// // // //                 </div>

// // // //                 {/* Enrollments by Location */}
// // // //                 <div className="wm-card">
// // // //                     <div className="wm-card__header">
// // // //                         <h3 className="wm-card__name" style={{ fontSize: '0.9rem' }}>Enrollments by Location</h3>
// // // //                     </div>
// // // //                     <div style={{ padding: '1rem 1.1rem', height: '320px' }}>
// // // //                         {campusData.length === 0 ? (
// // // //                             <div style={{ height: '100%', display: 'flex', alignItems: 'center', justifyContent: 'center', color: 'var(--mlab-grey-light)', fontStyle: 'italic', fontSize: '0.85rem' }}>
// // // //                                 No active enrollments assigned to campuses.
// // // //                             </div>
// // // //                         ) : (
// // // //                             <ResponsiveContainer width="100%" height="100%">
// // // //                                 <BarChart data={campusData} margin={{ top: 5, right: 30, left: -20, bottom: 5 }}>
// // // //                                     <CartesianGrid strokeDasharray="3 3" vertical={false} stroke="var(--mlab-border)" />
// // // //                                     <XAxis dataKey="name" tick={{ fontSize: 12, fill: 'var(--mlab-grey)', fontFamily: 'var(--font-body)' }} axisLine={false} tickLine={false} />
// // // //                                     <YAxis tick={{ fontSize: 12, fill: 'var(--mlab-grey)', fontFamily: 'var(--font-body)' }} axisLine={false} tickLine={false} />
// // // //                                     <RechartsTooltip cursor={{ fill: 'var(--mlab-bg)' }} contentStyle={tooltipStyle} />
// // // //                                     <Bar dataKey="learners" fill="#8b5cf6" radius={[4, 4, 0, 0]} maxBarSize={50} name="Active Learners" />
// // // //                                 </BarChart>
// // // //                             </ResponsiveContainer>
// // // //                         )}
// // // //                     </div>
// // // //                 </div>

// // // //                 {/* Cohort Lifecycle */}
// // // //                 <div className="wm-card">
// // // //                     <div className="wm-card__header">
// // // //                         <h3 className="wm-card__name" style={{ fontSize: '0.9rem' }}>Cohort Lifecycle</h3>
// // // //                     </div>
// // // //                     <div style={{ padding: '1rem 1.1rem', height: '320px' }}>
// // // //                         {cohortLifecycleData.length === 0 ? (
// // // //                             <div style={{ height: '100%', display: 'flex', alignItems: 'center', justifyContent: 'center', color: 'var(--mlab-grey-light)', fontStyle: 'italic', fontSize: '0.85rem' }}>
// // // //                                 No active cohorts found.
// // // //                             </div>
// // // //                         ) : (
// // // //                             <ResponsiveContainer width="100%" height="100%">
// // // //                                 <PieChart>
// // // //                                     <Pie data={cohortLifecycleData} cx="50%" cy="45%" innerRadius={70} outerRadius={100} paddingAngle={2} dataKey="value">
// // // //                                         {cohortLifecycleData.map((entry, index) => (
// // // //                                             <Cell key={`cell-${index}`} fill={entry.color} />
// // // //                                         ))}
// // // //                                     </Pie>
// // // //                                     <RechartsTooltip contentStyle={tooltipStyle} />
// // // //                                     <Legend verticalAlign="bottom" height={36} iconType="circle" wrapperStyle={{ fontFamily: 'var(--font-body)' }} />
// // // //                                 </PieChart>
// // // //                             </ResponsiveContainer>
// // // //                         )}
// // // //                     </div>
// // // //                 </div>

// // // //                 {/* Certification Status */}
// // // //                 <div className="wm-card">
// // // //                     <div className="wm-card__header">
// // // //                         <h3 className="wm-card__name" style={{ fontSize: '0.9rem' }}>Certification Status</h3>
// // // //                     </div>
// // // //                     <div style={{ padding: '1rem 1.1rem', height: '320px' }}>
// // // //                         {totalEnrollments === 0 ? (
// // // //                             <div style={{ height: '100%', display: 'flex', alignItems: 'center', justifyContent: 'center', color: 'var(--mlab-grey-light)', fontStyle: 'italic', fontSize: '0.85rem' }}>
// // // //                                 No enrollments to certify yet.
// // // //                             </div>
// // // //                         ) : (
// // // //                             <ResponsiveContainer width="100%" height="100%">
// // // //                                 <PieChart>
// // // //                                     <Pie data={web3Data} cx="50%" cy="45%" innerRadius={70} outerRadius={100} paddingAngle={2} dataKey="value">
// // // //                                         {web3Data.map((entry, index) => (
// // // //                                             <Cell key={`cell-${index}`} fill={entry.color} />
// // // //                                         ))}
// // // //                                     </Pie>
// // // //                                     <RechartsTooltip contentStyle={tooltipStyle} />
// // // //                                     <Legend verticalAlign="bottom" height={36} iconType="circle" wrapperStyle={{ fontFamily: 'var(--font-body)' }} />
// // // //                                 </PieChart>
// // // //                             </ResponsiveContainer>
// // // //                         )}
// // // //                     </div>
// // // //                 </div>

// // // //             </div>
// // // //         </div>
// // // //     );
// // // // };


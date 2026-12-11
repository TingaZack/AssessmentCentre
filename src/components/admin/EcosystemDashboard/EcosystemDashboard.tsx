// src/components/AdminPortal/EcosystemDashboard/EcosystemDashboard.tsx

import React, { useState, useEffect, useMemo } from 'react';
import { createPortal } from 'react-dom';
import {
    Calendar, Users, Search, PlusCircle, QrCode,
    Settings, CheckCircle, Globe, Database, Copy, TrendingUp, Activity, Target, X, Save, Trash2, Archive, BarChart2, PieChart, Link2, Download, CheckSquare, Square, MapPin
} from 'lucide-react';
import Loader from '../../../components/common/Loader/Loader';
import { useToast, ToastContainer } from '../../../components/common/Toast/Toast';
import { useStore } from '../../../store/useStore';
import * as XLSX from 'xlsx';

import { EventBuilderModal } from './EventBuilderModal';
import type { EcosystemEvent, EcosystemTarget } from '../../../types/ecosystem.types';
import { useNavigate } from 'react-router-dom';
import moment from 'moment';
import { StatusModal } from '../../common/StatusModal/StatusModal';
import { useStickyDockOffset } from '../../../hooks/useStickyDockOffset';

import '../../views/DashboardOverview/DashboardOverview.css';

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

const EcosystemStatCard: React.FC<{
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

const getEventDaysCount = (startIso: string, endIso?: string) => {
    if (!startIso) return 1;
    const start = new Date(startIso);
    const end = endIso ? new Date(endIso) : start;
    start.setHours(0, 0, 0, 0);
    end.setHours(0, 0, 0, 0);
    return Math.max(1, Math.round((end.getTime() - start.getTime()) / (1000 * 60 * 60 * 24)) + 1);
};

const formatEventDuration = (startIso: string, endIso?: string) => {
    if (!startIso) return "Date TBD";
    const start = new Date(startIso);
    const end = endIso ? new Date(endIso) : start;
    const diffDays = getEventDaysCount(startIso, endIso);
    const startStr = start.toLocaleDateString('en-ZA', { day: 'numeric', month: 'short', year: 'numeric' });
    if (diffDays <= 1) return startStr;
    if (start.getMonth() === end.getMonth() && start.getFullYear() === end.getFullYear()) {
        const monthYear = start.toLocaleDateString('en-ZA', { month: 'short', year: 'numeric' });
        return `${start.getDate()} – ${end.getDate()} ${monthYear} (${diffDays} Days)`;
    }
    const endStr = end.toLocaleDateString('en-ZA', { day: 'numeric', month: 'short', year: 'numeric' });
    return `${startStr} – ${endStr} (${diffDays} Days)`;
};

const CHART_COLORS = ['#073f4e', '#94c73d', '#8b5cf6', '#f59e0b', '#dc2626', '#0284c7', '#5f7a85'];

// ═════════════════════════════════════════════════════════════════════════════
// TARGET ANALYTICS MODAL
// ═════════════════════════════════════════════════════════════════════════════
const TargetAnalyticsModal = ({ target, events, guests, checkins, onClose }: any) => {
    const { settings } = useStore();
    const toast = useToast();

    const targetEvents = useMemo(() => {
        const kpiStart = moment(target.startDate).startOf('day');
        const kpiEnd = moment(target.endDate).endOf('day');
        const isStrictMode = target.linkedEvents?.length > 0 || events.some((ev: any) => ev.linkedTargets?.includes(target.id));

        return events.filter((e: any) => {
            if (isStrictMode) return target.linkedEvents?.includes(e.id) || e.linkedTargets?.includes(target.id);
            const hasNoLinks = !e.linkedTargets || e.linkedTargets.length === 0;
            return hasNoLinks && e.date && moment(e.date).isBetween(kpiStart, kpiEnd, 'day', '[]');
        });
    }, [target, events]);

    const targetEventIds = useMemo(() => targetEvents.map((e: any) => e.id), [targetEvents]);

    const validCheckins = useMemo(() => {
        return checkins.filter((c: any) => targetEventIds.includes(c.eventId));
    }, [checkins, targetEventIds]);

    const validGuests = useMemo(() => {
        const emailsWithValidCheckins = new Set(validCheckins.map((c: any) => c.guestEmail?.toLowerCase()));

        return guests.filter((g: any) => {
            if (emailsWithValidCheckins.has(g.email?.toLowerCase())) return true;
            const kpiStart = moment(target.startDate).startOf('day');
            const kpiEnd = moment(target.endDate).endOf('day');

            const lastSeen = moment(g.lastSeenAt);
            if (lastSeen.isValid() && lastSeen.isBetween(kpiStart, kpiEnd, 'day', '[]')) return true;

            const createdAt = moment(g.createdAt);
            if (createdAt.isValid() && createdAt.isBetween(kpiStart, kpiEnd, 'day', '[]')) return true;

            return false;
        });
    }, [guests, validCheckins, target]);

    const masterFieldDictionary = useMemo(() => {
        const dict: Record<string, string> = {
            'gender': 'Gender',
            'sex': 'Gender',
            'race': 'Race',
            'equity': 'Race',
            'ethnicity': 'Race',
            'disability': 'Disability',
            'disabilities': 'Disability'
        };

        const globalDemos = (settings as any)?.globalDemographicFields || ["gender", "race", "disability"];
        globalDemos.forEach((f: string) => {
            const squashedKey = f.toLowerCase().trim().replace(/[^a-z0-9]/g, '');
            if (!dict[squashedKey]) {
                dict[squashedKey] = f.replace(/_/g, ' ').replace(/\b\w/g, l => l.toUpperCase());
            }
        });

        events.forEach((e: any) => {
            if (e.guestFormBlueprint) {
                e.guestFormBlueprint.forEach((f: any) => {
                    if (f.id && f.label) {
                        dict[f.id] = f.label.trim();
                        const squashed = f.label.toLowerCase().trim().replace(/[^a-z0-9]/g, '');
                        dict[squashed] = f.label.trim();
                    }
                });
            }
        });

        return dict;
    }, [events, settings]);

    const availableFields = useMemo(() => {
        const labels = new Set<string>();

        const globalDemos = (settings as any)?.globalDemographicFields || ["gender", "race", "disability"];
        globalDemos.forEach((f: string) => {
            const squashed = f.toLowerCase().trim().replace(/[^a-z0-9]/g, '');
            labels.add(masterFieldDictionary[squashed] || f);
        });

        targetEvents.forEach((event: any) => {
            if (event.guestFormBlueprint) {
                event.guestFormBlueprint.forEach((field: any) => {
                    if (field.label) labels.add(field.label.trim());
                });
            }
        });

        validCheckins.forEach((c: any) => {
            if (c.responses) {
                Object.keys(c.responses).forEach(k => {
                    const squashed = k.toLowerCase().trim().replace(/[^a-z0-9]/g, '');
                    labels.add(masterFieldDictionary[k] || masterFieldDictionary[squashed] || k);
                });
            }
        });

        validGuests.forEach((g: any) => {
            if (g.customFields) {
                Object.keys(g.customFields).forEach(k => {
                    const squashed = k.toLowerCase().trim().replace(/[^a-z0-9]/g, '');
                    labels.add(masterFieldDictionary[k] || masterFieldDictionary[squashed] || k);
                });
            }
            if (g.gender) labels.add('Gender');
            if (g.race) labels.add('Race');
            if (g.disability) labels.add('Disability');
        });

        return Array.from(labels).sort();
    }, [validGuests, validCheckins, targetEvents, settings, masterFieldDictionary]);

    const extractStrictFieldValue = (guest: any, targetDisplayLabel: string) => {
        const isMatch = (rawKey: string) => {
            if (rawKey === targetDisplayLabel) return true;
            if (rawKey.toLowerCase().trim() === targetDisplayLabel.toLowerCase().trim()) return true;

            const squashed = rawKey.toLowerCase().trim().replace(/[^a-z0-9]/g, '');
            if (masterFieldDictionary[rawKey] === targetDisplayLabel) return true;
            if (masterFieldDictionary[squashed] === targetDisplayLabel) return true;

            const targetLower = targetDisplayLabel.toLowerCase();
            if (targetLower === 'gender' || targetLower === 'sex') {
                if (['sex', 'gender', 'gendercode'].includes(squashed)) return true;
            }
            if (targetLower === 'race' || targetLower === 'equity' || targetLower === 'ethnicity') {
                if (['race', 'equity', 'ethnicity', 'equitycode'].includes(squashed)) return true;
            }
            if (targetLower === 'disability' || targetLower.includes('any disability')) {
                if (['disability', 'disabilities', 'anydisability', 'disabilitystatus', 'anydisabilities'].includes(squashed)) return true;
            }

            return false;
        };

        for (const key of Object.keys(guest)) {
            if (isMatch(key) && guest[key] !== undefined && String(guest[key]).trim() !== "") return String(guest[key]);
        }

        const guestCheckins = validCheckins.filter((c: any) => c.guestEmail?.toLowerCase() === guest.email?.toLowerCase());
        guestCheckins.sort((a: any, b: any) => new Date(b.timestamp).getTime() - new Date(a.timestamp).getTime());

        for (const record of guestCheckins) {
            if (record.responses) {
                for (const key of Object.keys(record.responses)) {
                    if (isMatch(key) && record.responses[key] !== undefined && String(record.responses[key]).trim() !== "") {
                        return String(record.responses[key]);
                    }
                }
            }
        }

        if (guest.customFields) {
            for (const key of Object.keys(guest.customFields)) {
                if (isMatch(key) && guest.customFields[key] !== undefined && String(guest.customFields[key]).trim() !== "") {
                    return String(guest.customFields[key]);
                }
            }
        }

        if (guest.attendanceHistory && Array.isArray(guest.attendanceHistory)) {
            const sortedHistory = [...guest.attendanceHistory].sort((a, b) =>
                new Date(b.attendedAt || b.timestamp || 0).getTime() - new Date(a.attendedAt || a.timestamp || 0).getTime()
            );
            for (const record of sortedHistory) {
                if (record.responses) {
                    for (const key of Object.keys(record.responses)) {
                        if (isMatch(key) && record.responses[key] !== undefined && String(record.responses[key]).trim() !== "") {
                            return String(record.responses[key]);
                        }
                    }
                }
            }
        }

        return null;
    };

    const [selectedFields, setSelectedFields] = useState<string[]>([]);

    useEffect(() => {
        if (availableFields.length > 0 && selectedFields.length === 0) {
            setSelectedFields(availableFields);
        }
    }, [availableFields]);

    const toggleField = (field: string) => {
        setSelectedFields(prev => prev.includes(field) ? prev.filter(f => f !== field) : [...prev, field]);
    };

    const handleExportReport = () => {
        if (validGuests.length === 0) {
            toast.warning("No attendance data found to export for this target's date range.");
            return;
        }

        if (selectedFields.length === 0) {
            toast.warning("Please check at least one field to export.");
            return;
        }

        const exportData = validGuests.map((g: any) => {
            const baseRecord: any = {
                "First Name": g.firstName || "",
                "Last Name": g.lastName || "",
                "Email Address": g.email || "",
                "Mobile Number": g.phone || "",
            };

            selectedFields.forEach(field => {
                const val = extractStrictFieldValue(g, field);
                baseRecord[field] = val || "N/A";
            });

            return baseRecord;
        });

        const worksheet = XLSX.utils.json_to_sheet(exportData);
        const workbook = XLSX.utils.book_new();
        const cleanTitle = target.title.replace(/[^a-zA-Z0-9]/g, '_');
        XLSX.utils.book_append_sheet(workbook, worksheet, "Impact Report");
        XLSX.writeFile(workbook, `${cleanTitle}_Impact_Data.xlsx`);
    };

    const targetGoal = target.targetAmount || 1;
    const currentProgress = target.kpiTotalProgress || 0;
    const remaining = Math.max(0, targetGoal - currentProgress);

    return (
        <div className="do-page do-modal-overlay" onClick={onClose}>
            <div className="do-modal do-t-info" onClick={e => e.stopPropagation()} style={{ maxWidth: 1080, height: '85vh', display: 'flex', flexDirection: 'column' }}>
                <div className="do-modal__head" style={{ background: 'var(--do-ink)', borderBottom: '3px solid var(--do-accent)', alignItems: 'center' }}>
                    <div className="do-card__icon" style={{ background: 'rgba(148,199,61,0.14)', borderColor: 'rgba(148,199,61,0.45)', color: 'var(--do-accent)' }}>
                        <BarChart2 size={18} />
                    </div>
                    <div className="do-modal__titles">
                        <h2 style={{ color: 'var(--do-surface)' }}>Impact Analysis · {target.title}</h2>
                        <p style={{ color: 'rgba(255,255,255,0.72)' }}>
                            Analyzing <strong>{validGuests.length}</strong> unique guests between <strong>{moment(target.startDate).format('D MMM YYYY')}</strong> and <strong>{moment(target.endDate).format('D MMM YYYY')}</strong>
                        </p>
                    </div>
                    <div style={{ display: 'flex', alignItems: 'center', gap: 10, marginRight: 8 }}>
                        <span className="do-pill is-ok">
                            {currentProgress.toLocaleString()} / {targetGoal.toLocaleString()}
                        </span>
                        <span className="do-pill">
                            {remaining > 0 ? `${remaining.toLocaleString()} to go` : 'Goal Achieved'}
                        </span>
                    </div>
                    <button type="button" className="do-modal__close" onClick={onClose} style={{ background: 'rgba(255,255,255,0.1)', borderColor: 'rgba(255,255,255,0.25)', color: 'var(--do-surface)' }}>
                        <X size={16} />
                    </button>
                </div>

                <div style={{ display: 'flex', flex: 1, overflow: 'hidden' }}>
                    <div style={{ width: 270, background: 'var(--do-canvas)', borderRight: '1px solid var(--do-line)', padding: '1.25rem', overflowY: 'auto' }}>
                        <div style={{ fontFamily: 'var(--font-heading)', fontSize: '0.68rem', fontWeight: 700, letterSpacing: '0.1em', textTransform: 'uppercase', color: 'var(--do-ink)', marginBottom: 10, display: 'flex', alignItems: 'center', gap: 6 }}>
                            <Settings size={13} /> Fields to Analyze
                        </div>
                        <div style={{ display: 'flex', gap: 6, marginBottom: '1rem' }}>
                            <button type="button" onClick={() => setSelectedFields(availableFields)} className="do-btn do-btn--outline do-btn--xs" style={{ flex: 1, justifyContent: 'center' }}>
                                <CheckSquare size={11} /> Select All
                            </button>
                            <button type="button" onClick={() => setSelectedFields([])} className="do-btn do-btn--outline do-btn--xs" style={{ flex: 1, justifyContent: 'center' }}>
                                <Square size={11} /> Clear
                            </button>
                        </div>
                        <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
                            {availableFields.map(field => {
                                const isChecked = selectedFields.includes(field);
                                return (
                                    <label
                                        key={field}
                                        style={{
                                            display: 'flex',
                                            alignItems: 'center',
                                            gap: 8,
                                            background: isChecked ? 'var(--do-surface)' : 'transparent',
                                            padding: '7px 10px',
                                            border: `1px solid ${isChecked ? 'var(--do-ink)' : 'var(--do-line)'}`,
                                            borderLeft: isChecked ? '3px solid var(--do-accent-deep)' : '1px solid var(--do-line)',
                                            cursor: 'pointer'
                                        }}
                                    >
                                        <input type="checkbox" checked={isChecked} onChange={() => toggleField(field)} style={{ accentColor: 'var(--do-ink)' }} />
                                        <span style={{ fontWeight: isChecked ? 700 : 600, color: isChecked ? 'var(--do-ink)' : 'var(--do-muted)', textTransform: 'uppercase', fontSize: '0.68rem', letterSpacing: '0.06em' }}>
                                            {field}
                                        </span>
                                    </label>
                                );
                            })}
                        </div>
                    </div>

                    <div style={{ flex: 1, padding: '1.25rem', overflowY: 'auto', background: 'var(--do-canvas)' }}>
                        {selectedFields.length === 0 ? (
                            <div className="do-empty" style={{ flexDirection: 'column', gap: '0.75rem' }}>
                                <PieChart size={42} color="var(--do-ink)" />
                                <span>Select fields from the left panel to build your impact report</span>
                            </div>
                        ) : (
                            <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(310px, 1fr))', gap: '1rem' }}>
                                {selectedFields.map((field) => {
                                    const counts: Record<string, number> = {};
                                    let totalValid = 0;

                                    validGuests.forEach((guest: any) => {
                                        const val = extractStrictFieldValue(guest, field);
                                        if (val) {
                                            const norm = val.trim();
                                            counts[norm] = (counts[norm] || 0) + 1;
                                            totalValid++;
                                        }
                                    });

                                    const series = Object.entries(counts)
                                        .map(([label, count]) => ({ label, count, percent: Math.round((count / totalValid) * 100) }))
                                        .sort((a, b) => b.count - a.count);

                                    return (
                                        <div key={field} className="do-panel">
                                            <div className="do-panel__head">
                                                <h3><Database size={14} /> {field}</h3>
                                                <span className="do-chip">n = {totalValid}</span>
                                            </div>
                                            <div className="do-panel__body">
                                                {series.length === 0 ? (
                                                    <div className="do-empty" style={{ minHeight: 80 }}>No exact responses recorded in this window.</div>
                                                ) : (
                                                    <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
                                                        {series.map((item, idx) => (
                                                            <div key={item.label}>
                                                                <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: '0.78rem', marginBottom: 4 }}>
                                                                    <span style={{ color: 'var(--do-ink)', fontWeight: 700 }}>{item.label}</span>
                                                                    <span style={{ color: 'var(--do-muted)' }}>
                                                                        {item.count} <strong style={{ color: 'var(--do-ink)' }}>({item.percent}%)</strong>
                                                                    </span>
                                                                </div>
                                                                <div className="do-bar">
                                                                    <span style={{ width: `${item.percent}%`, background: CHART_COLORS[idx % CHART_COLORS.length] }} />
                                                                </div>
                                                            </div>
                                                        ))}
                                                    </div>
                                                )}
                                            </div>
                                        </div>
                                    );
                                })}
                            </div>
                        )}
                    </div>
                </div>

                <div className="do-modal__foot" style={{ justifyContent: 'space-between' }}>
                    <button type="button" className="do-btn do-btn--accent" onClick={handleExportReport} disabled={selectedFields.length === 0}>
                        <Download size={14} /> Export Checked Data
                    </button>
                    <button type="button" className="do-btn do-btn--outline" onClick={onClose}>
                        Close Report
                    </button>
                </div>
            </div>
        </div>
    );
};

// ═════════════════════════════════════════════════════════════════════════════
// MAIN DASHBOARD COMPONENT
// ═════════════════════════════════════════════════════════════════════════════
export const EcosystemDashboard: React.FC = () => {
    const toast = useToast();
    const { programmes, user, fetchProgrammes, events, guests, checkins, targets, ecosystemLoading, fetchEcosystemData, saveEcosystemEvent, saveKpiTarget, archiveKpiTarget, deleteKpiTarget } = useStore();
    const navigate = useNavigate();
    const { dockRef } = useStickyDockOffset();

    const isSuperAdmin = (user as any)?.isSuperAdmin === true;

    const [activeTab, setActiveTab] = useState<'events' | 'guests'>('events');
    const [showEventModal, setShowEventModal] = useState(false);
    const [selectedEvent, setSelectedEvent] = useState<EcosystemEvent | null>(null);
    const [showKpiModal, setShowKpiModal] = useState(false);
    const [analyticsTarget, setAnalyticsTarget] = useState<any | null>(null);

    const [targetToArchive, setTargetToArchive] = useState<string | null>(null);
    const [targetToDelete, setTargetToDelete] = useState<string | null>(null);

    const [searchTerm, setSearchTerm] = useState('');
    const [kpiForm, setKpiForm] = useState<EcosystemTarget | null>(null);
    const [kpiEventSearch, setKpiEventSearch] = useState('');

    useEffect(() => {
        if (fetchEcosystemData) fetchEcosystemData();
        if (programmes.length === 0 && fetchProgrammes) fetchProgrammes();
    }, [fetchEcosystemData, fetchProgrammes, programmes.length]);

    const handleSaveEvent = async (eventData: Partial<EcosystemEvent>) => {
        try {
            await saveEcosystemEvent(eventData, selectedEvent?.id);
            toast.success(selectedEvent?.id ? "Event updated successfully!" : "Event created successfully!");
            setShowEventModal(false);
            setSelectedEvent(null);
        } catch (error) {
            console.error("Failed to save event:", error);
            toast.error("Failed to persist event infrastructure parameters.");
        }
    };

    const handleDuplicateEvent = (eventToCopy: EcosystemEvent) => {
        const { id, currentCheckIns, createdAt, updatedAt, status, createdBy, ...clonedData } = eventToCopy as any;
        const newEventDraft = { ...clonedData, eventName: `${clonedData.eventName} (Copy)` } as EcosystemEvent;
        setSelectedEvent(newEventDraft);
        setShowEventModal(true);
    };

    const openKpiModal = (targetData?: EcosystemTarget) => {
        setKpiEventSearch('');
        if (targetData) {
            setKpiForm({ ...targetData, linkedEvents: targetData.linkedEvents || [] });
        } else {
            setKpiForm({
                id: `target_${Date.now()}`, title: "New Impact Target",
                startDate: moment().startOf('year').format('YYYY-MM-DD'),
                endDate: moment().endOf('year').format('YYYY-MM-DD'),
                targetAmount: 1000, offlineCarryover: 0, isArchived: false, linkedEvents: []
            });
        }
        setShowKpiModal(true);
    };

    const handleSaveKpi = async () => {
        if (!kpiForm) return;
        try {
            await saveKpiTarget(kpiForm);
            toast.success("Impact Target saved successfully.");
            setShowKpiModal(false);
        } catch (error) {
            console.error(error);
            toast.error("Failed to save target payload configuration mapping.");
        }
    };

    const executeArchiveKpi = async () => {
        if (!targetToArchive) return;
        try {
            await archiveKpiTarget(targetToArchive);
            toast.success("Impact Target moved into operational archives.");
        } catch (error) {
            console.error(error);
            toast.error("Network synchronization abort: unable to archive structural reference data.");
        } finally {
            setTargetToArchive(null);
        }
    };

    const executeDeleteKpi = async () => {
        if (!targetToDelete) return;
        try {
            await deleteKpiTarget(targetToDelete);
            toast.success("Impact Target wiped from database records completely.");
        } catch (error) {
            console.error(error);
            toast.error("DANGER: Cascade write failure while deleting target node.");
        } finally {
            setTargetToDelete(null);
        }
    };

    const calculatedTargets = useMemo(() => {
        return targets
            .filter(t => !t.isArchived)
            .map(target => {
                const kpiStart = moment(target.startDate).startOf('day');
                const kpiEnd = moment(target.endDate).endOf('day');
                const targetHasExplicitEvents = target.linkedEvents && target.linkedEvents.length > 0;
                const isStrictMode = targetHasExplicitEvents || events.some(ev => ev.linkedTargets?.includes(target.id));

                let kpiWindowImpact = 0;
                events.forEach(e => {
                    const checkinsCount = e.currentCheckIns || 0;
                    let countsTowardsTarget = false;

                    if (isStrictMode) {
                        const isExplicitlyLinked = (target.linkedEvents && target.linkedEvents.includes(e.id)) || (e.linkedTargets && e.linkedTargets.includes(target.id));
                        if (isExplicitlyLinked) countsTowardsTarget = true;
                    } else {
                        const hasNoLinks = !e.linkedTargets || e.linkedTargets.length === 0;
                        if (hasNoLinks && e.date && moment(e.date).isBetween(kpiStart, kpiEnd, 'day', '[]')) countsTowardsTarget = true;
                    }
                    if (countsTowardsTarget) kpiWindowImpact += checkinsCount;
                });

                const kpiTotalProgress = kpiWindowImpact + (Number(target.offlineCarryover) || 0);
                const targetGoal = Number(target.targetAmount) || 1;
                const progressPercent = Math.min(100, Math.round((kpiTotalProgress / targetGoal) * 100));

                return { ...target, kpiTotalProgress, targetGoal, progressPercent, isStrictMode };
            }).sort((a, b) => new Date(a.startDate).getTime() - new Date(b.startDate).getTime());
    }, [events, targets]);

    const { allTimeImpact, averageCapacity } = useMemo(() => {
        let impact = 0;
        let validCapacityEvents = 0;
        let totalCapacityPercentage = 0;

        events.forEach(e => {
            impact += (e.currentCheckIns || 0);
            if (e.maxCapacity && e.maxCapacity > 0) {
                const diffDays = getEventDaysCount(e.date, (e as any).endDate);
                const dailyCheckins = diffDays > 1 ? Math.round((e.currentCheckIns || 0) / diffDays) : (e.currentCheckIns || 0);
                totalCapacityPercentage += (dailyCheckins / e.maxCapacity);
                validCapacityEvents++;
            }
        });

        return {
            allTimeImpact: impact,
            averageCapacity: validCapacityEvents > 0 ? Math.round((totalCapacityPercentage / validCapacityEvents) * 100) : 0
        };
    }, [events]);

    const filteredEvents = events.filter(e => e.eventName.toLowerCase().includes(searchTerm.toLowerCase()) || e.location.toLowerCase().includes(searchTerm.toLowerCase()));
    const filteredGuests = guests.filter(g => (g.firstName + ' ' + g.lastName).toLowerCase().includes(searchTerm.toLowerCase()) || g.email.toLowerCase().includes(searchTerm.toLowerCase()));
    const filteredKpiModalEvents = events.filter(e => e.eventName.toLowerCase().includes(kpiEventSearch.toLowerCase()));

    if (ecosystemLoading) {
        return <div className="att-loader-wrap"><Loader message="Loading Ecosystem Data Directory…" /></div>;
    }

    return (
        <div className="do-page do-reg-page" style={{ padding: 0 }}>
            <ToastContainer toasts={toast.toasts} onClose={toast.closeToast} />

            {showEventModal && createPortal(
                <EventBuilderModal
                    event={selectedEvent}
                    programmes={programmes}
                    availableTargets={targets.filter(t => !t.isArchived)}
                    onClose={() => { setShowEventModal(false); setSelectedEvent(null); }}
                    onSave={handleSaveEvent}
                />,
                document.body
            )}
            {targetToArchive && createPortal(
                <StatusModal
                    type="warning"
                    title="Archive Target?"
                    message="This will hide the target from the dashboard, but all check-in data remains perfectly intact."
                    confirmText="Yes, Archive It"
                    onClose={executeArchiveKpi}
                    onCancel={() => setTargetToArchive(null)}
                />,
                document.body
            )}
            {targetToDelete && createPortal(
                <StatusModal
                    type="error"
                    title="Delete Target?"
                    message="DANGER: Are you absolutely sure you want to permanently delete this Ecosystem Target?"
                    confirmText="Permanently Delete"
                    onClose={executeDeleteKpi}
                    onCancel={() => setTargetToDelete(null)}
                />,
                document.body
            )}

            {analyticsTarget && createPortal(
                <TargetAnalyticsModal target={analyticsTarget} events={events} guests={guests} checkins={checkins} onClose={() => setAnalyticsTarget(null)} />,
                document.body
            )}

            {/* CONFIGURE IMPACT TARGET MODAL */}
            {showKpiModal && kpiForm && createPortal(
                <div className="do-page do-modal-overlay" onClick={() => setShowKpiModal(false)}>
                    <div className="do-modal do-t-info" onClick={e => e.stopPropagation()} style={{ maxWidth: 560 }}>
                        <div className="do-modal__head">
                            <div className="do-card__icon"><Target size={18} /></div>
                            <div className="do-modal__titles">
                                <h2>Configure Impact Target</h2>
                                <p>Set target milestones and link ecosystem events.</p>
                            </div>
                            <button type="button" className="do-modal__close" onClick={() => setShowKpiModal(false)}>
                                <X size={16} />
                            </button>
                        </div>

                        <div className="do-modal__body" style={{ maxHeight: '75vh', overflowY: 'auto' }}>
                            <div className="do-modal__field">
                                <label>Target Name / Title <em>*</em></label>
                                <input
                                    type="text"
                                    className="do-field"
                                    style={{ width: '100%', height: 38 }}
                                    value={kpiForm.title}
                                    onChange={e => setKpiForm({ ...kpiForm, title: e.target.value })}
                                    placeholder="e.g. FY26 Ecosystem Impact"
                                />
                            </div>

                            <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 10 }}>
                                <div className="do-modal__field">
                                    <label>Start Date</label>
                                    <input
                                        type="date"
                                        className="do-field"
                                        style={{ width: '100%', height: 38 }}
                                        value={kpiForm.startDate}
                                        onChange={e => setKpiForm({ ...kpiForm, startDate: e.target.value })}
                                    />
                                </div>
                                <div className="do-modal__field">
                                    <label>End Date</label>
                                    <input
                                        type="date"
                                        className="do-field"
                                        style={{ width: '100%', height: 38 }}
                                        value={kpiForm.endDate}
                                        onChange={e => setKpiForm({ ...kpiForm, endDate: e.target.value })}
                                    />
                                </div>
                                <div className="do-modal__field">
                                    <label>Target Goal Amount</label>
                                    <input
                                        type="number"
                                        className="do-field"
                                        style={{ width: '100%', height: 38 }}
                                        value={kpiForm.targetAmount}
                                        onChange={e => setKpiForm({ ...kpiForm, targetAmount: Number(e.target.value) })}
                                    />
                                </div>
                                <div className="do-modal__field">
                                    <label>Offline Base Impact</label>
                                    <input
                                        type="number"
                                        className="do-field"
                                        style={{ width: '100%', height: 38 }}
                                        value={kpiForm.offlineCarryover}
                                        onChange={e => setKpiForm({ ...kpiForm, offlineCarryover: Number(e.target.value) })}
                                    />
                                </div>
                            </div>

                            <div className="do-modal__field">
                                <label style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                                    <Link2 size={12} /> Explicitly Link Events
                                </label>
                                <span className="do-modal__hint">
                                    If you select events here, this target will <strong>only</strong> track these specific events. Leave blank to auto-absorb any event within the date range above.
                                </span>

                                <div className="do-field" style={{ width: '100%', height: 36, marginTop: 4 }}>
                                    <Search size={14} />
                                    <input
                                        type="text"
                                        placeholder="Search events to link…"
                                        value={kpiEventSearch}
                                        onChange={(e) => setKpiEventSearch(e.target.value)}
                                        style={{ width: '100%' }}
                                    />
                                </div>

                                <div style={{ maxHeight: 165, overflowY: 'auto', display: 'flex', flexDirection: 'column', gap: 6, marginTop: 4 }}>
                                    {events.length === 0 && (
                                        <span className="do-modal__hint">No events available yet.</span>
                                    )}
                                    {filteredKpiModalEvents.map(e => {
                                        const isChecked = kpiForm.linkedEvents?.includes(e.id);
                                        return (
                                            <label
                                                key={e.id}
                                                style={{
                                                    display: 'flex',
                                                    alignItems: 'center',
                                                    gap: 10,
                                                    background: isChecked ? 'var(--do-accent-bg)' : 'var(--do-canvas)',
                                                    padding: '8px 10px',
                                                    border: `1px solid ${isChecked ? 'var(--do-accent-deep)' : 'var(--do-line)'}`,
                                                    cursor: 'pointer'
                                                }}
                                            >
                                                <input
                                                    type="checkbox"
                                                    checked={isChecked}
                                                    style={{ accentColor: 'var(--do-ink)' }}
                                                    onChange={(ev) => {
                                                        const newLinks = ev.target.checked
                                                            ? [...(kpiForm.linkedEvents || []), e.id]
                                                            : (kpiForm.linkedEvents || []).filter((id: string) => id !== e.id);
                                                        setKpiForm({ ...kpiForm, linkedEvents: newLinks });
                                                    }}
                                                />
                                                <div style={{ flex: 1 }}>
                                                    <div style={{ fontWeight: 700, color: 'var(--do-ink)', fontSize: '0.8rem' }}>{e.eventName}</div>
                                                    <div style={{ color: 'var(--do-muted)', fontSize: '0.7rem' }}>{moment(e.date).format('DD MMM YYYY')}</div>
                                                </div>
                                            </label>
                                        );
                                    })}
                                </div>
                            </div>
                        </div>

                        <div className="do-modal__foot" style={{ justifyContent: targets.some(t => t.id === kpiForm.id) && isSuperAdmin ? 'space-between' : 'flex-end' }}>
                            {targets.some(t => t.id === kpiForm.id) && isSuperAdmin && (
                                <div style={{ display: 'flex', gap: 8 }}>
                                    <button
                                        type="button"
                                        className="do-btn do-btn--crit"
                                        onClick={() => { setShowKpiModal(false); setTargetToDelete(kpiForm.id); }}
                                        title="Permanently Delete"
                                    >
                                        <Trash2 size={13} />
                                    </button>
                                    <button
                                        type="button"
                                        className="do-btn do-btn--outline"
                                        onClick={() => { setShowKpiModal(false); setTargetToArchive(kpiForm.id); }}
                                        title="Archive"
                                    >
                                        <Archive size={13} /> Archive
                                    </button>
                                </div>
                            )}
                            <div style={{ display: 'flex', gap: 8 }}>
                                <button type="button" className="do-btn do-btn--outline" onClick={() => setShowKpiModal(false)}>
                                    Cancel
                                </button>
                                <button type="button" className="do-btn do-btn--accent" onClick={handleSaveKpi}>
                                    <Save size={13} /> Save Target
                                </button>
                            </div>
                        </div>
                    </div>
                </div>,
                document.body
            )}

            {/* ── LAYER 1 · HERO ── */}
            <header className="do-hero">
                <div className="do-hero__left">
                    <div className="do-hero__icon"><Globe size={28} /></div>
                    <div>
                        <span className="do-hero__eyebrow">Ecosystem & Community · Impact Ledger</span>
                        <h1 className="do-hero__title">Ecosystem & Events Studio</h1>
                        <p className="do-hero__sub">
                            Manage community events, kiosk QR check-ins, guest CRM profiles, and annual impact targets.
                        </p>
                    </div>
                </div>

                <div className="do-hero__right">
                    <span className="do-pill is-ok">
                        <TrendingUp size={12} /> {allTimeImpact.toLocaleString()} Total Engagements
                    </span>

                    <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
                        <button type="button" className="do-btn do-btn--hero-ghost" onClick={() => openKpiModal()}>
                            <Target size={14} /> Add Impact Target
                        </button>
                        <button
                            type="button"
                            className="do-btn do-btn--accent"
                            onClick={() => { setSelectedEvent(null); setShowEventModal(true); }}
                        >
                            <PlusCircle size={14} /> Create New Event
                        </button>
                    </div>
                </div>
            </header>

            {/* ── LAYER 2 · FLOATING KPI CARDS ── */}
            <section className="do-actions" aria-label="Ecosystem Impact Metrics">
                <EcosystemStatCard
                    index={0}
                    tone="violet"
                    icon={<TrendingUp size={18} />}
                    label="All-Time Impact"
                    status={`${averageCapacity}% avg fill`}
                    value={allTimeImpact}
                    pct={averageCapacity}
                    ofText="engagements"
                    hint={`Across ${events.length} hosted ecosystem event${events.length !== 1 ? 's' : ''}`}
                />
                <EcosystemStatCard
                    index={1}
                    tone="info"
                    icon={<Calendar size={18} />}
                    label="Total Events"
                    status={`${calculatedTargets.length} active target${calculatedTargets.length !== 1 ? 's' : ''}`}
                    value={events.length}
                    pct={events.length > 0 ? 100 : 0}
                    ofText="hosted"
                    hint="Click to view ecosystem events ledger"
                    onClick={() => setActiveTab('events')}
                />
                <EcosystemStatCard
                    index={2}
                    tone="ok"
                    icon={<Users size={18} />}
                    label="Unique Guests"
                    status="CRM verified"
                    value={guests.length}
                    pct={guests.length > 0 ? 100 : 0}
                    ofText="profiles"
                    hint="Click to browse guest CRM directory"
                    onClick={() => setActiveTab('guests')}
                />
            </section>

            {/* ── IMPACT TARGETS SECTION ── */}
            {calculatedTargets.length > 0 && (
                <section className="do-section" style={{ marginBottom: '1.25rem' }}>
                    <div className="do-section__head" style={{ justifyContent: 'space-between' }}>
                        <div style={{ display: 'flex', alignItems: 'baseline', gap: '1rem', flexWrap: 'wrap' }}>
                            <h2>Impact Targets</h2>
                            <p>Active ecosystem check-in and engagement milestones</p>
                        </div>
                        <button type="button" className="do-btn do-btn--outline do-btn--xs" onClick={() => openKpiModal()}>
                            <PlusCircle size={12} /> Add Target
                        </button>
                    </div>

                    <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(340px, 1fr))', gap: '1rem' }}>
                        {calculatedTargets.map(t => {
                            const tone: Tone = t.progressPercent >= 75 ? 'ok' : t.progressPercent >= 40 ? 'warn' : 'crit';

                            return (
                                <div key={t.id} className={`do-panel do-t-${tone}`} style={{ borderTop: '3px solid var(--t)' }}>
                                    <div className="do-panel__head">
                                        <div style={{ minWidth: 0 }}>
                                            <h3><Target size={14} /> {t.title}</h3>
                                            <span style={{ fontSize: '0.7rem', color: 'var(--do-muted)', display: 'block', marginTop: 2 }}>
                                                {moment(t.startDate).format('D MMM YYYY')} — {moment(t.endDate).format('D MMM YYYY')}
                                            </span>
                                        </div>
                                        {t.isStrictMode && <span className="do-status do-t-info">Strict Mode</span>}
                                    </div>

                                    <div className="do-panel__body" style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
                                        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'baseline' }}>
                                            <div>
                                                <strong style={{ fontFamily: 'var(--font-heading)', fontSize: '1.65rem', color: 'var(--do-ink)' }}>
                                                    {t.kpiTotalProgress.toLocaleString()}
                                                </strong>
                                                <span style={{ fontSize: '0.78rem', color: 'var(--do-muted)', marginLeft: 6 }}>
                                                    / {t.targetGoal.toLocaleString()}
                                                </span>
                                            </div>
                                            <span className={`do-status do-t-${tone}`}>{t.progressPercent}%</span>
                                        </div>

                                        <div className="do-bar">
                                            <span style={{ width: `${t.progressPercent}%` }} />
                                        </div>

                                        <div style={{ display: 'flex', gap: 8, paddingTop: 4 }}>
                                            <button
                                                type="button"
                                                className="do-btn do-btn--ink do-btn--xs"
                                                style={{ flex: 1, justifyContent: 'center' }}
                                                onClick={() => setAnalyticsTarget(t)}
                                            >
                                                <BarChart2 size={12} /> Analyze Impact
                                            </button>
                                            <button
                                                type="button"
                                                className="do-btn do-btn--outline do-btn--xs"
                                                onClick={() => openKpiModal(t)}
                                                title="Configure Target"
                                            >
                                                <Settings size={12} />
                                            </button>
                                        </div>
                                    </div>
                                </div>
                            );
                        })}
                    </div>
                </section>
            )}

            {/* ── LAYER 3 · STICKY CONTROL DOCK (Tabs + Search Toolbar) ── */}
            <div ref={dockRef} className="do-sticky-dock">
                <div className="do-att-tabs" role="tablist">
                    <button
                        type="button"
                        role="tab"
                        className={`do-att-tab ${activeTab === 'events' ? 'is-active' : ''}`}
                        onClick={() => { setActiveTab('events'); setSearchTerm(''); }}
                    >
                        <Calendar size={14} /> Ecosystem Events <span className="do-chip">{events.length}</span>
                    </button>
                    <button
                        type="button"
                        role="tab"
                        className={`do-att-tab ${activeTab === 'guests' ? 'is-active' : ''}`}
                        onClick={() => { setActiveTab('guests'); setSearchTerm(''); }}
                    >
                        <Database size={14} /> Guest CRM Ledger <span className="do-chip">{guests.length}</span>
                    </button>
                </div>

                <div className="do-toolbar">
                    <div className="do-toolbar__left" style={{ flex: 1 }}>
                        <div className="do-field" style={{ flex: '1 1 240px', maxWidth: 360 }}>
                            <Search size={14} />
                            <input
                                type="text"
                                placeholder={activeTab === 'events' ? "Search events or locations…" : "Search guests by name or email…"}
                                value={searchTerm}
                                onChange={(e) => setSearchTerm(e.target.value)}
                                style={{ width: '100%' }}
                            />
                            {searchTerm && (
                                <button
                                    type="button"
                                    onClick={() => setSearchTerm('')}
                                    style={{ background: 'none', border: 'none', cursor: 'pointer', display: 'flex', padding: 0 }}
                                >
                                    <X size={13} color="var(--do-muted)" />
                                </button>
                            )}
                        </div>
                    </div>

                    <div className="do-toolbar__right">
                        {searchTerm && (
                            <button type="button" className="do-btn do-btn--crit" onClick={() => setSearchTerm('')}>
                                <X size={13} /> Clear
                            </button>
                        )}
                        <span className="do-chip">
                            {activeTab === 'events'
                                ? `${filteredEvents.length} Event${filteredEvents.length !== 1 ? 's' : ''}`
                                : `${filteredGuests.length} Guest${filteredGuests.length !== 1 ? 's' : ''}`}
                        </span>
                    </div>
                </div>
            </div>

            {/* ── LAYER 4 · EVENTS OR GUESTS TABLE PANEL ── */}
            {activeTab === 'events' && (
                <div className="do-panel do-panel--sticky-table">
                    <div className="do-panel__head">
                        <h3><Calendar size={16} /> Ecosystem Events Ledger</h3>
                        <span className="do-chip">{filteredEvents.length} Event{filteredEvents.length !== 1 ? 's' : ''}</span>
                    </div>

                    <div className="do-table-scroll">
                        <table className="mlab-table do-table--fixed">
                            <colgroup>
                                <col style={{ width: '32%' }} />
                                <col style={{ width: '18%' }} />
                                <col style={{ width: '18%' }} />
                                <col style={{ width: '14%' }} />
                                <col style={{ width: '18%' }} />
                            </colgroup>
                            <thead>
                                <tr>
                                    <th>Event Name & Date</th>
                                    <th>Location</th>
                                    <th>Capacity</th>
                                    <th>Custom Fields</th>
                                    <th style={{ textAlign: 'right' }}>Actions</th>
                                </tr>
                            </thead>
                            <tbody>
                                {filteredEvents.length > 0 ? filteredEvents.map(event => {
                                    const diffDays = getEventDaysCount(event.date, (event as any).endDate);
                                    const totalCheckins = event.currentCheckIns || 0;
                                    const displayCheckins = diffDays > 1 ? Math.round(totalCheckins / diffDays) : totalCheckins;
                                    const capacityLabel = diffDays > 1 ? 'Avg/Day' : 'Checked In';

                                    const capacityPercent = event.maxCapacity ? Math.round((displayCheckins / event.maxCapacity) * 100) : 0;
                                    const tone: Tone = capacityPercent >= 100 ? 'crit' : capacityPercent >= 80 ? 'warn' : 'ok';

                                    return (
                                        <tr key={event.id} className={`do-reg-row do-t-${tone}`}>
                                            <td>
                                                <div className="do-reg-learner">
                                                    <span className="do-reg-avatar">
                                                        {event.eventName.charAt(0).toUpperCase()}
                                                    </span>
                                                    <div className="do-reg-learner__meta">
                                                        <strong title={event.eventName}>{event.eventName}</strong>
                                                        <span>
                                                            {event.eventType ? `${event.eventType} · ` : ''}
                                                            {formatEventDuration(event.date, (event as any).endDate)}
                                                        </span>
                                                    </div>
                                                </div>
                                            </td>
                                            <td>
                                                <span className="do-reg-loc">
                                                    <MapPin size={12} color="var(--do-accent-deep)" />
                                                    {event.location.split(',')[0]}
                                                </span>
                                            </td>
                                            <td>
                                                <div className="do-cell-stack" style={{ alignItems: 'flex-start' }}>
                                                    <span className={`do-status do-t-${tone}`}>
                                                        {displayCheckins} / {event.maxCapacity} {capacityLabel}
                                                    </span>
                                                    {diffDays > 1 && (
                                                        <span className="do-cell-stack__sub">{totalCheckins} Total Scans</span>
                                                    )}
                                                </div>
                                            </td>
                                            <td>
                                                <span className="do-cell-stack__sub">
                                                    {event.guestFormBlueprint?.length || 0} Extra Question(s)
                                                </span>
                                            </td>
                                            <td style={{ textAlign: 'right' }}>
                                                <div className="do-act-row">
                                                    <button
                                                        type="button"
                                                        className="do-btn do-btn--outline"
                                                        onClick={() => { setSelectedEvent(event); setShowEventModal(true); }}
                                                        title="Edit Event"
                                                    >
                                                        <Settings size={12} />
                                                    </button>
                                                    <button
                                                        type="button"
                                                        className="do-btn do-btn--outline"
                                                        onClick={() => handleDuplicateEvent(event)}
                                                        title="Duplicate Event"
                                                    >
                                                        <Copy size={12} />
                                                    </button>
                                                    <button
                                                        type="button"
                                                        className="do-btn do-btn--outline"
                                                        onClick={() => navigate(`/admin/ecosystem/event/${event.id}`)}
                                                    >
                                                        <Users size={12} /> Roster
                                                    </button>
                                                    <button
                                                        type="button"
                                                        className="do-btn do-btn--ink"
                                                        onClick={() => window.open(`/event-kiosk/${event.id}`, '_blank')}
                                                        title="Open TV Kiosk"
                                                    >
                                                        <QrCode size={12} />
                                                    </button>
                                                </div>
                                            </td>
                                        </tr>
                                    );
                                }) : (
                                    <tr>
                                        <td colSpan={5}>
                                            <div className="do-empty">
                                                No events found. Click "Create New Event" to get started.
                                            </div>
                                        </td>
                                    </tr>
                                )}
                            </tbody>
                        </table>
                    </div>
                </div>
            )}

            {activeTab === 'guests' && (
                <div className="do-panel do-panel--sticky-table">
                    <div className="do-panel__head">
                        <h3><Database size={16} /> Guest CRM Directory</h3>
                        <span className="do-chip">{filteredGuests.length} Guest{filteredGuests.length !== 1 ? 's' : ''}</span>
                    </div>

                    <div className="do-table-scroll">
                        <table className="mlab-table do-table--fixed">
                            <colgroup>
                                <col style={{ width: '30%' }} />
                                <col style={{ width: '30%' }} />
                                <col style={{ width: '20%' }} />
                                <col style={{ width: '20%' }} />
                            </colgroup>
                            <thead>
                                <tr>
                                    <th>Guest Name</th>
                                    <th>Email Address</th>
                                    <th>Mobile</th>
                                    <th>Status</th>
                                </tr>
                            </thead>
                            <tbody>
                                {filteredGuests.length > 0 ? filteredGuests.map(guest => (
                                    <tr key={guest.email} className="do-reg-row do-t-ok">
                                        <td>
                                            <div className="do-reg-learner">
                                                <span className="do-reg-avatar">
                                                    {(guest.firstName || 'G').charAt(0).toUpperCase()}
                                                </span>
                                                <div className="do-reg-learner__meta">
                                                    <strong>{guest.firstName} {guest.lastName}</strong>
                                                </div>
                                            </div>
                                        </td>
                                        <td>
                                            <span className="do-cell-stack__sub">{guest.email}</span>
                                        </td>
                                        <td>
                                            <span className="do-reg-id">{guest.phone || '—'}</span>
                                        </td>
                                        <td>
                                            <span className="do-status do-t-ok">
                                                <CheckCircle size={10} /> Verified CRM Profile
                                            </span>
                                        </td>
                                    </tr>
                                )) : (
                                    <tr>
                                        <td colSpan={4}>
                                            <div className="do-empty">
                                                No guests found. Data will populate once visitors start checking in.
                                            </div>
                                        </td>
                                    </tr>
                                )}
                            </tbody>
                        </table>
                    </div>
                </div>
            )}
        </div>
    );
};
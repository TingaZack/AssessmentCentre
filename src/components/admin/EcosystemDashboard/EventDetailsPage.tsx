// src/components/AdminPortal/EcosystemDashboard/EventDetailsPage.tsx

import React, { useEffect, useState, useMemo, useCallback } from 'react';
import { useParams, useNavigate, useSearchParams } from 'react-router-dom';
import { createPortal } from 'react-dom';
import {
    Calendar, Users, Filter, Search, Mail, Phone, Clock, QrCode, X, Eye, ShieldCheck,
    ChevronLeft, Globe, DownloadCloud, Loader2, UploadCloud, Send, FilterX, ChevronRight,
    Info, Sparkles, FileText, UserCheck
} from 'lucide-react';
import moment from 'moment';

// ─── FIREBASE IMPORTS ───
import { writeBatch, doc } from 'firebase/firestore';
import { db } from '../../../lib/firebase';

// ─── APP IMPORTS ───
import { useToast, ToastContainer } from '../../../components/common/Toast/Toast';
import { useStore } from '../../../store/useStore';
import { Sidebar } from '../../../components/dashboard/Sidebar/Sidebar';
import { NotificationBell } from '../../../components/common/NotificationBell/NotificationBell';
import { useStickyDockOffset } from '../../../hooks/useStickyDockOffset';
import type { EcosystemEvent } from '../../../types/ecosystem.types';

import '../../../components/views/DashboardOverview/DashboardOverview.css';
import '../../../pages/CohortDetails/CohortDetailsPage.css';
import { AIReportWizardModal } from './AiWizard/AIReportWizardModal';
import { ReportHistoryModal } from './AiWizard/ReportHistoryModal';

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

const EventStatCard: React.FC<{
    index?: number;
    tone: Tone;
    icon: React.ReactNode;
    label: string;
    status: string;
    value: number | string;
    pct: number;
    ofText?: string;
    hint: string;
}> = ({ index = 0, tone, icon, label, status, value, pct, ofText, hint }) => (
    <div className={`do-card do-t-${tone}`} style={{ ['--i' as any]: index }}>
        <span className="do-card__top">
            <span className="do-card__icon">{icon}</span>
            <span className="do-card__label">{label}</span>
            <span className="do-status">{status}</span>
        </span>

        <span className="do-card__figure">
            <span className="do-card__value">{typeof value === 'number' ? value.toLocaleString() : value}</span>
            {ofText && <span className="do-card__of">{ofText}</span>}
        </span>

        <SegmentedMeter pct={pct} value={typeof value === 'number' ? value : pct} />

        <span className="do-card__foot">
            <span>{hint}</span>
        </span>
    </div>
);

// ─── GUEST DETAILS MODAL ──────────────────────────────────────────────────
const GuestDetailsModal: React.FC<{
    guest: any,
    crmProfile: any,
    event: EcosystemEvent,
    onClose: () => void,
    onSave: (email: string, data: any, checkinId: string) => Promise<void>
}> = ({ guest, crmProfile, event, onClose, onSave }) => {
    if (!guest) return null;

    const [isEditing, setIsEditing] = useState(false);
    const [isSaving, setIsSaving] = useState(false);

    const [editData, setEditData] = useState({
        guestName: guest.guestName || '',
        phone: crmProfile?.phone || guest.guestPhone || '',
        idNumber: crmProfile?.idNumber || guest.guestIdNumber || '',
        gender: crmProfile?.gender || '',
        age: crmProfile?.age || '',
    });

    const safeTime = guest.timestamp?.toDate ? guest.timestamp.toDate() : guest.timestamp;
    const isYouth = crmProfile?.isYouth;

    const rawPopia = crmProfile?.popiaConsent ?? guest.popiaConsent;
    const popiaDate = crmProfile?.popiaConsentDate;
    const popiaDisplay = rawPopia ? `Yes${popiaDate ? ` (Signed ${moment(popiaDate).format('D MMM YYYY')})` : ''}` : '—';
    const rawMarketing = crmProfile?.marketingOptIn ?? guest.marketingOptIn;
    const marketingDisplay = rawMarketing === true ? 'Yes (Opted In)' : (rawMarketing === false ? 'No' : '—');

    const handleSaveClick = async () => {
        setIsSaving(true);
        const ageNum = Number(editData.age);
        const calculatedYouth = ageNum >= 18 && ageNum <= 35;

        await onSave(guest.guestEmail || '', { ...editData, isYouth: calculatedYouth }, guest.id);

        setIsSaving(false);
        setIsEditing(false);
    };

    return createPortal(
        <div className="do-page do-modal-overlay" onClick={onClose}>
            <div className="do-modal do-t-info" onClick={e => e.stopPropagation()} style={{ maxWidth: 620 }}>
                <div className="do-modal__head">
                    <div className="do-card__icon"><Users size={18} /></div>
                    <div className="do-modal__titles">
                        <h2>Guest Profile {isEditing ? '· Edit Mode' : ''}</h2>
                        <p>Verified event attendance & CRM demographic record</p>
                    </div>
                    <button className="do-modal__close" type="button" onClick={onClose} disabled={isSaving}>
                        <X size={16} />
                    </button>
                </div>

                <div className="do-modal__body" style={{ maxHeight: '75vh', overflowY: 'auto' }}>
                    <div className="do-modal__subject" style={{ flexDirection: 'row', alignItems: 'center', gap: 12, borderLeftColor: 'var(--do-accent-deep)' }}>
                        <span className="do-reg-avatar" style={{ width: 42, height: 42, fontSize: '1.1rem' }}>
                            {editData.guestName?.charAt(0)?.toUpperCase() || '?'}
                        </span>
                        <div style={{ flex: 1, minWidth: 0 }}>
                            {isEditing ? (
                                <input
                                    className="do-field"
                                    value={editData.guestName}
                                    onChange={e => setEditData({ ...editData, guestName: e.target.value })}
                                    placeholder="Full Name"
                                    style={{ width: '100%', height: 34, fontWeight: 700 }}
                                />
                            ) : (
                                <strong style={{ fontSize: '1rem', display: 'block' }}>{editData.guestName}</strong>
                            )}
                            <div style={{ display: 'flex', alignItems: 'center', gap: 6, marginTop: 4, flexWrap: 'wrap' }}>
                                <span className="do-status do-t-ok">Verified Attendance</span>
                                {(isYouth || (isEditing && Number(editData.age) >= 18 && Number(editData.age) <= 35)) && (
                                    <span className="do-status do-t-warn">Youth (18–35)</span>
                                )}
                            </div>
                        </div>
                    </div>

                    <div style={{ fontFamily: 'var(--font-heading)', fontSize: '0.68rem', fontWeight: 700, letterSpacing: '0.1em', textTransform: 'uppercase', color: 'var(--do-muted)', display: 'flex', alignItems: 'center', gap: 6 }}>
                        <ShieldCheck size={13} color="var(--do-accent-deep)" /> Contact & Demographic Details
                    </div>

                    <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 10 }}>
                        <div className="do-modal__subject">
                            <span>Email Address</span>
                            <strong style={{ fontSize: '0.82rem', wordBreak: 'break-all' }}>{guest.guestEmail || '—'}</strong>
                        </div>

                        <div className="do-modal__field">
                            <label>Mobile Number</label>
                            {isEditing ? (
                                <input
                                    className="do-field"
                                    style={{ width: '100%', height: 36 }}
                                    value={editData.phone}
                                    onChange={e => setEditData({ ...editData, phone: e.target.value })}
                                    placeholder="e.g. 082 123 4567"
                                />
                            ) : (
                                <div className="do-modal__subject" style={{ padding: '0.55rem 0.75rem' }}>
                                    <strong>{editData.phone || '—'}</strong>
                                </div>
                            )}
                        </div>

                        <div className="do-modal__field" style={{ gridColumn: '1 / -1' }}>
                            <label>ID / Passport Number</label>
                            {isEditing ? (
                                <input
                                    className="do-field"
                                    style={{ width: '100%', height: 36, fontFamily: 'monospace' }}
                                    value={editData.idNumber}
                                    onChange={e => setEditData({ ...editData, idNumber: e.target.value })}
                                    placeholder="ID Number..."
                                />
                            ) : (
                                <div className="do-modal__subject" style={{ padding: '0.55rem 0.75rem' }}>
                                    <strong style={{ fontFamily: 'monospace', letterSpacing: '0.05em' }}>
                                        {editData.idNumber || 'Not provided'}
                                    </strong>
                                </div>
                            )}
                        </div>

                        <div className="do-modal__field">
                            <label>Gender</label>
                            {isEditing ? (
                                <select
                                    value={editData.gender}
                                    onChange={e => setEditData({ ...editData, gender: e.target.value })}
                                >
                                    <option value="">Select Gender...</option>
                                    <option value="Male">Male</option>
                                    <option value="Female">Female</option>
                                    <option value="Other">Other</option>
                                </select>
                            ) : (
                                <div className="do-modal__subject" style={{ padding: '0.55rem 0.75rem' }}>
                                    <strong>{editData.gender || '—'}</strong>
                                </div>
                            )}
                        </div>

                        <div className="do-modal__field">
                            <label>Age</label>
                            {isEditing ? (
                                <input
                                    className="do-field"
                                    style={{ width: '100%', height: 36 }}
                                    type="number"
                                    value={editData.age}
                                    onChange={e => setEditData({ ...editData, age: e.target.value })}
                                    placeholder="Age..."
                                />
                            ) : (
                                <div className="do-modal__subject" style={{ padding: '0.55rem 0.75rem' }}>
                                    <strong>{editData.age ? `${editData.age} years old` : '—'}</strong>
                                </div>
                            )}
                        </div>

                        <div className="do-modal__subject">
                            <span>POPIA Consent</span>
                            <strong style={{ color: rawPopia ? 'var(--do-accent-deep)' : 'var(--do-muted)' }}>{popiaDisplay}</strong>
                        </div>

                        <div className="do-modal__subject">
                            <span>Marketing Opt-In</span>
                            <strong style={{ color: rawMarketing ? 'var(--do-accent-deep)' : 'var(--do-muted)' }}>{marketingDisplay}</strong>
                        </div>

                        <div className="do-modal__subject" style={{ gridColumn: '1 / -1' }}>
                            <span>Event Check-in Time</span>
                            <strong>{moment(safeTime).format('D MMM YYYY, HH:mm')}</strong>
                        </div>
                    </div>

                    {event.guestFormBlueprint && event.guestFormBlueprint.length > 0 && !isEditing && (
                        <>
                            <div style={{ fontFamily: 'var(--font-heading)', fontSize: '0.68rem', fontWeight: 700, letterSpacing: '0.1em', textTransform: 'uppercase', color: 'var(--do-muted)', display: 'flex', alignItems: 'center', gap: 6, marginTop: 4 }}>
                                <Filter size={13} color="var(--do-ink)" /> Custom Event Responses
                            </div>
                            <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
                                {event.guestFormBlueprint.map(field => {
                                    const rawVal = guest.responses?.[field.id];
                                    const displayVal = typeof rawVal === 'boolean'
                                        ? (rawVal ? <span style={{ color: 'var(--do-accent-deep)' }}>Yes</span> : <span style={{ color: 'var(--do-muted)' }}>No</span>)
                                        : (rawVal || <span style={{ color: 'var(--do-muted)', fontStyle: 'italic' }}>Skipped</span>);
                                    return (
                                        <div key={field.id} className="do-modal__subject" style={{ background: 'var(--do-tint)' }}>
                                            <span>{field.label}</span>
                                            <strong style={{ fontSize: '0.84rem' }}>{displayVal}</strong>
                                        </div>
                                    );
                                })}
                            </div>
                        </>
                    )}
                </div>

                <div className="do-modal__foot">
                    {isEditing ? (
                        <>
                            <button type="button" className="do-btn do-btn--outline" onClick={() => setIsEditing(false)} disabled={isSaving}>
                                Cancel
                            </button>
                            <button type="button" className="do-btn do-btn--accent" onClick={handleSaveClick} disabled={isSaving}>
                                {isSaving ? <><Loader2 size={14} className="spin" /> Saving…</> : 'Save Changes'}
                            </button>
                        </>
                    ) : (
                        <>
                            <button type="button" className="do-btn do-btn--outline" onClick={onClose}>
                                Close Profile
                            </button>
                            <button type="button" className="do-btn do-btn--ink" onClick={() => setIsEditing(true)}>
                                Edit Profile
                            </button>
                        </>
                    )}
                </div>
            </div>
        </div>,
        document.body
    );
};

// ─── MAIN COMPONENT: EVENT DETAILS & SYNC ENGINE ───────────────────────────
export const EventDetailsPage: React.FC = () => {
    const { eventId } = useParams<{ eventId: string }>();
    const navigate = useNavigate();
    const [searchParams, setSearchParams] = useSearchParams();
    const toast = useToast();
    const { dockRef } = useStickyDockOffset();

    const {
        user, events, checkins: allCheckins, guests, ecosystemLoading,
        fetchEcosystemData, cohorts, learners, enrollments,
        fetchCohorts, fetchLearners, fetchEnrollments
    } = useStore();

    const [selectedGuest, setSelectedGuest] = useState<any | null>(null);

    // ─── REPORT WIZARD STATE ───
    const [showReportWizard, setShowReportWizard] = useState(false);
    const [showReportHistory, setShowReportHistory] = useState(false);

    // ─── URL-BOUND FILTERS & PAGINATION ───
    const urlSearchTerm = searchParams.get('search') || '';
    const urlSelectedDate = searchParams.get('date') || 'all';

    const [localSearchTerm, setLocalSearchTerm] = useState(urlSearchTerm);
    const [currentPage, setCurrentPage] = useState(1);
    const ITEMS_PER_PAGE = 50;

    // ─── SYNC ENGINE STATES ───
    const [showSyncModal, setShowSyncModal] = useState(false);
    const [syncMode, setSyncMode] = useState<'all_detected' | 'custom'>('all_detected');
    const [selectedCohortIds, setSelectedCohortIds] = useState<string[]>([]);
    const [syncSessionTitle, setSyncSessionTitle] = useState('');
    const [syncSessionDescription, setSyncSessionDescription] = useState('');
    const [isSyncing, setIsSyncing] = useState(false);

    useEffect(() => {
        if (fetchEcosystemData) fetchEcosystemData();
        if (fetchCohorts && cohorts.length === 0) fetchCohorts();
        if (fetchLearners && learners.length === 0) fetchLearners();
        if (fetchEnrollments && enrollments.length === 0) fetchEnrollments();
    }, [fetchEcosystemData, fetchCohorts, fetchLearners, fetchEnrollments]);

    useEffect(() => {
        const handler = setTimeout(() => {
            updateUrlParams({ search: localSearchTerm || null });
        }, 400);
        return () => clearTimeout(handler);
    }, [localSearchTerm]);

    useEffect(() => {
        setLocalSearchTerm(urlSearchTerm);
    }, [urlSearchTerm]);

    useEffect(() => {
        setCurrentPage(1);
    }, [urlSearchTerm, urlSelectedDate]);

    const updateUrlParams = useCallback((updates: Record<string, string | null>) => {
        setSearchParams(prev => {
            const newParams = new URLSearchParams(prev);
            Object.entries(updates).forEach(([key, value]) => {
                if (value === null || value === '' || value === 'all') {
                    newParams.delete(key);
                } else {
                    newParams.set(key, String(value));
                }
            });
            return newParams;
        }, { replace: true });
    }, [setSearchParams]);

    const handleClearFilters = () => {
        setLocalSearchTerm('');
        setSearchParams(new URLSearchParams(), { replace: true });
    };

    const hasActiveFilters = Boolean(urlSearchTerm || urlSelectedDate !== 'all');

    const event = useMemo(() => events.find(e => e.id === eventId) as EcosystemEvent | undefined, [events, eventId]);
    const checkins = useMemo(() => allCheckins.filter(c => c.eventId === eventId), [allCheckins, eventId]);

    const crmProfiles = useMemo(() => {
        const profiles: Record<string, any> = {};
        guests.forEach(g => {
            profiles[g.email.toLowerCase()] = g;
        });
        return profiles;
    }, [guests]);

    const handleSaveGuestProfile = async (email: string, data: any, checkinId: string) => {
        try {
            const batch = writeBatch(db);
            const normalizedEmail = email.toLowerCase().trim();

            const guestRef = doc(db, 'ecosystem_guests', normalizedEmail);
            batch.set(guestRef, {
                guestName: data.guestName,
                phone: data.phone,
                idNumber: data.idNumber,
                gender: data.gender,
                age: Number(data.age) || null,
                isYouth: data.isYouth,
                updatedAt: new Date().toISOString()
            }, { merge: true });

            if (checkinId) {
                const checkinRef = doc(db, 'event_checkins', checkinId);
                batch.update(checkinRef, {
                    guestName: data.guestName,
                    guestPhone: data.phone,
                    guestIdNumber: data.idNumber
                });
            }

            await batch.commit();
            toast.success("Profile updated successfully!");
        } catch (error) {
            console.error("Save error:", error);
            toast.error("Failed to update profile.");
        }
    };

    const getSafeTime = (ts: any) => ts?.toDate ? ts.toDate() : ts;

    const availableDates = useMemo(() => {
        const dates = checkins.map(c => moment(getSafeTime(c.timestamp)).format('YYYY-MM-DD'));
        return Array.from(new Set(dates)).sort();
    }, [checkins]);

    const filteredCheckins = useMemo(() => {
        return checkins.filter(c => {
            const matchesSearch =
                c.guestName?.toLowerCase().includes(urlSearchTerm.toLowerCase()) ||
                c.guestEmail?.toLowerCase().includes(urlSearchTerm.toLowerCase());

            const checkinDate = moment(getSafeTime(c.timestamp)).format('YYYY-MM-DD');
            const matchesDate = urlSelectedDate === 'all' || checkinDate === urlSelectedDate;

            return matchesSearch && matchesDate;
        });
    }, [checkins, urlSearchTerm, urlSelectedDate]);

    const totalPages = Math.max(1, Math.ceil(filteredCheckins.length / ITEMS_PER_PAGE));
    const safePage = Math.min(currentPage, totalPages);
    const paginatedCheckins = filteredCheckins.slice((safePage - 1) * ITEMS_PER_PAGE, safePage * ITEMS_PER_PAGE);

    const { displayCount, displayLabel, displayPercent } = useMemo(() => {
        if (!event?.maxCapacity || event.maxCapacity <= 0) {
            return { displayCount: filteredCheckins.length, displayLabel: "Total Attendees", displayPercent: 0 };
        }

        if (urlSelectedDate !== 'all') {
            const percent = Math.min(100, Math.round((filteredCheckins.length / event.maxCapacity) * 100));
            return {
                displayCount: filteredCheckins.length,
                displayLabel: `Attendees (${moment(urlSelectedDate).format('D MMM')})`,
                displayPercent: percent
            };
        } else {
            const activeDaysCount = availableDates.length || 1;
            const avgDailyAttendees = Math.round(checkins.length / activeDaysCount);
            const avgPercent = Math.min(100, Math.round((avgDailyAttendees / event.maxCapacity) * 100));

            return {
                displayCount: avgDailyAttendees,
                displayLabel: "Avg Daily Attendees",
                displayPercent: avgPercent
            };
        }
    }, [checkins, filteredCheckins, event?.maxCapacity, urlSelectedDate, availableDates]);

    const genderStats = useMemo(() => {
        let male = 0;
        let female = 0;
        let unknown = 0;
        filteredCheckins.forEach(c => {
            const email = c.guestEmail?.toLowerCase() || '';
            const profile = crmProfiles[email] || {};
            const gender = profile.gender;
            if (gender === 'Male') male++;
            else if (gender === 'Female') female++;
            else unknown++;
        });
        return { male, female, unknown };
    }, [filteredCheckins, crmProfiles]);

    // AUTO-DETECT COHORTS THAT HAVE ATTENDING LEARNERS IN THIS EVENT
    const detectedCohortStats = useMemo(() => {
        const checkedInEmails = new Set(filteredCheckins.map(c => String(c.guestEmail || '').toLowerCase().trim()));
        const cohortMap = new Map<string, { cohort: any; count: number; learnerIds: Set<string> }>();

        learners.forEach(learner => {
            const email = String(learner.email || learner.demographics?.learnerEmailAddress || '').toLowerCase().trim();
            if (email && checkedInEmails.has(email)) {
                const cId = learner.cohortId;
                if (cId) {
                    const matchedCohort = cohorts.find(c => c.id === cId);
                    if (matchedCohort && !matchedCohort.isArchived) {
                        if (!cohortMap.has(cId)) {
                            cohortMap.set(cId, { cohort: matchedCohort, count: 0, learnerIds: new Set() });
                        }
                        const entry = cohortMap.get(cId)!;
                        if (!entry.learnerIds.has(learner.id)) {
                            entry.learnerIds.add(learner.id);
                            entry.count++;
                        }
                    }
                }
            }
        });

        return Array.from(cohortMap.values());
    }, [filteredCheckins, learners, cohorts]);

    const handleOpenSyncModal = () => {
        setSyncSessionTitle(event?.eventName || '');
        setSyncSessionDescription('Automatically synced from Ecosystem Workshop Check-ins.');
        setSyncMode('all_detected');

        const autoDetectedIds = detectedCohortStats.map(d => d.cohort.id);
        setSelectedCohortIds(autoDetectedIds);
        setShowSyncModal(true);
    };

    const toggleCohortSelection = (cohortId: string) => {
        setSelectedCohortIds(prev =>
            prev.includes(cohortId) ? prev.filter(id => id !== cohortId) : [...prev, cohortId]
        );
    };

    // MULTI-COHORT DUAL-WRITE SYNC ENGINE (8 HOURS CREDIT + METADATA)
    const executeCohortSync = async () => {
        const targetCohortList = syncMode === 'all_detected'
            ? detectedCohortStats.map(d => d.cohort.id)
            : selectedCohortIds;

        if (targetCohortList.length === 0) return toast.error("Please select at least one target cohort to sync.");
        setIsSyncing(true);

        try {
            const batch = writeBatch(db);
            const EIGHT_HOURS_MINUTES = 480;

            const checkinsByDate: Record<string, any[]> = {};
            filteredCheckins.forEach(c => {
                const email = String(c.guestEmail || '').toLowerCase().trim();
                if (!email) return;

                const checkinDate = moment(getSafeTime(c.timestamp)).format('YYYY-MM-DD');
                if (!checkinsByDate[checkinDate]) checkinsByDate[checkinDate] = [];
                checkinsByDate[checkinDate].push(c);
            });

            const uniqueDates = Object.keys(checkinsByDate).sort();
            if (uniqueDates.length === 0) {
                setIsSyncing(false);
                return toast.error("No valid check-in dates found to sync.");
            }

            let grandTotalPresencesSynced = 0;

            targetCohortList.forEach(targetCohortId => {
                const cohortEnrollments = enrollments.filter(e => e.cohortId === targetCohortId);
                const cohortLearnerIds = cohortEnrollments.map(e => e.learnerId);
                const cohortLearners = learners.filter(l => cohortLearnerIds.includes(l.id) || l.cohortId === targetCohortId);

                if (cohortLearners.length === 0) return;

                uniqueDates.forEach(syncDate => {
                    const dayCheckins = checkinsByDate[syncDate];
                    const attendedEmails = new Set(dayCheckins.map(c => String(c.guestEmail || '').toLowerCase().trim()));

                    let dailyPresentCount = 0;
                    const syntheticRawZoomData: any[] = [];

                    cohortLearners.forEach(learner => {
                        const email = String(learner.email || learner.demographics?.learnerEmailAddress || '').toLowerCase().trim();
                        const isPresent = attendedEmails.has(email);

                        if (isPresent) {
                            dailyPresentCount++;
                            grandTotalPresencesSynced++;

                            syntheticRawZoomData.push({
                                name: learner.fullName || crmProfiles[email]?.guestName || "Unknown Guest",
                                email: email,
                                duration: EIGHT_HOURS_MINUTES,
                                sessions: [{
                                    duration: EIGHT_HOURS_MINUTES,
                                    tabName: syncDate.replace(/-/g, '_')
                                }]
                            });

                            const dailyLogbookRef = doc(db, 'attendance', `${targetCohortId}_${syncDate}_${learner.id}`);
                            batch.set(dailyLogbookRef, {
                                cohortId: targetCohortId,
                                learnerId: learner.id,
                                date: syncDate,
                                status: 'Present - Workshop',
                                hoursCredited: 8,
                                isEcosystemEvent: true,
                                eventDetails: {
                                    id: event?.id,
                                    title: event?.eventName || 'Curriculum Workshop',
                                    type: event?.eventType || 'Workshop',
                                    location: event?.location || 'Offsite / Hub',
                                    syncedAt: new Date().toISOString()
                                },
                                notes: `Event Credit (8h Full Day): ${event?.eventName || 'Workshop'}`,
                                syncedFromEventId: event?.id,
                                updatedAt: new Date().toISOString()
                            }, { merge: true });
                        }

                        const recId = `${targetCohortId}_${syncDate}_${learner.id}`;
                        const recRef = doc(db, 'attendance_records', recId);

                        batch.set(recRef, {
                            cohortId: targetCohortId,
                            learnerId: learner.id,
                            sessionDate: syncDate,
                            status: isPresent ? 'Present' : 'Absent',
                            actualDuration: isPresent ? EIGHT_HOURS_MINUTES : 0,
                            updatedAt: new Date().toISOString(),
                            source: 'ecosystem_sync',
                            eventId: event?.id
                        }, { merge: true });
                    });

                    const logId = `${targetCohortId}_${syncDate}_ecosystem_${event?.id}`;
                    const logRef = doc(db, 'attendance_logs', logId);

                    const dayLabel = uniqueDates.length > 1 ? ` (Day ${uniqueDates.indexOf(syncDate) + 1})` : '';
                    const baseTitle = syncSessionTitle.trim() || event?.eventName || 'Ecosystem Event';

                    batch.set(logRef, {
                        cohortId: targetCohortId,
                        sessionDate: `${syncDate}T00:00:00.000Z`,
                        sessionTitle: `${baseTitle}${dayLabel}`.trim(),
                        sessionDescription: syncSessionDescription.trim() || `Full 8-Hour Day credited from Event: ${event?.eventName}`,
                        expectedDuration: EIGHT_HOURS_MINUTES,
                        totalEnrolled: cohortLearners.length,
                        totalPresent: dailyPresentCount,
                        totalAbsent: cohortLearners.length - dailyPresentCount,
                        totalPartial: 0,
                        createdAt: new Date().toISOString(),
                        isBootcamp: true,
                        importVersion: 1,
                        isEcosystem: true,
                        sourceEventId: event?.id,
                        rawZoomData: syntheticRawZoomData,
                        totalDaySessions: 1
                    }, { merge: true });
                });
            });

            await batch.commit();

            toast.success(`Multi-Cohort Sync Complete! Synced ${grandTotalPresencesSynced} presences across ${targetCohortList.length} cohort(s) for ${uniqueDates.length} day(s).`);
            setShowSyncModal(false);
            setSelectedCohortIds([]);
            setSyncSessionTitle('');
            setSyncSessionDescription('');
        } catch (error: any) {
            console.error("Multi-Cohort Sync Error:", error);
            toast.error(error.message || "Failed to execute multi-cohort sync.");
        } finally {
            setIsSyncing(false);
        }
    };

    const exportToCSV = () => {
        if (filteredCheckins.length === 0) {
            toast.error("No records to export.");
            return;
        }

        const escapeCSV = (str: any) => `"${String(str || '').replace(/"/g, '""')}"`;

        const headers = [
            "Guest Name", "Email", "Mobile Number", "ID/Passport Number", "Gender",
            "Age", "Is Youth (18-35)", "POPIA Consent", "Marketing Opt-In", "Check-in Time", "Date"
        ];

        const customFieldKeys = event?.guestFormBlueprint?.map(f => f.label) || [];
        const fullHeaders = [...headers, ...customFieldKeys];

        const rows = filteredCheckins.map(c => {
            const safeTime = getSafeTime(c.timestamp);
            const profile = crmProfiles[c.guestEmail?.toLowerCase() || ''] || {};

            const baseData = [
                escapeCSV(c.guestName),
                escapeCSV(c.guestEmail),
                escapeCSV(profile.phone || c.guestPhone || 'N/A'),
                escapeCSV(profile.idNumber || c.guestIdNumber || 'N/A'),
                escapeCSV(profile.gender || 'N/A'),
                escapeCSV(profile.age ? String(profile.age) : 'N/A'),
                escapeCSV(profile.isYouth ? 'Yes' : 'No'),
                escapeCSV(profile.popiaConsent ? 'Yes' : 'No'),
                escapeCSV(profile.marketingOptIn ? 'Yes' : 'No'),
                escapeCSV(moment(safeTime).format('HH:mm:ss')),
                escapeCSV(moment(safeTime).format('YYYY-MM-DD'))
            ];

            const customData = event?.guestFormBlueprint?.map(f => {
                const answer = c.responses?.[f.id];
                const formattedAnswer = typeof answer === 'boolean' ? (answer ? 'Yes' : 'No') : (answer || 'N/A');
                return escapeCSV(formattedAnswer);
            }) || [];

            return [...baseData, ...customData].join(",");
        });

        const csvContent = [fullHeaders.map(escapeCSV).join(","), ...rows].join("\n");
        const blob = new Blob([csvContent], { type: 'text/csv;charset=utf-8;' });
        const url = URL.createObjectURL(blob);
        const link = document.createElement("a");
        link.setAttribute("href", url);
        link.setAttribute("download", `Roster_${event?.eventName?.replace(/\s+/g, '_')}_${urlSelectedDate === 'all' ? 'All_Dates' : urlSelectedDate}.csv`);
        link.click();
        toast.success("Roster exported to CSV successfully.");
    };

    if (ecosystemLoading || !event) {
        return (
            <div className="cdp-layout">
                <Sidebar role={user?.role} currentNav="ecosystem" onLogout={() => navigate('/login')} />
                <main className="cdp-main cdp-main--centered">
                    {ecosystemLoading ? (
                        <div className="cdp-loading-state">
                            <Loader2 size={40} className="cdp-spinner" color="var(--mlab-blue)" />
                            <span className="cdp-loading-state__label">Loading Event Data...</span>
                        </div>
                    ) : (
                        <div style={{ textAlign: 'center', color: 'var(--mlab-grey)' }}>
                            <h2>Event Not Found</h2>
                            <button className="do-btn do-btn--outline" onClick={() => navigate(-1)} style={{ marginTop: '1rem' }}>
                                Return to Ecosystem
                            </button>
                        </div>
                    )}
                </main>
            </div>
        );
    }

    const femalePct = filteredCheckins.length > 0 ? Math.round((genderStats.female / filteredCheckins.length) * 100) : 0;
    const activeDaysVal = urlSelectedDate === 'all' ? (availableDates.length || 1) : 1;

    return (
        <div className="cdp-layout">
            <ToastContainer toasts={toast.toasts} onClose={toast.closeToast} />
            <Sidebar role={user?.role} currentNav="ecosystem" setCurrentNav={nav => navigate(`/admin?tab=${nav}`)} onLogout={() => navigate('/login')} />

            {selectedGuest && (
                <GuestDetailsModal
                    guest={selectedGuest}
                    crmProfile={crmProfiles[selectedGuest.guestEmail?.toLowerCase() || '']}
                    event={event}
                    onClose={() => setSelectedGuest(null)}
                    onSave={handleSaveGuestProfile}
                />
            )}

            {showReportWizard && (
                <AIReportWizardModal
                    event={event}
                    checkins={checkins}
                    crmProfiles={crmProfiles}
                    onClose={() => setShowReportWizard(false)}
                />
            )}

            {showReportHistory && (
                <ReportHistoryModal
                    eventId={event.id}
                    eventName={event.eventName}
                    onClose={() => setShowReportHistory(false)}
                />
            )}

            {/* MULTI-COHORT SYNC MODAL */}
            {showSyncModal && createPortal(
                <div className="do-page do-modal-overlay" onClick={() => setShowSyncModal(false)}>
                    <div className="do-modal do-t-info" onClick={e => e.stopPropagation()} style={{ maxWidth: 620 }}>
                        <div className="do-modal__head">
                            <div className="do-card__icon"><UploadCloud size={18} /></div>
                            <div className="do-modal__titles">
                                <h2>Sync Attendance to Cohorts</h2>
                                <p>Push verified event check-ins directly to cohort compliance registers.</p>
                            </div>
                            <button className="do-modal__close" type="button" onClick={() => setShowSyncModal(false)}>
                                <X size={16} />
                            </button>
                        </div>

                        <div className="do-modal__body" style={{ maxHeight: '75vh', overflowY: 'auto' }}>
                            <div className="do-modal__subject" style={{ borderLeftColor: 'var(--do-ink)', background: 'var(--do-tint)' }}>
                                <span>Sync Summary & Cohort Detection</span>
                                <p style={{ margin: '4px 0 0', fontSize: '0.8rem', color: 'var(--do-ink)', lineHeight: 1.5 }}>
                                    Pushing <strong>{filteredCheckins.length}</strong> check-ins across <strong>{urlSelectedDate !== 'all' ? '1 day' : `${availableDates.length} day(s)`}</strong>. Matched learners will receive an <strong>8-Hour Full Day Credit (Present - Workshop)</strong> on their compliance logbooks.
                                </p>
                            </div>

                            <div className="do-modal__field">
                                <label>Target Cohort Sync Scope</label>

                                <label
                                    style={{
                                        display: 'flex',
                                        alignItems: 'center',
                                        gap: 10,
                                        padding: '10px 12px',
                                        background: syncMode === 'all_detected' ? 'var(--do-accent-bg)' : 'var(--do-canvas)',
                                        border: `1px solid ${syncMode === 'all_detected' ? 'var(--do-accent-deep)' : 'var(--do-line)'}`,
                                        cursor: 'pointer'
                                    }}
                                >
                                    <input
                                        type="radio"
                                        name="syncScope"
                                        checked={syncMode === 'all_detected'}
                                        onChange={() => {
                                            setSyncMode('all_detected');
                                            setSelectedCohortIds(detectedCohortStats.map(d => d.cohort.id));
                                        }}
                                        style={{ accentColor: 'var(--do-ink)' }}
                                    />
                                    <div>
                                        <div style={{ fontSize: '0.82rem', fontWeight: 700, color: 'var(--do-accent-deep)' }}>
                                            All Cohorts with Attending Learners ({detectedCohortStats.length} Detected)
                                        </div>
                                        <div style={{ fontSize: '0.72rem', color: 'var(--do-muted)' }}>
                                            Automatically syncs to every active cohort that has attending learners present in this event.
                                        </div>
                                    </div>
                                </label>

                                <label
                                    style={{
                                        display: 'flex',
                                        alignItems: 'center',
                                        gap: 10,
                                        padding: '10px 12px',
                                        background: syncMode === 'custom' ? 'var(--do-tint)' : 'var(--do-canvas)',
                                        border: `1px solid ${syncMode === 'custom' ? 'var(--do-ink)' : 'var(--do-line)'}`,
                                        cursor: 'pointer'
                                    }}
                                >
                                    <input
                                        type="radio"
                                        name="syncScope"
                                        checked={syncMode === 'custom'}
                                        onChange={() => setSyncMode('custom')}
                                        style={{ accentColor: 'var(--do-ink)' }}
                                    />
                                    <div>
                                        <div style={{ fontSize: '0.82rem', fontWeight: 700, color: 'var(--do-ink)' }}>
                                            Select Specific Cohorts Manually
                                        </div>
                                        <div style={{ fontSize: '0.72rem', color: 'var(--do-muted)' }}>
                                            Choose manually from a list of active cohorts.
                                        </div>
                                    </div>
                                </label>

                                {syncMode === 'custom' && (
                                    <div style={{ display: 'flex', flexDirection: 'column', gap: 6, maxHeight: 165, overflowY: 'auto', background: 'var(--do-surface)', border: '1px solid var(--do-line)', padding: 8 }}>
                                        {cohorts.filter(c => !c.isArchived).map(c => {
                                            const isChecked = selectedCohortIds.includes(c.id);
                                            const detectedInfo = detectedCohortStats.find(d => d.cohort.id === c.id);

                                            return (
                                                <label
                                                    key={c.id}
                                                    style={{
                                                        display: 'flex',
                                                        alignItems: 'center',
                                                        justifyContent: 'space-between',
                                                        padding: '6px 10px',
                                                        background: isChecked ? 'var(--do-tint)' : 'var(--do-surface)',
                                                        border: `1px solid ${isChecked ? 'var(--do-ink)' : 'var(--do-line)'}`,
                                                        cursor: 'pointer'
                                                    }}
                                                >
                                                    <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                                                        <input
                                                            type="checkbox"
                                                            checked={isChecked}
                                                            onChange={() => toggleCohortSelection(c.id)}
                                                            style={{ accentColor: 'var(--do-ink)' }}
                                                        />
                                                        <span style={{ fontSize: '0.8rem', fontWeight: 600, color: 'var(--do-ink)' }}>{c.name}</span>
                                                    </div>
                                                    {detectedInfo && (
                                                        <span className="do-status do-t-violet">{detectedInfo.count} matched</span>
                                                    )}
                                                </label>
                                            );
                                        })}
                                    </div>
                                )}
                            </div>

                            <div className="do-modal__field">
                                <label>Custom Session Title</label>
                                <input
                                    type="text"
                                    className="do-field"
                                    style={{ width: '100%', height: 38 }}
                                    placeholder="Enter the title for the register"
                                    value={syncSessionTitle}
                                    onChange={e => setSyncSessionTitle(e.target.value)}
                                    maxLength={100}
                                />
                            </div>

                            <div className="do-modal__field">
                                <label>Session Description</label>
                                <textarea
                                    placeholder="Enter a description for this session..."
                                    rows={2}
                                    value={syncSessionDescription}
                                    onChange={e => setSyncSessionDescription(e.target.value)}
                                    style={{ resize: 'vertical' }}
                                />
                            </div>
                        </div>

                        <div className="do-modal__foot">
                            <button type="button" className="do-btn do-btn--outline" onClick={() => setShowSyncModal(false)} disabled={isSyncing}>
                                Cancel
                            </button>
                            <button
                                type="button"
                                className="do-btn do-btn--accent"
                                onClick={executeCohortSync}
                                disabled={isSyncing || (syncMode === 'custom' && selectedCohortIds.length === 0)}
                            >
                                {isSyncing ? (
                                    <><Loader2 size={14} className="spin" /> Executing Sync…</>
                                ) : (
                                    <><Send size={13} /> Push to {syncMode === 'all_detected' ? detectedCohortStats.length : selectedCohortIds.length} Cohort Register(s)</>
                                )}
                            </button>
                        </div>
                    </div>
                </div>,
                document.body
            )}

            <main className="cdp-main" style={{ padding: 0, background: 'var(--do-canvas)' }}>
                <div className="do-page do-reg-page">
                    {/* ── LAYER 1 · HERO ── */}
                    <header className="do-hero">
                        <div className="do-hero__left">
                            <div className="do-hero__icon"><Calendar size={28} /></div>
                            <div>
                                <div style={{ display: 'flex', alignItems: 'center', gap: 10, marginBottom: 4 }}>
                                    <button type="button" className="do-hero__back" onClick={() => navigate(-1)}>
                                        <ChevronLeft size={13} /> Back to Ecosystem
                                    </button>
                                    <span className="do-hero__eyebrow" style={{ margin: 0 }}>Event Roster & Impact</span>
                                </div>
                                <h1 className="do-hero__title">{event.eventName}</h1>
                                <p className="do-hero__sub">
                                    {event.location.split(',')[0]}
                                    {event.eventType ? ` · ${event.eventType}` : ''}
                                    {` · ${checkins.length} Total Scan${checkins.length !== 1 ? 's' : ''}`}
                                </p>
                            </div>
                        </div>

                        <div className="do-hero__right">
                            <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
                                <span className="do-pill is-ok">
                                    <UserCheck size={12} /> Roster Management
                                </span>
                                <NotificationBell />
                            </div>

                            <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap', justifyContent: 'flex-end' }}>
                                <button type="button" className="do-btn do-btn--accent" onClick={() => setShowReportWizard(true)}>
                                    <Sparkles size={13} /> Generate AI Report
                                </button>
                                <button type="button" className="do-btn do-btn--hero-ghost" onClick={() => setShowReportHistory(true)}>
                                    <FileText size={13} /> Report History
                                </button>
                                <button type="button" className="do-btn do-btn--hero-ghost" onClick={handleOpenSyncModal}>
                                    <UploadCloud size={13} /> Sync to Cohort
                                </button>
                                <button type="button" className="do-btn do-btn--hero-ghost" onClick={exportToCSV}>
                                    <DownloadCloud size={13} /> Export Roster
                                </button>
                                <button type="button" className="do-btn do-btn--hero-ghost" onClick={() => window.open(`/event-kiosk/${event.id}`, '_blank')}>
                                    <QrCode size={13} /> TV Kiosk
                                </button>
                            </div>
                        </div>
                    </header>

                    {/* ── LAYER 2 · FLOATING KPI CARDS ── */}
                    <section className="do-actions" aria-label="Event Attendance Metrics">
                        <EventStatCard
                            index={0}
                            tone="info"
                            icon={<Users size={18} />}
                            label={displayLabel}
                            status={`${displayPercent}% capacity`}
                            value={displayCount}
                            pct={displayPercent}
                            ofText={event.maxCapacity ? `of ${event.maxCapacity} max` : 'attendees'}
                            hint={`${activeDaysVal} active day${activeDaysVal !== 1 ? 's' : ''} · ${checkins.length} total check-ins`}
                        />
                        <EventStatCard
                            index={1}
                            tone="ok"
                            icon={<Clock size={18} />}
                            label="Daily Capacity Usage"
                            status={displayPercent >= 80 ? 'High turnout' : 'Active'}
                            value={`${displayPercent}%`}
                            pct={displayPercent}
                            ofText="utilization"
                            hint={`${detectedCohortStats.length} active cohort${detectedCohortStats.length !== 1 ? 's' : ''} detected in roster`}
                        />
                        <EventStatCard
                            index={2}
                            tone="violet"
                            icon={<Users size={18} />}
                            label="Gender Breakdown"
                            status={`${femalePct}% female`}
                            value={`${genderStats.female}F / ${genderStats.male}M`}
                            pct={femalePct}
                            ofText={genderStats.unknown > 0 ? `(${genderStats.unknown} unknown)` : 'verified'}
                            hint="Filtered guest demographic split"
                        />
                    </section>

                    {/* ── LAYER 3 · STICKY CONTROL DOCK (Search & Date Filter) ── */}
                    <div ref={dockRef} className="do-sticky-dock">
                        <div className="do-toolbar" style={{ borderTop: 'none' }}>
                            <div className="do-toolbar__left" style={{ flex: 1 }}>
                                <div className="do-field" style={{ flex: '1 1 240px', maxWidth: 360 }}>
                                    <Search size={14} />
                                    <input
                                        type="text"
                                        placeholder="Search attendee name or email…"
                                        value={localSearchTerm}
                                        onChange={(e) => setLocalSearchTerm(e.target.value)}
                                        style={{ width: '100%' }}
                                    />
                                    {localSearchTerm && (
                                        <button
                                            type="button"
                                            onClick={() => setLocalSearchTerm('')}
                                            style={{ background: 'none', border: 'none', cursor: 'pointer', display: 'flex', padding: 0 }}
                                        >
                                            <X size={13} color="var(--do-muted)" />
                                        </button>
                                    )}
                                </div>

                                <div className="do-field">
                                    <Filter size={13} />
                                    <span>Event Date:</span>
                                    <select
                                        value={urlSelectedDate}
                                        onChange={(e) => updateUrlParams({ date: e.target.value })}
                                    >
                                        <option value="all">All Dates ({availableDates.length || 1})</option>
                                        {availableDates.map(d => (
                                            <option key={d} value={d}>{moment(d).format('D MMM YYYY')}</option>
                                        ))}
                                    </select>
                                </div>
                            </div>

                            <div className="do-toolbar__right">
                                {hasActiveFilters && (
                                    <button type="button" className="do-btn do-btn--crit" onClick={handleClearFilters}>
                                        <FilterX size={13} /> Clear Filters
                                    </button>
                                )}
                                <span className="do-chip">
                                    {filteredCheckins.length} Check-In{filteredCheckins.length !== 1 ? 's' : ''}
                                </span>
                            </div>
                        </div>
                    </div>

                    {/* ── LAYER 4 · EVENT CHECK-INS TABLE PANEL ── */}
                    <div className="do-panel do-panel--sticky-table">
                        <div className="do-panel__head">
                            <h3><Users size={16} /> Event Check-ins ({filteredCheckins.length})</h3>
                            <span className="do-chip">
                                Page {safePage} of {totalPages}
                            </span>
                        </div>

                        <div className="do-table-scroll">
                            <table className="mlab-table do-table--fixed">
                                <colgroup>
                                    <col style={{ width: '36%' }} />
                                    <col style={{ width: '16%' }} />
                                    {event.guestFormBlueprint?.slice(0, 2).map(f => (
                                        <col key={f.id} style={{ width: '18%' }} />
                                    ))}
                                    <col style={{ width: '12%' }} />
                                </colgroup>
                                <thead>
                                    <tr>
                                        <th>Attendee Info</th>
                                        <th>Check-In Date</th>
                                        {event.guestFormBlueprint?.slice(0, 2).map(f => (
                                            <th key={f.id}>{f.label}</th>
                                        ))}
                                        <th style={{ textAlign: 'right' }}>Action</th>
                                    </tr>
                                </thead>
                                <tbody>
                                    {paginatedCheckins.length > 0 ? paginatedCheckins.map((c) => {
                                        const safeTime = getSafeTime(c.timestamp);
                                        const profile = crmProfiles[c.guestEmail?.toLowerCase() || ''] || {};
                                        const displayPhone = profile.phone || c.guestPhone;
                                        const gender = profile.gender || 'Unknown';
                                        const genderTone: Tone = gender === 'Female' ? 'violet' : gender === 'Male' ? 'info' : 'neutral';

                                        return (
                                            <tr key={c.id} className="do-reg-row do-t-ok">
                                                <td>
                                                    <div className="do-reg-learner">
                                                        <span className="do-reg-avatar">
                                                            {c.guestName?.charAt(0)?.toUpperCase() || '?'}
                                                        </span>
                                                        <div className="do-reg-learner__meta">
                                                            <div style={{ display: 'flex', alignItems: 'center', gap: 6, minWidth: 0 }}>
                                                                <strong title={c.guestName}>{c.guestName}</strong>
                                                                <span className={`do-status do-t-${genderTone}`} style={{ padding: '1px 5px', fontSize: '0.56rem', flexShrink: 0 }}>
                                                                    {gender}
                                                                </span>
                                                            </div>
                                                            <span style={{ display: 'inline-flex', alignItems: 'center', gap: 8 }}>
                                                                <span><Mail size={10} style={{ display: 'inline', marginRight: 3 }} />{c.guestEmail}</span>
                                                                {displayPhone && (
                                                                    <span><Phone size={10} style={{ display: 'inline', marginRight: 3 }} />{displayPhone}</span>
                                                                )}
                                                            </span>
                                                        </div>
                                                    </div>
                                                </td>

                                                <td>
                                                    <div className="do-cell-stack">
                                                        <span className="do-cell-stack__main">
                                                            {moment(safeTime).format('D MMM YYYY')}
                                                        </span>
                                                        <span className="do-cell-stack__sub">
                                                            <Clock size={10} /> {moment(safeTime).format('HH:mm')}
                                                        </span>
                                                    </div>
                                                </td>

                                                {event.guestFormBlueprint?.slice(0, 2).map(f => {
                                                    const val = c.responses?.[f.id];
                                                    return (
                                                        <td key={f.id}>
                                                            {typeof val === 'boolean' ? (
                                                                <span className={`do-status ${val ? 'do-t-ok' : 'do-t-neutral'}`}>
                                                                    {val ? 'Yes' : 'No'}
                                                                </span>
                                                            ) : (
                                                                <span className="do-cell-stack__sub" title={val || ''}>
                                                                    {val || '—'}
                                                                </span>
                                                            )}
                                                        </td>
                                                    );
                                                })}

                                                <td style={{ textAlign: 'right' }}>
                                                    <div className="do-act-row">
                                                        <button
                                                            type="button"
                                                            className="do-btn do-btn--ink"
                                                            onClick={() => setSelectedGuest(c)}
                                                        >
                                                            <Eye size={12} /> Profile
                                                        </button>
                                                    </div>
                                                </td>
                                            </tr>
                                        );
                                    }) : (
                                        <tr>
                                            <td colSpan={3 + Math.min(event.guestFormBlueprint?.length || 0, 2)}>
                                                <div className="do-empty">
                                                    No attendees match your current filters.
                                                </div>
                                            </td>
                                        </tr>
                                    )}
                                </tbody>
                            </table>
                        </div>

                        {totalPages > 1 && (
                            <div className="do-pagination">
                                <span>
                                    Showing <strong>{(safePage - 1) * ITEMS_PER_PAGE + 1}</strong>–<strong>{Math.min(safePage * ITEMS_PER_PAGE, filteredCheckins.length)}</strong> of <strong>{filteredCheckins.length}</strong> attendees
                                </span>

                                <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                                    <button
                                        type="button"
                                        className="do-btn do-btn--outline"
                                        onClick={() => setCurrentPage(p => Math.max(1, p - 1))}
                                        disabled={safePage === 1}
                                    >
                                        <ChevronLeft size={14} /> Prev
                                    </button>
                                    <span style={{ fontFamily: 'var(--font-heading)', fontSize: '0.78rem', fontWeight: 700, padding: '0 6px', color: 'var(--do-ink)' }}>
                                        Page {safePage} of {totalPages}
                                    </span>
                                    <button
                                        type="button"
                                        className="do-btn do-btn--outline"
                                        onClick={() => setCurrentPage(p => Math.min(totalPages, p + 1))}
                                        disabled={safePage >= totalPages}
                                    >
                                        Next <ChevronRight size={14} />
                                    </button>
                                </div>
                            </div>
                        )}
                    </div>
                </div>
            </main>
        </div>
    );
};
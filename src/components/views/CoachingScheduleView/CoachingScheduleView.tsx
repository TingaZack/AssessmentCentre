// src/components/views/CoachingScheduleView/CoachingScheduleView.tsx

import React, { useEffect, useState, useMemo } from 'react';
import { collection, query, where, onSnapshot, doc, updateDoc, setDoc, deleteField, getDocs, addDoc } from 'firebase/firestore';
import { db } from '../../../lib/firebase';
import { useStore } from '../../../store/useStore';
import {
    Calendar, Video, MessageSquare, CheckCircle,
    Clock, X, FileText, Search,
    Trash2, UserX, Loader2, Info,
    Plus, Link, Edit3, ShieldAlert,
    Save, AlertCircle, User, Tag, Layers
} from 'lucide-react';
import { useToast, ToastContainer } from '../../common/Toast/Toast';
import { createPortal } from 'react-dom';
import moment from 'moment';
import { StatusModal, type StatusModalProps } from '../../common/StatusModal/StatusModal';
import { useStickyDockOffset } from '../../../hooks/useStickyDockOffset';
import Loader from '../../common/Loader/Loader';

import '../DashboardOverview/DashboardOverview.css';

// --- Interfaces ---
interface CoachingSession {
    id: string;
    assessorId?: string;
    assessorName?: string;
    facilitatorId?: string;
    facilitatorName?: string;
    hostId?: string;
    hostName?: string;
    learnerId: string;
    learnerName: string;
    learnerEmail?: string;
    assessmentId?: string | null;
    sessionCategory?: string;
    topic: string;
    reason?: string;
    dateTime: string;
    meetLink?: string;
    status: 'requested' | 'scheduled' | 'pending_notes' | 'completed' | 'cancelled' | 'declined' | 'missed';
    initiatedBy?: string;
    requestedBy?: string;
    createdAt?: any;
    notes?: string;
    completedAt?: string;
    requiresManualLink?: boolean;
    systemNote?: string;
    cohortId?: string;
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

const CoachingStatCard: React.FC<{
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

// ─── MANAGE SESSION MODAL (Notes & Link Editor for Staff) ───
const ManageSessionModal: React.FC<{
    session: CoachingSession;
    onClose: () => void;
    toast: any;
}> = ({ session, onClose, toast }) => {
    const [notes, setNotes] = useState(session.notes || '');
    const [meetLink, setMeetLink] = useState(session.meetLink || '');
    const [isSaving, setIsSaving] = useState(false);

    const handleSaveUpdates = async (markComplete: boolean) => {
        if (markComplete && !notes.trim()) {
            toast.error("Please enter your coaching notes before marking the session as completed.");
            return;
        }

        setIsSaving(true);
        try {
            const timestampIso = new Date().toISOString();
            const payload: any = {
                notes: notes.trim(),
                meetLink: meetLink.trim(),
                requiresManualLink: !meetLink.trim()
            };

            if (markComplete) {
                payload.status = 'completed';
                payload.completedAt = timestampIso;
            } else if (session.status === 'requested' && meetLink.trim()) {
                payload.status = 'scheduled';
            }

            await updateDoc(doc(db, 'coaching_sessions', session.id), payload);

            // BIDIRECTIONAL SYNC: AUTO-UNLOCK LINKED ASSESSMENT WITH COMPLETE REMEDIATION PAYLOAD
            if (markComplete && session.assessmentId) {
                try {
                    const subQ = query(
                        collection(db, 'learner_submissions'),
                        where('learnerId', '==', session.learnerId),
                        where('assessmentId', '==', session.assessmentId)
                    );
                    let subSnap = await getDocs(subQ);

                    if (subSnap.empty) {
                        const subQAuth = query(
                            collection(db, 'learner_submissions'),
                            where('authUid', '==', session.learnerId),
                            where('assessmentId', '==', session.assessmentId)
                        );
                        subSnap = await getDocs(subQAuth);
                    }

                    if (!subSnap.empty) {
                        const submissionDoc = subSnap.docs[0];
                        const subData = submissionDoc.data();

                        const historyRef = doc(collection(db, 'learner_submissions', submissionDoc.id, 'history'));
                        await setDoc(historyRef, {
                            ...subData,
                            archivedAt: timestampIso,
                            snapshotReason: `Remediation via Coaching Schedule`,
                            coachingLog: {
                                date: timestampIso,
                                notes: notes.trim(),
                                facilitatorId: session.facilitatorId || session.assessorId || '',
                                facilitatorName: session.facilitatorName || session.assessorName || 'Educator',
                                acknowledged: false
                            }
                        });

                        await updateDoc(doc(db, 'learner_submissions', submissionDoc.id), {
                            status: 'not_started',
                            startedAt: deleteField(),
                            competency: deleteField(),
                            grading: deleteField(),
                            moderation: deleteField(),
                            submittedAt: deleteField(),
                            learnerDeclaration: deleteField(),
                            coachingRequested: deleteField(),
                            coachingRequestedAt: deleteField(),
                            isTerminated: deleteField(),
                            terminatedAt: deleteField(),
                            terminationReason: deleteField(),
                            invigilationBreached: deleteField(),
                            isMissed: deleteField(),
                            missedAt: deleteField(),
                            timeExpired: deleteField(),
                            hasOverride: true,
                            overrideUnlock: true,
                            attemptNumber: (subData.attemptNumber || 1) + 1,
                            lastStaffEditAt: timestampIso,
                            remediationDate: timestampIso,
                            remediationNotes: notes.trim(),
                            remediatedBy: session.facilitatorId || session.assessorId || '',
                            remediatedAt: timestampIso,
                            latestCoachingLog: {
                                date: timestampIso,
                                notes: notes.trim(),
                                facilitatorId: session.facilitatorId || session.assessorId || '',
                                facilitatorName: session.facilitatorName || session.assessorName || 'Educator',
                                acknowledged: false
                            }
                        });

                        toast.success("Session saved & linked assessment auto-unlocked!");
                        onClose();
                        return;
                    }
                } catch (unlockErr) {
                    console.error("Auto-unlock failed:", unlockErr);
                    toast.success("Session saved, but auto-unlocking the assessment failed.");
                    onClose();
                    return;
                }
            }

            toast.success(markComplete ? "Session completed and notes saved!" : "Session details updated successfully!");
            onClose();
        } catch (err: any) {
            toast.error("Failed to save updates: " + err.message);
        } finally {
            setIsSaving(false);
        }
    };

    return createPortal(
        <div className="do-page do-modal-overlay" onClick={onClose}>
            <div className="do-modal do-t-info" onClick={e => e.stopPropagation()} style={{ maxWidth: 580 }}>
                <div className="do-modal__head">
                    <div className="do-card__icon"><Edit3 size={18} /></div>
                    <div className="do-modal__titles">
                        <h2>Manage Support Session</h2>
                        <p>{session.learnerName} · {moment(session.dateTime).format('DD MMM YYYY, HH:mm')}</p>
                    </div>
                    <button type="button" className="do-modal__close" onClick={onClose} disabled={isSaving}>
                        <X size={16} />
                    </button>
                </div>

                <div className="do-modal__body" style={{ maxHeight: '75vh', overflowY: 'auto' }}>
                    {session.requiresManualLink && !session.meetLink && (
                        <div className="do-status do-t-crit" style={{ width: '100%', whiteSpace: 'normal', padding: '8px 12px', lineHeight: 1.45 }}>
                            <ShieldAlert size={15} style={{ flexShrink: 0 }} />
                            <span><strong>Action Required:</strong> Please attach a Google Meet or Zoom link below to schedule this session.</span>
                        </div>
                    )}

                    <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 10 }}>
                        <div className="do-modal__subject">
                            <span>Learner</span>
                            <strong>{session.learnerName}</strong>
                        </div>
                        <div className="do-modal__subject">
                            <span>Topic</span>
                            <strong>{session.topic}</strong>
                        </div>
                    </div>

                    <div className="do-modal__field">
                        <label>Meeting Link (Google Meet / Zoom)</label>
                        <div className="do-field" style={{ width: '100%', height: 38 }}>
                            <Link size={14} />
                            <input
                                type="url"
                                placeholder="Paste https://meet.google.com/... link here"
                                value={meetLink}
                                onChange={e => setMeetLink(e.target.value)}
                                style={{ width: '100%' }}
                            />
                        </div>
                    </div>

                    <div className="do-modal__field">
                        <label>Post-Session Coaching Notes</label>
                        <textarea
                            rows={5}
                            placeholder="Detail what was discussed, what the learner struggled with, and agreed next steps..."
                            value={notes}
                            onChange={e => setNotes(e.target.value)}
                            style={{ resize: 'vertical' }}
                        />
                    </div>
                </div>

                <div className="do-modal__foot" style={{ justifyContent: 'space-between' }}>
                    <button type="button" className="do-btn do-btn--outline" onClick={onClose} disabled={isSaving}>
                        Cancel
                    </button>
                    <div style={{ display: 'flex', gap: 8 }}>
                        <button type="button" className="do-btn do-btn--outline" onClick={() => handleSaveUpdates(false)} disabled={isSaving}>
                            {isSaving ? <Loader2 size={13} className="spin" /> : <Save size={13} />} Save Details
                        </button>
                        <button type="button" className="do-btn do-btn--accent" onClick={() => handleSaveUpdates(true)} disabled={isSaving}>
                            {isSaving ? <Loader2 size={13} className="spin" /> : <CheckCircle size={13} />} Mark Completed
                        </button>
                    </div>
                </div>
            </div>
        </div>,
        document.body
    );
};

// ─── LEARNER REQUEST COACHING MODAL ───
const LearnerRequestModal: React.FC<{
    user: any;
    myLearnerDoc: any;
    cohorts: any[];
    onClose: () => void;
    toast: any;
}> = ({ user, myLearnerDoc, cohorts, onClose, toast }) => {
    const [topic, setTopic] = useState('');
    const [reason, setReason] = useState('');
    const [preferredDate, setPreferredDate] = useState('');
    const [isSubmitting, setIsSubmitting] = useState(false);

    const handleLearnerSubmit = async () => {
        if (!topic.trim()) {
            toast.warning("Please provide a topic or subject for the coaching session.");
            return;
        }

        setIsSubmitting(true);
        try {
            const learnerName = user?.fullName || myLearnerDoc?.fullName || 'Learner';
            const learnerId = myLearnerDoc?.idNumber || myLearnerDoc?.id || user?.uid;
            const cohortId = myLearnerDoc?.cohortId || (cohorts.length > 0 ? cohorts[0].id : '');

            await addDoc(collection(db, 'coaching_sessions'), {
                topic: topic.trim(),
                reason: reason.trim(),
                sessionCategory: 'Academic Support & Remediation',
                dateTime: preferredDate ? new Date(preferredDate).toISOString() : new Date().toISOString(),
                status: 'requested',
                learnerId: learnerId,
                learnerName: learnerName,
                learnerEmail: user?.email || myLearnerDoc?.email || '',
                cohortId: cohortId,
                assessorId: 'Unassigned Staff',
                assessorName: 'Unassigned Facilitator',
                requestedBy: user?.uid,
                createdAt: new Date().toISOString()
            });

            toast.success("Coaching request submitted successfully!");
            onClose();
        } catch (err: any) {
            console.error("Create coaching error:", err);
            toast.error("Failed to submit coaching request: " + err.message);
        } finally {
            setIsSubmitting(false);
        }
    };

    return createPortal(
        <div className="do-page do-modal-overlay" onClick={onClose}>
            <div className="do-modal do-t-ok" onClick={e => e.stopPropagation()} style={{ maxWidth: 500 }}>
                <div className="do-modal__head">
                    <div className="do-card__icon"><MessageSquare size={18} /></div>
                    <div className="do-modal__titles">
                        <h2>Request 1-on-1 Coaching</h2>
                        <p>Schedule an academic or remediation session with a facilitator.</p>
                    </div>
                    <button type="button" className="do-modal__close" onClick={onClose} disabled={isSubmitting}>
                        <X size={16} />
                    </button>
                </div>

                <div className="do-modal__body">
                    <div className="do-modal__field">
                        <label>Session Topic / Subject <em>*</em></label>
                        <input
                            type="text"
                            className="do-field"
                            style={{ width: '100%', height: 38 }}
                            value={topic}
                            onChange={e => setTopic(e.target.value)}
                            placeholder="e.g. Guidance on Module 2 Practical Assessment"
                        />
                    </div>

                    <div className="do-modal__field">
                        <label>Specific Questions / Reasons</label>
                        <textarea
                            rows={3}
                            value={reason}
                            onChange={e => setReason(e.target.value)}
                            placeholder="Explain what concepts or topics you would like assistance with..."
                            style={{ resize: 'vertical' }}
                        />
                    </div>

                    <div className="do-modal__field">
                        <label>Preferred Date &amp; Time</label>
                        <input
                            type="datetime-local"
                            className="do-field"
                            style={{ width: '100%', height: 38 }}
                            value={preferredDate}
                            onChange={e => setPreferredDate(e.target.value)}
                        />
                    </div>
                </div>

                <div className="do-modal__foot">
                    <button type="button" className="do-btn do-btn--outline" onClick={onClose} disabled={isSubmitting}>
                        Cancel
                    </button>
                    <button type="button" className="do-btn do-btn--accent" onClick={handleLearnerSubmit} disabled={isSubmitting}>
                        {isSubmitting ? <><Loader2 size={13} className="spin" /> Submitting…</> : <><CheckCircle size={13} /> Submit Request</>}
                    </button>
                </div>
            </div>
        </div>,
        document.body
    );
};

// ─── STAFF CREATE SESSION MODAL ───
const StaffCreateSessionModal: React.FC<{
    user: any;
    learners: any[];
    onClose: () => void;
    toast: any;
}> = ({ user, learners, onClose, toast }) => {
    const [selectedLearnerId, setSelectedLearnerId] = useState('');
    const [category, setCategory] = useState('Academic Support & Remediation');
    const [topic, setTopic] = useState('');
    const [dateTime, setDateTime] = useState('');
    const [meetLink, setMeetLink] = useState('');
    const [isSaving, setIsSaving] = useState(false);

    const activeLearners = useMemo(() => {
        return [...learners]
            .filter(l => l.fullName && !l.isArchived)
            .sort((a, b) => a.fullName.localeCompare(b.fullName));
    }, [learners]);

    const handleSubmit = async () => {
        if (!selectedLearnerId || !dateTime || !topic) {
            toast.error("Please fill in all required fields.");
            return;
        }

        const learner = activeLearners.find(l => l.id === selectedLearnerId || l.learnerId === selectedLearnerId);
        if (!learner) {
            toast.error("Selected learner not found.");
            return;
        }

        setIsSaving(true);
        try {
            const newSessionRef = doc(collection(db, 'coaching_sessions'));
            await setDoc(newSessionRef, {
                assessorId: user.uid,
                assessorName: user.fullName || 'Staff Member',
                facilitatorId: user.uid,
                facilitatorName: user.fullName || 'Staff Member',
                learnerId: learner.learnerId || learner.idNumber || learner.id,
                learnerName: learner.fullName,
                learnerEmail: learner.email || '',
                cohortId: learner.cohortId || '',
                assessmentId: null,
                sessionCategory: category,
                topic: topic.trim(),
                dateTime: new Date(dateTime).toISOString(),
                meetLink: meetLink.trim(),
                requiresManualLink: !meetLink.trim(),
                status: meetLink.trim() ? 'scheduled' : 'requested',
                initiatedBy: user.uid,
                createdAt: new Date().toISOString()
            });

            toast.success("Coaching session created successfully!");
            onClose();
        } catch (err: any) {
            toast.error("Failed to schedule session: " + err.message);
        } finally {
            setIsSaving(false);
        }
    };

    return createPortal(
        <div className="do-page do-modal-overlay" onClick={onClose}>
            <div className="do-modal do-t-info" onClick={e => e.stopPropagation()} style={{ maxWidth: 560 }}>
                <div className="do-modal__head">
                    <div className="do-card__icon"><Calendar size={18} /></div>
                    <div className="do-modal__titles">
                        <h2>Schedule Support Session</h2>
                        <p>Allocate a 1-on-1 coaching or remediation meeting with a learner.</p>
                    </div>
                    <button type="button" className="do-modal__close" onClick={onClose} disabled={isSaving}>
                        <X size={16} />
                    </button>
                </div>

                <div className="do-modal__body">
                    <div className="do-modal__field">
                        <label>Learner <em>*</em></label>
                        <select value={selectedLearnerId} onChange={e => setSelectedLearnerId(e.target.value)}>
                            <option value="">-- Select Learner --</option>
                            {activeLearners.map(l => (
                                <option key={l.id} value={l.id}>{l.fullName} ({l.idNumber || l.email})</option>
                            ))}
                        </select>
                    </div>

                    <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 10 }}>
                        <div className="do-modal__field">
                            <label>Category <em>*</em></label>
                            <select value={category} onChange={e => setCategory(e.target.value)}>
                                <option value="Academic Support & Remediation">Academic Support &amp; Remediation</option>
                                <option value="Missed Assessment Re-schedule Request">Missed Assessment Re-schedule</option>
                                <option value="Career Guidance & Placement">Career Guidance &amp; Placement</option>
                                <option value="Wellness & Personal Support">Wellness &amp; Personal Support</option>
                                <option value="General Check-in">General Check-in</option>
                            </select>
                        </div>

                        <div className="do-modal__field">
                            <label>Date &amp; Time <em>*</em></label>
                            <input
                                type="datetime-local"
                                className="do-field"
                                style={{ width: '100%', height: 38 }}
                                value={dateTime}
                                onChange={e => setDateTime(e.target.value)}
                            />
                        </div>
                    </div>

                    <div className="do-modal__field">
                        <label>Meeting Link (Google Meet / Zoom)</label>
                        <div className="do-field" style={{ width: '100%', height: 38 }}>
                            <Link size={14} />
                            <input
                                type="url"
                                placeholder="https://meet.google.com/..."
                                value={meetLink}
                                onChange={e => setMeetLink(e.target.value)}
                                style={{ width: '100%' }}
                            />
                        </div>
                    </div>

                    <div className="do-modal__field">
                        <label>Topic / Reason <em>*</em></label>
                        <input
                            type="text"
                            className="do-field"
                            style={{ width: '100%', height: 38 }}
                            placeholder="What will this session cover?"
                            value={topic}
                            onChange={e => setTopic(e.target.value)}
                        />
                    </div>
                </div>

                <div className="do-modal__foot">
                    <button type="button" className="do-btn do-btn--outline" onClick={onClose} disabled={isSaving}>
                        Cancel
                    </button>
                    <button type="button" className="do-btn do-btn--accent" onClick={handleSubmit} disabled={isSaving}>
                        {isSaving ? <><Loader2 size={13} className="spin" /> Saving…</> : <><CheckCircle size={13} /> Schedule Session</>}
                    </button>
                </div>
            </div>
        </div>,
        document.body
    );
};

// ─── MAIN VIEW COMPONENT ───
export const CoachingScheduleView: React.FC = () => {
    const { user, learners = [], fetchLearners, cohorts = [], staff = [], fetchStaff, fetchCohorts } = useStore() as any;
    const toast = useToast();
    const { dockRef } = useStickyDockOffset();

    const [sessions, setSessions] = useState<CoachingSession[]>([]);
    const [loading, setLoading] = useState(true);
    const [filter, setFilter] = useState<'upcoming' | 'pending_notes' | 'completed' | 'cancelled' | 'all'>('all');
    const [searchTerm, setSearchTerm] = useState('');

    const [selectedSession, setSelectedSession] = useState<CoachingSession | null>(null);
    const [showStaffModal, setShowStaffModal] = useState(false);
    const [showLearnerModal, setShowLearnerModal] = useState(false);
    const [statusModal, setStatusModal] = useState<StatusModalProps | null>(null);

    const activeRole = (user?.role || '').toLowerCase();
    const isLearner = activeRole === 'learner';
    const isSuperAdmin = (user as any)?.isSuperAdmin === true || activeRole.includes('super');
    const isAdmin = activeRole.includes('admin');

    useEffect(() => {
        if (!isLearner && (!learners || learners.length === 0)) fetchLearners();
        if (staff.length === 0 && fetchStaff) fetchStaff();
        if (cohorts.length === 0 && fetchCohorts) fetchCohorts();
    }, [isLearner, learners, fetchLearners, staff.length, fetchStaff, cohorts.length, fetchCohorts]);

    const myLearnerDoc = useMemo(() => {
        return learners.find((l: any) => l.authUid === user?.uid || l.email === user?.email || l.id === user?.uid);
    }, [learners, user]);

    const myLearnerIdentifiers = useMemo(() => {
        const set = new Set<string>();
        if (user?.uid) set.add(user.uid);
        if ((user as any)?.id) set.add((user as any).id);
        if (myLearnerDoc?.id) set.add(myLearnerDoc.id);
        if (myLearnerDoc?.idNumber) set.add(myLearnerDoc.idNumber);
        if ((user as any)?.idNumber) set.add((user as any).idNumber);
        return set;
    }, [user, myLearnerDoc]);

    const myStaffDoc = useMemo(() => {
        return staff.find((s: any) => s.authUid === user?.uid || s.email === user?.email || s.id === user?.uid);
    }, [staff, user]);

    const myStaffId = myStaffDoc?.id;
    const myEmail = user?.email?.toLowerCase().trim();

    const myCohortIds = useMemo(() => {
        return cohorts
            .filter((c: any) =>
                c.facilitatorId === user?.uid || c.facilitatorId === myStaffId ||
                c.supportFacilitatorId === user?.uid || c.supportFacilitatorId === myStaffId ||
                c.assessorId === user?.uid || c.assessorId === myStaffId
            )
            .map((c: any) => c.id);
    }, [cohorts, user?.uid, myStaffId]);

    // REAL-TIME FIRESTORE LISTENER
    useEffect(() => {
        if (!user?.uid) return;

        const sessionsRef = collection(db, 'coaching_sessions');

        const unsubscribe = onSnapshot(sessionsRef, (snapshot) => {
            const fetched: CoachingSession[] = [];

            snapshot.docs.forEach(docSnap => {
                const data = docSnap.data();
                const sessionObj = { id: docSnap.id, ...data } as CoachingSession;

                const facId = data.facilitatorId;
                const assId = data.assessorId;
                const hostId = data.hostId;
                const learnerId = data.learnerId;
                const requestedBy = data.requestedBy;
                const hostEmail = (data.hostEmail || data.facilitatorEmail || '').toLowerCase().trim();
                const learnerEmail = (data.learnerEmail || '').toLowerCase().trim();
                const cohortId = data.cohortId;

                const isUnassigned = !assId || assId === 'Unassigned Staff' || !facId || facId === 'Unassigned';

                const isRelevant = isLearner ? (
                    (learnerId && myLearnerIdentifiers.has(learnerId)) ||
                    (requestedBy && requestedBy === user.uid) ||
                    (myEmail && learnerEmail === myEmail) ||
                    (data.learnerName && user?.fullName && data.learnerName.toLowerCase() === user.fullName.toLowerCase())
                ) : (
                    isSuperAdmin ||
                    isAdmin ||
                    facId === user.uid || (myStaffId && facId === myStaffId) ||
                    assId === user.uid || (myStaffId && assId === myStaffId) ||
                    hostId === user.uid || (myStaffId && hostId === myStaffId) ||
                    (hostEmail && myEmail && hostEmail === myEmail) ||
                    (cohortId && myCohortIds.includes(cohortId)) ||
                    isUnassigned
                );

                if (isRelevant) {
                    fetched.push(sessionObj);
                }
            });

            setSessions(fetched);
            setLoading(false);
        }, (err) => {
            console.error("Error fetching coaching sessions:", err);
            toast.error("Failed to load schedule.");
            setLoading(false);
        });

        return () => unsubscribe();
    }, [user, isLearner, isSuperAdmin, isAdmin, myLearnerIdentifiers, myStaffId, myEmail, myCohortIds, toast]);

    const handleCancelClick = (session: CoachingSession, isPast: boolean) => {
        const confirmMsg = isPast
            ? "Are you sure you want to mark this session as a No-Show / Missed?"
            : "Are you sure you want to cancel this session?";

        setStatusModal({
            type: 'warning',
            title: isPast ? 'Mark as Missed' : 'Cancel Session',
            message: confirmMsg,
            confirmText: 'Yes, proceed',
            onCancel: () => setStatusModal(null),
            onClose: () => executeCancellation(session, isPast)
        });
    };

    const executeCancellation = async (session: CoachingSession, isPast: boolean) => {
        setStatusModal(null);
        try {
            await updateDoc(doc(db, 'coaching_sessions', session.id), {
                status: 'cancelled'
            });
            toast.success(isPast ? "Session marked as missed." : "Session cancelled.");
        } catch {
            toast.error("Failed to update session.");
        }
    };

    const stats = useMemo(() => {
        const nowMs = Date.now();
        let upcoming = 0, pending_notes = 0, completed = 0, cancelled = 0;

        sessions.forEach(s => {
            const st = (s.status || '').toLowerCase();
            const sessionTime = new Date(s.dateTime || s.createdAt || 0).getTime();
            const isPast = sessionTime <= nowMs;

            if (st === 'completed') {
                completed++;
            } else if (st === 'cancelled' || st === 'declined' || st === 'missed') {
                cancelled++;
            } else if (st === 'pending_notes' || (st === 'scheduled' && isPast)) {
                pending_notes++;
            } else if (st === 'requested' || (st === 'scheduled' && !isPast)) {
                upcoming++;
            }
        });

        return {
            upcoming,
            pending_notes,
            completed,
            cancelled,
            all: sessions.length
        };
    }, [sessions]);

    const tabConfigs = [
        { id: 'all', label: 'All Sessions', count: stats.all, alert: false },
        { id: 'upcoming', label: 'Upcoming / Requested', count: stats.upcoming, alert: false },
        { id: 'pending_notes', label: 'Pending Notes', count: stats.pending_notes, alert: stats.pending_notes > 0 },
        { id: 'completed', label: 'Completed', count: stats.completed, alert: false },
        { id: 'cancelled', label: 'Missed / Cancelled', count: stats.cancelled, alert: false }
    ];

    const filteredSessions = useMemo(() => {
        const nowMs = Date.now();

        return sessions.filter(s => {
            const st = (s.status || '').toLowerCase();
            const sessionTime = new Date(s.dateTime || s.createdAt || 0).getTime();
            const isPast = sessionTime <= nowMs;

            if (filter === 'upcoming') {
                if (st === 'completed' || st === 'cancelled' || st === 'declined' || st === 'missed') return false;
                if (st === 'pending_notes') return false;
                if (st === 'scheduled' && isPast) return false;
            } else if (filter === 'pending_notes') {
                if (st === 'completed' || st === 'cancelled' || st === 'declined' || st === 'missed') return false;
                if (!(st === 'pending_notes' || (st === 'scheduled' && isPast))) return false;
            } else if (filter === 'completed') {
                if (st !== 'completed') return false;
            } else if (filter === 'cancelled') {
                if (!(st === 'cancelled' || st === 'declined' || st === 'missed')) return false;
            }

            if (searchTerm.trim()) {
                const term = searchTerm.toLowerCase().trim();
                return (
                    (s.learnerName || '').toLowerCase().includes(term) ||
                    (s.topic || '').toLowerCase().includes(term) ||
                    (s.sessionCategory || '').toLowerCase().includes(term) ||
                    (s.assessorName || s.facilitatorName || '').toLowerCase().includes(term)
                );
            }
            return true;
        }).sort((a, b) => {
            if (filter === 'upcoming') {
                return new Date(a.dateTime || a.createdAt || 0).getTime() - new Date(b.dateTime || b.createdAt || 0).getTime();
            }
            return new Date(b.dateTime || b.createdAt || 0).getTime() - new Date(a.dateTime || a.createdAt || 0).getTime();
        });
    }, [sessions, filter, searchTerm]);

    const upcomingPct = stats.all > 0 ? Math.round((stats.upcoming / stats.all) * 100) : 0;
    const pendingNotesPct = stats.all > 0 ? Math.round((stats.pending_notes / stats.all) * 100) : 0;
    const completedPct = stats.all > 0 ? Math.round((stats.completed / stats.all) * 100) : 0;

    return (
        <div className="do-page do-reg-page" style={{ padding: 0 }}>
            <ToastContainer toasts={toast.toasts} onClose={toast.closeToast} />

            {statusModal && createPortal(
                <StatusModal
                    type={statusModal.type}
                    title={statusModal.title}
                    message={statusModal.message}
                    onClose={statusModal.onClose}
                    onCancel={statusModal.onCancel}
                    confirmText={statusModal.confirmText}
                />,
                document.body
            )}

            {selectedSession && (
                <ManageSessionModal
                    session={selectedSession}
                    onClose={() => setSelectedSession(null)}
                    toast={toast}
                />
            )}

            {showStaffModal && (
                <StaffCreateSessionModal
                    user={user}
                    learners={learners || []}
                    onClose={() => setShowStaffModal(false)}
                    toast={toast}
                />
            )}

            {showLearnerModal && (
                <LearnerRequestModal
                    user={user}
                    myLearnerDoc={myLearnerDoc}
                    cohorts={cohorts || []}
                    onClose={() => setShowLearnerModal(false)}
                    toast={toast}
                />
            )}

            {/* ── LAYER 1 · HERO ── */}
            <header className="do-hero">
                <div className="do-hero__left">
                    <div className="do-hero__icon"><Video size={28} /></div>
                    <div>
                        <span className="do-hero__eyebrow">
                            {isLearner ? 'Academic Support · 1-on-1 Coaching' : 'Workplace & Support · Coaching Ledger'}
                        </span>
                        <h1 className="do-hero__title">Coaching &amp; Support Schedule</h1>
                        <p className="do-hero__sub">
                            {isLearner
                                ? 'Track your requested 1-on-1 sessions, scheduled meetings, and facilitator notes.'
                                : 'Manage 1-on-1 remediation sessions, meeting links, and post-session documentation.'}
                        </p>
                    </div>
                </div>

                <div className="do-hero__right">
                    <span className={`do-pill ${stats.pending_notes > 0 ? 'is-warn' : 'is-ok'}`}>
                        {stats.pending_notes > 0
                            ? <><Clock size={12} /> {stats.pending_notes} Pending Note{stats.pending_notes !== 1 ? 's' : ''}</>
                            : <><CheckCircle size={12} /> {stats.all} Total Session{stats.all !== 1 ? 's' : ''}</>}
                    </span>

                    <button
                        type="button"
                        className="do-btn do-btn--accent"
                        onClick={() => isLearner ? setShowLearnerModal(true) : setShowStaffModal(true)}
                    >
                        <Plus size={14} /> {isLearner ? 'Request 1-on-1 Session' : 'Schedule Session'}
                    </button>
                </div>
            </header>

            {/* ── LAYER 2 · FLOATING KPI CARDS ── */}
            <section className="do-actions" aria-label="Coaching Schedule Metrics">
                <CoachingStatCard
                    index={0}
                    tone="info"
                    icon={<Calendar size={18} />}
                    label={isLearner ? 'Upcoming & Requested' : 'Upcoming Sessions'}
                    status={`${upcomingPct}% of total`}
                    value={stats.upcoming}
                    pct={upcomingPct}
                    ofText={`of ${stats.all} sessions`}
                    hint="Scheduled & newly requested meetings"
                    onClick={() => setFilter('upcoming')}
                />
                <CoachingStatCard
                    index={1}
                    tone={stats.pending_notes > 0 ? 'warn' : 'ok'}
                    icon={<Clock size={18} />}
                    label="Pending Notes"
                    status={stats.pending_notes > 0 ? 'Action needed' : 'Up to date'}
                    value={stats.pending_notes}
                    pct={pendingNotesPct}
                    ofText="awaiting log"
                    hint="Past sessions awaiting facilitator notes"
                    onClick={() => setFilter('pending_notes')}
                />
                <CoachingStatCard
                    index={2}
                    tone="ok"
                    icon={<CheckCircle size={18} />}
                    label="Completed Sessions"
                    status={`${completedPct}% resolved`}
                    value={stats.completed}
                    pct={completedPct}
                    ofText={`(${stats.cancelled} missed/cancelled)`}
                    hint="Documented & closed support sessions"
                    onClick={() => setFilter('completed')}
                />
            </section>

            {/* ── LAYER 3 · STICKY CONTROL DOCK (Tabs + Search Toolbar) ── */}
            <div ref={dockRef} className="do-sticky-dock">
                <div className="do-att-tabs" role="tablist">
                    {tabConfigs.map(f => (
                        <button
                            key={f.id}
                            type="button"
                            className={`do-att-tab ${filter === f.id ? 'is-active' : ''}`}
                            onClick={() => setFilter(f.id as any)}
                        >
                            <span>{f.label}</span>
                            {f.alert ? (
                                <span className="do-att-badge">{f.count}</span>
                            ) : (
                                <span className="do-chip">{f.count}</span>
                            )}
                        </button>
                    ))}
                </div>

                <div className="do-toolbar">
                    <div className="do-toolbar__left" style={{ flex: 1 }}>
                        <div className="do-field" style={{ flex: '1 1 260px', maxWidth: 380 }}>
                            <Search size={14} />
                            <input
                                type="text"
                                placeholder="Search by topic, category or participant…"
                                value={searchTerm}
                                onChange={(e) => setSearchTerm(e.target.value)}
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
                    </div>

                    <div className="do-toolbar__right">
                        {searchTerm && (
                            <button type="button" className="do-btn do-btn--crit" onClick={() => setSearchTerm('')}>
                                <X size={13} /> Clear
                            </button>
                        )}
                        <span className="do-chip">
                            Showing {filteredSessions.length} of {stats.all}
                        </span>
                    </div>
                </div>
            </div>

            {/* ── LAYER 4 · SESSIONS GRID ── */}
            <div style={{ marginTop: '1.25rem' }}>
                {loading ? (
                    <div className="do-panel">
                        <div className="do-empty" style={{ padding: '3rem' }}>
                            <Loader />
                        </div>
                    </div>
                ) : filteredSessions.length === 0 ? (
                    <div className="do-panel">
                        <div className="do-empty" style={{ flexDirection: 'column', gap: '0.65rem', padding: '3.5rem 1.5rem' }}>
                            <Calendar size={38} color="var(--do-ink)" />
                            <strong style={{ fontFamily: 'var(--font-heading)', fontSize: '0.95rem', letterSpacing: '0.08em', textTransform: 'uppercase', color: 'var(--do-ink)', fontStyle: 'normal' }}>
                                No Sessions Found
                            </strong>
                            <span>There are no coaching or support sessions matching your current filter criteria.</span>
                        </div>
                    </div>
                ) : (
                    <div
                        style={{
                            display: 'grid',
                            width: '100%',
                            gridTemplateColumns: 'repeat(auto-fill, minmax(360px, 1fr))',
                            gap: '1.15rem'
                        }}
                    >
                        {filteredSessions.map(session => {
                            const nowMs = Date.now();
                            const sessionTime = new Date(session.dateTime || session.createdAt || 0).getTime();
                            const isPast = sessionTime <= nowMs;
                            const isCompleted = session.status === 'completed';
                            const isCancelled = session.status === 'cancelled' || session.status === 'declined' || session.status === 'missed';
                            const isPendingNotes = session.status === 'pending_notes' || (session.status === 'scheduled' && isPast);
                            const isRequested = session.status === 'requested';
                            const needsLink = !session.meetLink || session.requiresManualLink;

                            const cardTone: Tone = isCompleted
                                ? 'ok'
                                : isCancelled
                                    ? 'crit'
                                    : isPendingNotes || (needsLink && !isLearner)
                                        ? 'warn'
                                        : 'info';

                            return (
                                <div
                                    key={session.id}
                                    className={`do-panel do-t-${cardTone}`}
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
                                                    {(session.learnerName || 'L').charAt(0).toUpperCase()}
                                                </span>
                                                <div className="do-reg-learner__meta" style={{ minWidth: 0 }}>
                                                    <strong title={session.learnerName}>{session.learnerName}</strong>
                                                    <span style={{ display: 'inline-flex', alignItems: 'center', gap: 4 }}>
                                                        <Clock size={10} /> {moment(session.dateTime).format('DD MMM YYYY, HH:mm')}
                                                    </span>
                                                </div>
                                            </div>

                                            <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexShrink: 0 }}>
                                                {isCompleted && (
                                                    <span className="do-status do-t-ok"><CheckCircle size={10} /> Completed</span>
                                                )}
                                                {isCancelled && (
                                                    <span className="do-status do-t-crit"><Trash2 size={10} /> {isPast ? 'Missed' : 'Cancelled'}</span>
                                                )}
                                                {isPendingNotes && (
                                                    <span className="do-status do-t-warn"><Clock size={10} /> Pending Notes</span>
                                                )}
                                                {isRequested && (
                                                    <span className="do-status do-t-warn"><AlertCircle size={10} /> Requested</span>
                                                )}
                                                {!isCompleted && !isCancelled && !isPendingNotes && !isRequested && (
                                                    <span className="do-status do-t-info"><Calendar size={10} /> Scheduled</span>
                                                )}

                                                {!isCompleted && !isCancelled && (
                                                    <button
                                                        type="button"
                                                        className="do-btn do-btn--crit do-btn--xs"
                                                        style={{ width: 26, padding: 0, justifyContent: 'center' }}
                                                        onClick={() => handleCancelClick(session, isPast)}
                                                        title={isPast ? "Mark as No-Show / Missed" : "Cancel Session"}
                                                    >
                                                        <X size={13} />
                                                    </button>
                                                )}
                                            </div>
                                        </div>

                                        {/* Card Body */}
                                        <div className="do-panel__body" style={{ display: 'flex', flexDirection: 'column', gap: '0.75rem' }}>
                                            {needsLink && !isLearner && !isCompleted && !isCancelled && (
                                                <div className="do-status do-t-crit" style={{ width: '100%', padding: '5px 8px' }}>
                                                    <ShieldAlert size={11} /> Missing Meeting Link
                                                </div>
                                            )}

                                            <div className="do-modal__subject">
                                                <span>Session Topic</span>
                                                <strong style={{ fontSize: '0.86rem' }}>{session.topic}</strong>
                                            </div>

                                            <div style={{ display: 'flex', flexDirection: 'column', gap: 6, fontSize: '0.78rem' }}>
                                                {session.sessionCategory && (
                                                    <div style={{ display: 'flex', alignItems: 'center', gap: 6, color: 'var(--do-muted)' }}>
                                                        <Layers size={12} color="var(--do-ink)" style={{ flexShrink: 0 }} />
                                                        <strong style={{ color: 'var(--do-ink)' }}>Category:</strong>
                                                        <span style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{session.sessionCategory}</span>
                                                    </div>
                                                )}

                                                {!isLearner && (
                                                    <div style={{ display: 'flex', alignItems: 'center', gap: 6, color: 'var(--do-muted)' }}>
                                                        <User size={12} color="var(--do-accent-deep)" style={{ flexShrink: 0 }} />
                                                        <strong style={{ color: 'var(--do-ink)' }}>Staff Host:</strong>
                                                        <span>{session.assessorName || session.facilitatorName || 'Assigned Educator'}</span>
                                                    </div>
                                                )}

                                                {session.reason && (
                                                    <div style={{ display: 'flex', alignItems: 'flex-start', gap: 6, color: 'var(--do-muted)', marginTop: 2 }}>
                                                        <Tag size={12} color="var(--do-ink)" style={{ flexShrink: 0, marginTop: 3 }} />
                                                        <span style={{ lineHeight: 1.45 }}>{session.reason}</span>
                                                    </div>
                                                )}
                                            </div>

                                            {isCompleted && session.notes && (
                                                <div className="do-modal__subject" style={{ borderLeftColor: 'var(--do-accent-deep)', background: 'var(--do-accent-bg)' }}>
                                                    <span style={{ color: 'var(--do-accent-deep)', display: 'flex', alignItems: 'center', gap: 4 }}>
                                                        <FileText size={11} /> Facilitator Session Notes
                                                    </span>
                                                    <div style={{ whiteSpace: 'pre-wrap', maxHeight: 72, overflowY: 'auto', fontSize: '0.78rem', color: 'var(--do-ink)', marginTop: 3 }}>
                                                        {session.notes}
                                                    </div>
                                                </div>
                                            )}
                                        </div>
                                    </div>

                                    {/* Card Footer */}
                                    <div
                                        style={{
                                            display: 'flex',
                                            alignItems: 'center',
                                            justifyContent: 'space-between',
                                            gap: 8,
                                            padding: '0.7rem 1.25rem',
                                            background: 'var(--do-canvas)',
                                            borderTop: '1px solid var(--do-line)'
                                        }}
                                    >
                                        <span style={{ fontSize: '0.72rem', color: 'var(--do-muted)', fontWeight: 600 }}>
                                            {session.assessmentId ? 'Assessment Remediation' : 'General Support'}
                                        </span>

                                        <div className="do-act-row">
                                            {session.meetLink && !isCancelled && !isCompleted && (
                                                <a
                                                    href={session.meetLink}
                                                    target="_blank"
                                                    rel="noreferrer"
                                                    className="do-btn do-btn--accent"
                                                    style={{ textDecoration: 'none' }}
                                                >
                                                    <Video size={12} /> Join
                                                </a>
                                            )}

                                            {isLearner && needsLink && !isCompleted && !isCancelled && (
                                                <span className="do-status do-t-warn">
                                                    <Clock size={11} /> Awaiting Link
                                                </span>
                                            )}

                                            {!isLearner && !isCompleted && !isCancelled && (
                                                <button
                                                    type="button"
                                                    className={`do-btn ${needsLink ? 'do-btn--warn' : 'do-btn--outline'}`}
                                                    onClick={() => setSelectedSession(session)}
                                                >
                                                    {needsLink ? <><Link size={12} /> Add Link</> : isPast ? <><FileText size={12} /> Notes</> : <><Edit3 size={12} /> Edit</>}
                                                </button>
                                            )}
                                        </div>
                                    </div>
                                </div>
                            );
                        })}
                    </div>
                )}
            </div>
        </div>
    );
};
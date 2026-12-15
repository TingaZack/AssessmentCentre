// src/pages/AdminDashboard/SurveyManager/SurveyManager.tsx

import React, { useState, useEffect, useMemo, useRef } from 'react';
import { createPortal } from 'react-dom';
import { collection, onSnapshot, doc, setDoc, deleteDoc, updateDoc, addDoc } from 'firebase/firestore';
import {
    ClipboardList, Plus, Edit2, Trash2, Save, BarChart2, Star, DownloadCloud,
    Loader2, MapPin, Link as LinkIcon, Search, Eye, X, CheckCircle2, User, ChevronDown,
    MessageSquare, BookOpen, Filter, HelpCircle, FileText, Users, Share2, ArrowUpRight
} from 'lucide-react';
import * as XLSX from 'xlsx';
import { db } from '../../../lib/firebase';
import { useStore } from '../../../store/useStore';
import { ToastContainer, useToast } from '../../../components/common/Toast/Toast';
import type { SurveyTemplate, SurveyQuestion, SurveyResponse } from '../../../types/survey.types';
import Loader from '../../../components/common/Loader/Loader';
import '../../../components/views/DashboardOverview/DashboardOverview.css';
import './SurveyManager.css';

const SEGMENTS = 24;

const pctOf = (value: number, total: number) =>
    total > 0 ? Math.min(100, Math.round((value / total) * 100)) : 0;

const SegmentedMeter: React.FC<{ pct: number; value: number }> = ({ pct, value }) => {
    const filled = value > 0 ? Math.max(1, Math.round((pct / 100) * SEGMENTS)) : 0;
    return (
        <div className="do-meter" role="img" aria-label={`${pct} percent`}>
            {Array.from({ length: SEGMENTS }).map((_, i) => (
                <span
                    key={i}
                    className={`do-meter__seg ${i < filled ? 'is-on' : ''}`}
                    style={{ ['--i' as any]: i }}
                />
            ))}
        </div>
    );
};

export const SurveyManager: React.FC = () => {
    const toast = useToast();
    const { user, cohorts, fetchCohorts, staff, fetchStaff } = useStore();
    const [activeTab, setActiveTab] = useState<'builder' | 'analytics'>('builder');

    const [surveys, setSurveys] = useState<SurveyTemplate[]>([]);
    const [responses, setResponses] = useState<SurveyResponse[]>([]);
    const [assessments, setAssessments] = useState<any[]>([]);
    const [loading, setLoading] = useState(true);

    const [editingSurvey, setEditingLog] = useState<SurveyTemplate | null>(null);
    const [selectedSurveyForAnalytics, setSelectedSurveyForAnalytics] = useState<string>('');
    const [selectedAssessmentFilter, setSelectedAssessmentFilter] = useState<string>('ALL');

    // Builder Form State
    const [title, setTitle] = useState('');
    const [description, setDescription] = useState('');
    const [targetType, setTargetType] = useState<'assessment' | 'cohort' | 'general' | 'exit'>('cohort');
    const [targetCohortIds, setTargetCohortIds] = useState<string[]>(['ALL']);
    const [allowMultipleResponses, setAllowMultipleResponses] = useState(false);
    const [questions, setQuestions] = useState<SurveyQuestion[]>([]);
    const [isSaving, setIsSaving] = useState(false);

    // Builder Sidebar Search State
    const [builderSearchQuery, setBuilderSearchQuery] = useState('');

    // Target Cohorts Multi-Select Dropdown State
    const [isCohortDropdownOpen, setIsCohortDropdownOpen] = useState(false);
    const [cohortSearchQuery, setCohortSearchQuery] = useState('');
    const cohortDropdownRef = useRef<HTMLDivElement>(null);

    // Analytics Searchable Dropdown State
    const [isDropdownOpen, setIsDropdownOpen] = useState(false);
    const [templateSearchQuery, setTemplateSearchQuery] = useState('');
    const dropdownRef = useRef<HTMLDivElement>(null);

    // Individual Submissions Search State
    const [responseSearchQuery, setResponseSearchQuery] = useState('');

    // Modals
    const [viewingResponse, setViewingResponse] = useState<SurveyResponse | null>(null);
    const [sharingSurvey, setSharingSurvey] = useState<SurveyTemplate | null>(null);

    // Sharing Modal States
    const [shareSearchQuery, setShareSearchQuery] = useState('');
    const [selectedStaffForSharing, setSelectedStaffForSharing] = useState<string[]>([]);
    const [isSavingShare, setIsSavingShare] = useState(false);

    // Unified Role Booleans
    const isSuperAdmin = (user as any)?.isSuperAdmin === true || String(user?.role) === 'superadmin';
    const isEditingReadonly =
        !!editingSurvey &&
        (editingSurvey as any).createdBy !== user?.uid &&
        (editingSurvey as any).createdBy !== (user as any)?.id &&
        !isSuperAdmin;

    useEffect(() => {
        if (cohorts.length === 0) fetchCohorts();
        if (staff.length === 0) fetchStaff();
    }, [cohorts, staff, fetchCohorts, fetchStaff]);

    useEffect(() => {
        const handleClickOutside = (event: MouseEvent) => {
            if (dropdownRef.current && !dropdownRef.current.contains(event.target as Node)) setIsDropdownOpen(false);
            if (cohortDropdownRef.current && !cohortDropdownRef.current.contains(event.target as Node)) setIsCohortDropdownOpen(false);
        };
        document.addEventListener('mousedown', handleClickOutside);
        return () => document.removeEventListener('mousedown', handleClickOutside);
    }, []);

    useEffect(() => {
        if (!user) return;

        const currentUserId = user?.uid || (user as any)?.id;

        const unsubSurveys = onSnapshot(collection(db, 'surveys'), (snap) => {
            let list = snap.docs.map(d => ({ id: d.id, ...d.data() }) as SurveyTemplate);

            if (!isSuperAdmin) {
                list = list.filter(s => {
                    const isCreator = (s as any).createdBy === currentUserId;
                    const isShared = Array.isArray((s as any).sharedWith) && (s as any).sharedWith.includes(currentUserId);
                    const isLegacyOrphan = !(s as any).createdBy && ['admin', 'assistant_admin'].includes(String(user?.role) || '');

                    return isCreator || isShared || isLegacyOrphan;
                });
            }

            setSurveys(list);
            if (list.length > 0 && !selectedSurveyForAnalytics) {
                setSelectedSurveyForAnalytics(list[0].id);
            } else if (list.length === 0) {
                setSelectedSurveyForAnalytics('');
            }
        });

        const unsubResponses = onSnapshot(collection(db, 'survey_responses'), (snap) => {
            setResponses(snap.docs.map(d => ({ id: d.id, ...d.data() }) as SurveyResponse));
            setLoading(false);
        });

        const unsubAssessments = onSnapshot(collection(db, 'assessments'), (snap) => {
            setAssessments(snap.docs.map(d => ({ id: d.id, ...d.data() })));
        });

        return () => {
            unsubSurveys();
            unsubResponses();
            unsubAssessments();
        };
    }, [user, selectedSurveyForAnalytics, isSuperAdmin]);

    const assessmentsMap = useMemo(() => {
        const map = new Map<string, any>();
        assessments.forEach(a => map.set(a.id, a));
        return map;
    }, [assessments]);

    const availableStaff = useMemo(() => {
        return staff
            .filter(s => {
                const r = String(s.role).toLowerCase();
                return s.authUid !== user?.uid && r !== 'learner' && r !== 'assessor' && r !== 'moderator';
            })
            .sort((a, b) => a.fullName.localeCompare(b.fullName));
    }, [staff, user?.uid]);

    const filteredStaffForSharing = useMemo(() => {
        if (!shareSearchQuery.trim()) return availableStaff;
        const lower = shareSearchQuery.toLowerCase().trim();
        return availableStaff.filter(s =>
            s.fullName.toLowerCase().includes(lower) ||
            String(s.role).replace('_', ' ').toLowerCase().includes(lower)
        );
    }, [availableStaff, shareSearchQuery]);

    const openSharingModal = (s: SurveyTemplate) => {
        setSharingSurvey(s);
        setShareSearchQuery('');
        setSelectedStaffForSharing(Array.isArray((s as any).sharedWith) ? [...(s as any).sharedWith] : []);
    };

    const toggleLocalStaffSelection = (staffUid: string) => {
        if (!staffUid) return;
        setSelectedStaffForSharing(prev =>
            prev.includes(staffUid) ? prev.filter(id => id !== staffUid) : [...prev, staffUid]
        );
    };

    const handleConfirmShare = async () => {
        if (!sharingSurvey || !sharingSurvey.id) return;

        setIsSavingShare(true);
        try {
            const previousShared: string[] = Array.isArray((sharingSurvey as any).sharedWith) ? (sharingSurvey as any).sharedWith : [];
            const newlyAdded = selectedStaffForSharing.filter(uid => !previousShared.includes(uid));

            await updateDoc(doc(db, 'surveys', sharingSurvey.id), { sharedWith: selectedStaffForSharing });

            for (const staffUid of newlyAdded) {
                await addDoc(collection(db, 'notifications'), {
                    userId: staffUid,
                    title: 'Survey Shared',
                    message: `${user?.fullName || 'A colleague'} shared the survey "${sharingSurvey.title}" with you.`,
                    read: false,
                    createdAt: new Date().toISOString(),
                    type: 'survey_shared'
                });
            }

            toast.success('Sharing permissions saved successfully!');
            setSharingSurvey(null);
            setShareSearchQuery('');
        } catch (err) {
            console.error('Confirm Share Error:', err);
            toast.error('Failed to update sharing permissions.');
        } finally {
            setIsSavingShare(false);
        }
    };

    const handleCopyPublicLink = (surveyId: string) => {
        const publicUrl = `${window.location.origin}/survey/${surveyId}`;
        navigator.clipboard.writeText(publicUrl);
        toast.success('Shareable public link copied to clipboard!');
    };

    const openNewBuilder = () => {
        setEditingLog(null);
        setTitle('');
        setDescription('');
        setTargetType('cohort');
        setTargetCohortIds(['ALL']);
        setAllowMultipleResponses(false);
        setQuestions([]);
    };

    const openEditBuilder = (s: SurveyTemplate) => {
        setEditingLog(s);
        setTitle(s.title);
        setDescription(s.description || '');
        setTargetType(s.targetType || 'cohort');
        setTargetCohortIds(s.cohortIds && s.cohortIds.length > 0 ? s.cohortIds : ['ALL']);
        setAllowMultipleResponses(s.allowMultipleResponses ?? false);
        setQuestions(s.questions || []);
    };

    const handleAddQuestion = () => {
        const newQ: SurveyQuestion = {
            id: `q_${Date.now()}`,
            type: 'rating',
            label: 'New Question',
            required: true,
            maxStars: 5
        };
        setQuestions([...questions, newQ]);
    };

    const handleUpdateQuestion = (index: number, fields: Partial<SurveyQuestion>) => {
        const next = [...questions];
        next[index] = { ...next[index], ...fields };
        setQuestions(next);
    };

    const handleRemoveQuestion = (index: number) => {
        setQuestions(questions.filter((_, i) => i !== index));
    };

    const toggleTargetCohort = (cohortId: string) => {
        if (cohortId === 'ALL') {
            setTargetCohortIds(['ALL']);
            return;
        }

        let next = targetCohortIds.filter(id => id !== 'ALL');
        if (next.includes(cohortId)) {
            next = next.filter(id => id !== cohortId);
        } else {
            next.push(cohortId);
        }

        if (next.length === 0) next = ['ALL'];
        setTargetCohortIds(next);
    };

    const handleSaveTemplate = async () => {
        if (!title.trim()) { toast.warning('Survey title is required.'); return; }
        if (questions.length === 0) { toast.warning('Add at least one question before saving.'); return; }

        setIsSaving(true);
        try {
            const surveyId = editingSurvey ? editingSurvey.id : `survey_${Date.now()}`;

            const sanitizedQuestions = questions.map((q) => {
                const cleanQ: Record<string, any> = {
                    id: q.id || `q_${Date.now()}`,
                    type: q.type || 'text',
                    label: q.label?.trim() || 'Question',
                    required: Boolean(q.required)
                };
                if (q.type === 'rating') cleanQ.maxStars = q.maxStars || 5;
                else if (q.type === 'nps') { cleanQ.min = q.min ?? 0; cleanQ.max = q.max ?? 10; }
                else if (q.type === 'single_choice') cleanQ.options = (q.options || []).map(o => String(o).trim()).filter(Boolean);
                else if (q.placeholder?.trim()) cleanQ.placeholder = q.placeholder.trim();
                return cleanQ;
            });

            const payload: Record<string, any> = {
                title: title.trim(),
                description: description.trim(),
                targetType: targetType || 'cohort',
                cohortIds: targetCohortIds,
                allowMultipleResponses,
                isActive: true,
                questions: sanitizedQuestions,
                updatedAt: new Date().toISOString()
            };

            if (!editingSurvey) {
                payload.createdAt = new Date().toISOString();
                payload.createdBy = user?.uid || (user as any)?.id;
                payload.sharedWith = [];
            }

            await setDoc(doc(db, 'surveys', surveyId), payload, { merge: true });
            toast.success(editingSurvey ? 'Survey template updated!' : 'New survey created successfully!');
            setEditingLog(null);
        } catch (err: any) {
            console.error('Save template error:', err);
            toast.error(`Failed to save survey template: ${err.message || 'Unknown error'}`);
        } finally {
            setIsSaving(false);
        }
    };

    const handleDeleteTemplate = async (id: string) => {
        if (!window.confirm('Are you sure you want to delete this survey template?')) return;
        try {
            await deleteDoc(doc(db, 'surveys', id));
            toast.success('Survey template deleted.');
        } catch {
            toast.error('Failed to delete survey.');
        }
    };

    const handleDeleteResponse = async (id: string) => {
        if (!window.confirm('Delete this individual survey response permanently?')) return;
        try {
            await deleteDoc(doc(db, 'survey_responses', id));
            toast.success('Response deleted successfully.');
        } catch {
            toast.error('Failed to delete response.');
        }
    };

    const activeSurveyObj = useMemo(
        () => surveys.find(s => s.id === selectedSurveyForAnalytics),
        [surveys, selectedSurveyForAnalytics]
    );

    const allSurveyResponses = useMemo(() => {
        return responses
            .filter(r => r.surveyId === selectedSurveyForAnalytics)
            .sort((a, b) => new Date(b.submittedAt).getTime() - new Date(a.submittedAt).getTime());
    }, [responses, selectedSurveyForAnalytics]);

    const linkedAssessments = useMemo(() => {
        const setMap = new Map<string, { id: string; title: string; moduleNumber?: string }>();
        allSurveyResponses.forEach(r => {
            if (r.assessmentId && r.assessmentId !== 'public_link') {
                const assDoc = assessmentsMap.get(r.assessmentId);
                const assTitle = assDoc?.title || r.assessmentId;
                const moduleNumber = assDoc?.moduleInfo?.moduleNumber || '';
                setMap.set(r.assessmentId, { id: r.assessmentId, title: assTitle, moduleNumber });
            }
        });
        return Array.from(setMap.values());
    }, [allSurveyResponses, assessmentsMap]);

    const filteredResponses = useMemo(() => {
        if (selectedAssessmentFilter === 'ALL') return allSurveyResponses;
        return allSurveyResponses.filter(r => r.assessmentId === selectedAssessmentFilter);
    }, [allSurveyResponses, selectedAssessmentFilter]);

    const finalDisplayedResponses = useMemo(() => {
        if (!responseSearchQuery.trim()) return filteredResponses;
        const lower = responseSearchQuery.toLowerCase().trim();
        return filteredResponses.filter(r => {
            const name = (r.learnerName || '').toLowerCase();
            const email = (r.learnerEmail || '').toLowerCase();
            const phone = (r.learnerPhone || '').toLowerCase();
            return name.includes(lower) || email.includes(lower) || phone.includes(lower);
        });
    }, [filteredResponses, responseSearchQuery]);

    const analyticsSummary = useMemo(() => {
        if (!activeSurveyObj || filteredResponses.length === 0) return null;

        const summary: Record<string, {
            label: string;
            type: string;
            avgRating?: number;
            maxScale?: number;
            totalAnswered?: number;
            choiceBreakdown?: { option: string; count: number; percentage: number }[];
            textCount?: number;
            addressCount?: number;
        }> = {};

        activeSurveyObj.questions.forEach(q => {
            if (q.type === 'rating' || q.type === 'nps') {
                let sum = 0;
                let count = 0;
                filteredResponses.forEach(r => {
                    const val = r.answers?.[q.id];
                    if (typeof val === 'number') {
                        sum += val;
                        count++;
                    }
                });
                summary[q.id] = {
                    label: q.label,
                    type: q.type,
                    avgRating: count > 0 ? Number((sum / count).toFixed(1)) : 0,
                    maxScale: q.type === 'nps' ? (q.max ?? 10) : (q.maxStars || 5),
                    totalAnswered: count
                };
            } else if (q.type === 'single_choice') {
                const counts: Record<string, number> = {};
                let answeredCount = 0;

                (q.options || []).forEach(opt => (counts[opt] = 0));

                filteredResponses.forEach(r => {
                    const val = r.answers?.[q.id];
                    if (val) {
                        counts[val] = (counts[val] || 0) + 1;
                        answeredCount++;
                    }
                });

                const breakdown = Object.entries(counts).map(([option, count]) => ({
                    option,
                    count,
                    percentage: answeredCount > 0 ? Number(((count / answeredCount) * 100).toFixed(0)) : 0
                }));

                summary[q.id] = {
                    label: q.label,
                    type: q.type,
                    choiceBreakdown: breakdown,
                    totalAnswered: answeredCount
                };
            } else if (q.type === 'address') {
                let count = 0;
                filteredResponses.forEach(r => {
                    const val = r.answers?.[q.id];
                    if (val && typeof val === 'object' && val.formattedAddress) count++;
                });
                summary[q.id] = { label: q.label, type: q.type, addressCount: count };
            } else if (q.type === 'text') {
                let count = 0;
                filteredResponses.forEach(r => {
                    const val = r.answers?.[q.id];
                    if (val && typeof val === 'string' && val.trim().length > 0) count++;
                });
                summary[q.id] = { label: q.label, type: q.type, textCount: count };
            }
        });
        return summary;
    }, [activeSurveyObj, filteredResponses]);

    const filteredSurveysForBuilder = useMemo(() => {
        if (!builderSearchQuery.trim()) return surveys;
        const lower = builderSearchQuery.toLowerCase().trim();
        return surveys.filter(s =>
            s.title.toLowerCase().includes(lower) ||
            s.description?.toLowerCase().includes(lower)
        );
    }, [surveys, builderSearchQuery]);

    const filteredSurveysForDropdown = useMemo(() => {
        if (!templateSearchQuery.trim()) return surveys;
        const lower = templateSearchQuery.toLowerCase().trim();
        return surveys.filter(s =>
            s.title.toLowerCase().includes(lower) ||
            s.description?.toLowerCase().includes(lower)
        );
    }, [surveys, templateSearchQuery]);

    const filteredCohortsForBuilder = useMemo(() => {
        const active = cohorts.filter(c => !c.isArchived);
        if (!cohortSearchQuery.trim()) return active;
        const lower = cohortSearchQuery.toLowerCase().trim();
        return active.filter(c => c.name.toLowerCase().includes(lower));
    }, [cohorts, cohortSearchQuery]);

    // Top-level KPI metrics for Layer 2 overlapping cards
    const kpiMetrics = useMemo(() => {
        const accessibleSurveyIds = new Set(surveys.map(s => s.id));
        const accessibleResponses = responses.filter(r => accessibleSurveyIds.has(r.surveyId));
        const verifiedCount = accessibleResponses.filter(r => r.isVerifiedRespondent).length;
        const totalQuestionsCount = surveys.reduce((acc, s) => acc + (s.questions?.length || 0), 0);
        const sharedCount = surveys.filter(s => Array.isArray((s as any).sharedWith) && (s as any).sharedWith.length > 0).length;

        return {
            totalTemplates: surveys.length,
            totalQuestionsCount,
            accessibleResponsesCount: accessibleResponses.length,
            verifiedCount,
            sharedCount
        };
    }, [surveys, responses]);

    const exportExcel = () => {
        if (finalDisplayedResponses.length === 0) return toast.warning('No response data to export.');

        const questionMap = new Map<string, string>();
        activeSurveyObj?.questions?.forEach(q => {
            if (q.id && q.label) {
                questionMap.set(q.id, q.label.trim());
            }
        });

        const rows = finalDisplayedResponses.map(r => {
            const flattenedAnswers: Record<string, any> = {};
            const parentAssessment = r.assessmentId ? assessmentsMap.get(r.assessmentId) : null;

            Object.entries(r.answers || {}).forEach(([qId, val]) => {
                const rawLabel = questionMap.get(qId) || qId.replace(/^q_/, 'Question ').replace(/_/g, ' ');
                const qLabel = rawLabel.charAt(0).toUpperCase() + rawLabel.slice(1);

                if (val && typeof val === 'object' && 'formattedAddress' in val) {
                    flattenedAnswers[`${qLabel} - Address`] = val.formattedAddress || '';
                    flattenedAnswers[`${qLabel} - Suburb`] = val.suburb || '';
                    flattenedAnswers[`${qLabel} - City`] = val.city || '';
                    flattenedAnswers[`${qLabel} - Local Municipality`] = val.localMunicipality || '';
                    flattenedAnswers[`${qLabel} - District / Metro`] = val.districtOrMetro || '';
                    flattenedAnswers[`${qLabel} - Province`] = val.province || '';
                    flattenedAnswers[`${qLabel} - Postal Code`] = val.postalCode || '';
                    flattenedAnswers[`${qLabel} - Latitude`] = val.lat || '';
                    flattenedAnswers[`${qLabel} - Longitude`] = val.lng || '';
                } else {
                    flattenedAnswers[qLabel] = val !== undefined && val !== null ? val : '';
                }
            });

            return {
                'Response ID': r.id,
                'Respondent Name': r.learnerName || 'External Respondent',
                'Respondent Email': r.learnerEmail || 'N/A',
                'Respondent Phone': r.learnerPhone || 'N/A',
                'Verified Contact': r.isVerifiedRespondent ? 'YES' : 'NO',
                'Assessment ID': r.assessmentId || 'N/A',
                'Assessment Title': parentAssessment?.title || (r.assessmentId === 'public_link' ? 'Public Shared Link' : 'N/A'),
                'Module Number': parentAssessment?.moduleInfo?.moduleNumber || 'N/A',
                'Cohort ID': r.cohortId || 'N/A',
                'Submitted At': new Date(r.submittedAt).toLocaleString('en-ZA'),
                ...flattenedAnswers
            };
        });

        const ws = XLSX.utils.json_to_sheet(rows);
        const wb = XLSX.utils.book_new();
        XLSX.utils.book_append_sheet(wb, ws, 'Survey Responses');
        XLSX.writeFile(wb, `Survey_Export_${selectedSurveyForAnalytics}.xlsx`);
        toast.success('Feedback logs exported!');
    };

    const dateLabel = new Date().toLocaleDateString('en-ZA', {
        weekday: 'long',
        day: 'numeric',
        month: 'long',
        year: 'numeric'
    });

    if (loading) {
        return (
            <div className="do-page" style={{ minHeight: '70vh', alignItems: 'center', justifyContent: 'center' }}>
                <Loader />
            </div>
        );
    }

    const verifiedPct = pctOf(kpiMetrics.verifiedCount, kpiMetrics.accessibleResponsesCount);
    const sharedPct = pctOf(kpiMetrics.sharedCount, kpiMetrics.totalTemplates);

    return (
        <div className="do-page sm-page">
            <ToastContainer toasts={toast.toasts} onClose={toast.closeToast} />

            {/* ── LAYER 1 · HERO ── */}
            <header className="do-hero">
                <div className="do-hero__left">
                    <div className="do-hero__icon"><FileText size={28} /></div>
                    <div>
                        <span className="do-hero__eyebrow">Operations · Feedback & Telemetry</span>
                        <h1 className="do-hero__title">Survey & Feedback Engine</h1>
                        <p className="do-hero__sub">
                            Manage feedback instruments, cohort distribution and real-time response analytics.
                        </p>
                    </div>
                </div>

                <div className="do-hero__right">
                    <span className="do-hero__date">{dateLabel}</span>
                    <div className="sm-hero-tabs" role="tablist" aria-label="Survey Manager views">
                        <button
                            type="button"
                            role="tab"
                            aria-selected={activeTab === 'builder'}
                            className={`sm-hero-tab ${activeTab === 'builder' ? 'is-active' : ''}`}
                            onClick={() => setActiveTab('builder')}
                        >
                            <ClipboardList size={14} /> Templates & Builder ({surveys.length})
                        </button>
                        <button
                            type="button"
                            role="tab"
                            aria-selected={activeTab === 'analytics'}
                            className={`sm-hero-tab ${activeTab === 'analytics' ? 'is-active' : ''}`}
                            onClick={() => setActiveTab('analytics')}
                        >
                            <BarChart2 size={14} /> Analytics & Responses ({kpiMetrics.accessibleResponsesCount})
                        </button>
                    </div>
                </div>
            </header>

            {/* ── LAYER 2 · OVERLAPPING KPI ACTION CARDS ── */}
            <section className="do-actions" aria-label="Survey engine summary">
                <button
                    type="button"
                    onClick={() => setActiveTab('builder')}
                    className="do-card do-t-info is-link"
                    style={{ ['--i' as any]: 0 }}
                >
                    <span className="do-card__top">
                        <span className="do-card__icon"><ClipboardList size={18} /></span>
                        <span className="do-card__label">Survey Templates</span>
                        <span className="do-status">{surveys.length > 0 ? 'Active' : 'Empty'}</span>
                    </span>
                    <span className="do-card__figure">
                        <span className="do-card__value">{kpiMetrics.totalTemplates.toLocaleString()}</span>
                        <span className="do-card__of">across {kpiMetrics.totalQuestionsCount.toLocaleString()} questions</span>
                    </span>
                    <SegmentedMeter pct={kpiMetrics.totalTemplates > 0 ? 100 : 0} value={kpiMetrics.totalTemplates} />
                    <span className="do-card__foot">
                        <span>{isSuperAdmin ? 'National catalogue access' : 'Owned & shared templates'}</span>
                        <span className="do-card__go">Builder <ArrowUpRight size={13} /></span>
                    </span>
                </button>

                <button
                    type="button"
                    onClick={() => setActiveTab('analytics')}
                    className={`do-card ${kpiMetrics.accessibleResponsesCount > 0 ? 'do-t-ok' : 'do-t-neutral'} is-link`}
                    style={{ ['--i' as any]: 1 }}
                >
                    <span className="do-card__top">
                        <span className="do-card__icon"><MessageSquare size={18} /></span>
                        <span className="do-card__label">Captured Responses</span>
                        <span className="do-status">
                            {kpiMetrics.accessibleResponsesCount > 0 && <i className="do-dot" />}
                            {kpiMetrics.accessibleResponsesCount > 0 ? 'Live intake' : 'Awaiting'}
                        </span>
                    </span>
                    <span className="do-card__figure">
                        <span className="do-card__value">{kpiMetrics.accessibleResponsesCount.toLocaleString()}</span>
                        <span className="do-card__of">{kpiMetrics.verifiedCount.toLocaleString()} verified contacts</span>
                    </span>
                    <SegmentedMeter pct={verifiedPct} value={kpiMetrics.accessibleResponsesCount} />
                    <span className="do-card__foot">
                        <span>{verifiedPct}% verified respondent identity</span>
                        <span className="do-card__go">Analytics <ArrowUpRight size={13} /></span>
                    </span>
                </button>

                <button
                    type="button"
                    onClick={() => {
                        setActiveTab('builder');
                        openNewBuilder();
                    }}
                    className="do-card do-t-violet is-link"
                    style={{ ['--i' as any]: 2 }}
                >
                    <span className="do-card__top">
                        <span className="do-card__icon"><Share2 size={18} /></span>
                        <span className="do-card__label">Staff Collaboration</span>
                        <span className="do-status">{kpiMetrics.sharedCount > 0 ? 'Shared' : 'Private'}</span>
                    </span>
                    <span className="do-card__figure">
                        <span className="do-card__value">{kpiMetrics.sharedCount.toLocaleString()}</span>
                        <span className="do-card__of">of {kpiMetrics.totalTemplates.toLocaleString()} templates shared</span>
                    </span>
                    <SegmentedMeter pct={sharedPct} value={kpiMetrics.sharedCount} />
                    <span className="do-card__foot">
                        <span>Create a new feedback instrument</span>
                        <span className="do-card__go">+ New <ArrowUpRight size={13} /></span>
                    </span>
                </button>
            </section>

            {/* ─── TAB 1: BUILDER & TEMPLATES ─── */}
            {activeTab === 'builder' && (
                <section className="do-section">
                    <header className="do-section__head">
                        <h2>Template Studio & Instrument Builder</h2>
                        <p>Select an existing instrument to inspect or configure, or build a new survey from scratch.</p>
                    </header>

                    <div className="sm-builder-grid">
                        {/* Left Sidebar Panel: Templates */}
                        <div className="do-panel sm-sidebar-panel">
                            <div className="do-panel__head">
                                <h3><ClipboardList size={16} /> Templates</h3>
                                <div style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
                                    <span className="do-chip">{filteredSurveysForBuilder.length}</span>
                                    <button type="button" onClick={openNewBuilder} className="sm-btn sm-btn--accent">
                                        <Plus size={13} /> New
                                    </button>
                                </div>
                            </div>

                            <div className="sm-sidebar-search">
                                <Search size={14} />
                                <input
                                    type="text"
                                    value={builderSearchQuery}
                                    onChange={e => setBuilderSearchQuery(e.target.value)}
                                    placeholder="Search templates..."
                                />
                                {builderSearchQuery && (
                                    <button
                                        type="button"
                                        className="sm-clear-inline"
                                        onClick={() => setBuilderSearchQuery('')}
                                        aria-label="Clear search"
                                    >
                                        <X size={13} />
                                    </button>
                                )}
                            </div>

                            <div className="sm-sidebar-scroll">
                                {filteredSurveysForBuilder.length > 0 ? (
                                    filteredSurveysForBuilder.map(s => {
                                        const isCreator = (s as any).createdBy === user?.uid || (s as any).createdBy === (user as any)?.id;
                                        const canEdit = isSuperAdmin || isCreator;
                                        const isSharedWithMe = !isCreator && (s as any).sharedWith?.includes(user?.uid || (user as any)?.id);
                                        const isSelected = editingSurvey?.id === s.id;

                                        return (
                                            <div
                                                key={s.id}
                                                onClick={() => openEditBuilder(s)}
                                                className={`sm-tpl-card ${isSelected ? 'is-selected' : ''}`}
                                            >
                                                <div className="sm-tpl-card__top">
                                                    <strong className="sm-tpl-card__title">{s.title}</strong>
                                                    {isSharedWithMe && (
                                                        <span className="do-status do-t-info" title="Shared with you">
                                                            <Users size={11} /> Shared
                                                        </span>
                                                    )}
                                                </div>

                                                <div className="sm-tpl-card__meta">
                                                    <span className="do-chip">{s.questions?.length || 0} Questions</span>
                                                    <span className="do-chip">
                                                        {s.allowMultipleResponses ? 'Multi-submit' : 'Single-submit'}
                                                    </span>
                                                </div>

                                                <div className="sm-tpl-card__foot" onClick={(e) => e.stopPropagation()}>
                                                    <span className="sm-tpl-card__role">
                                                        {canEdit ? 'Owner' : 'Read-Only'}
                                                    </span>
                                                    <div className="sm-tpl-card__actions">
                                                        <button
                                                            type="button"
                                                            onClick={(e) => { e.stopPropagation(); handleCopyPublicLink(s.id); }}
                                                            title="Copy Shareable Public Link"
                                                            className="sm-icon-btn sm-icon-btn--info"
                                                        >
                                                            <LinkIcon size={12} /> Link
                                                        </button>
                                                        {canEdit ? (
                                                            <>
                                                                <button
                                                                    type="button"
                                                                    onClick={(e) => { e.stopPropagation(); openSharingModal(s); }}
                                                                    title="Share with Staff"
                                                                    className="sm-icon-btn sm-icon-btn--ok"
                                                                >
                                                                    <Share2 size={12} />
                                                                </button>
                                                                <button
                                                                    type="button"
                                                                    onClick={(e) => { e.stopPropagation(); openEditBuilder(s); }}
                                                                    title="Edit Template"
                                                                    className="sm-icon-btn sm-icon-btn--ink"
                                                                >
                                                                    <Edit2 size={12} />
                                                                </button>
                                                                <button
                                                                    type="button"
                                                                    onClick={(e) => { e.stopPropagation(); handleDeleteTemplate(s.id); }}
                                                                    title="Delete Template"
                                                                    className="sm-icon-btn sm-icon-btn--crit"
                                                                >
                                                                    <Trash2 size={12} />
                                                                </button>
                                                            </>
                                                        ) : (
                                                            <button
                                                                type="button"
                                                                onClick={(e) => { e.stopPropagation(); openEditBuilder(s); }}
                                                                title="View Template"
                                                                className="sm-icon-btn"
                                                            >
                                                                <Eye size={12} />
                                                            </button>
                                                        )}
                                                    </div>
                                                </div>
                                            </div>
                                        );
                                    })
                                ) : (
                                    <div className="do-empty">
                                        No templates match “{builderSearchQuery}”
                                    </div>
                                )}
                            </div>
                        </div>

                        {/* Right Panel: Form & Questions Builder */}
                        <div className="do-panel">
                            <div className="do-panel__head">
                                <h3>
                                    <Edit2 size={16} />
                                    {editingSurvey ? 'Edit Template' : 'Create Survey Template'}
                                </h3>
                                {isEditingReadonly ? (
                                    <span className="do-status do-t-neutral">Read-Only (Shared)</span>
                                ) : (
                                    <span className="do-chip">{questions.length} Question{questions.length !== 1 ? 's' : ''}</span>
                                )}
                            </div>

                            <div className="do-panel__body sm-builder-body">
                                <div className="sm-field-grid">
                                    <div className="sm-field">
                                        <label className="sm-label">Survey Title <em>*</em></label>
                                        <input
                                            type="text"
                                            className="sm-input"
                                            value={title}
                                            onChange={e => setTitle(e.target.value)}
                                            placeholder="e.g. Post-Assessment Feedback"
                                            disabled={isEditingReadonly}
                                        />
                                    </div>

                                    <div className="sm-field">
                                        <label className="sm-label">Description</label>
                                        <input
                                            type="text"
                                            className="sm-input"
                                            value={description}
                                            onChange={e => setDescription(e.target.value)}
                                            placeholder="e.g. Help us improve our test clarity"
                                            disabled={isEditingReadonly}
                                        />
                                    </div>
                                </div>

                                {/* Target Cohort Availability */}
                                <div className="sm-subbox">
                                    <div className="sm-subbox__head">
                                        <Users size={15} color="var(--do-accent-deep)" />
                                        <strong>Target Cohort Availability</strong>
                                    </div>
                                    <p className="sm-subbox__desc">
                                        Restrict this survey to specific active classes, or leave set to “All Active Cohorts”.
                                    </p>

                                    <div className="sm-cohort-picker" ref={cohortDropdownRef}>
                                        <button
                                            type="button"
                                            disabled={isEditingReadonly}
                                            onClick={() => setIsCohortDropdownOpen(!isCohortDropdownOpen)}
                                            className="sm-input sm-select-trigger"
                                        >
                                            <span>
                                                {targetCohortIds.includes('ALL')
                                                    ? 'All Active Cohorts'
                                                    : `${targetCohortIds.length} Cohort(s) Selected`}
                                            </span>
                                            <ChevronDown size={14} />
                                        </button>

                                        {isCohortDropdownOpen && (
                                            <div className="do-map-dropdown__menu sm-dropdown-menu">
                                                <div className="do-map-dropdown__search">
                                                    <Search size={14} />
                                                    <input
                                                        autoFocus
                                                        type="text"
                                                        value={cohortSearchQuery}
                                                        onChange={e => setCohortSearchQuery(e.target.value)}
                                                        placeholder="Search cohorts..."
                                                    />
                                                </div>

                                                <div className="do-map-dropdown__list">
                                                    <div
                                                        className={`do-map-dropdown__item sm-check-item ${targetCohortIds.includes('ALL') ? 'is-selected' : ''}`}
                                                        onClick={() => toggleTargetCohort('ALL')}
                                                    >
                                                        <input type="checkbox" checked={targetCohortIds.includes('ALL')} readOnly />
                                                        <span>All Active Cohorts</span>
                                                    </div>

                                                    <div
                                                        className={`do-map-dropdown__item sm-check-item ${targetCohortIds.includes('Unassigned') ? 'is-selected' : ''}`}
                                                        onClick={() => toggleTargetCohort('Unassigned')}
                                                    >
                                                        <input type="checkbox" checked={targetCohortIds.includes('Unassigned')} readOnly />
                                                        <span>General Pool (Unassigned)</span>
                                                    </div>

                                                    {filteredCohortsForBuilder.length > 0 ? (
                                                        filteredCohortsForBuilder.map(c => {
                                                            const isSelected = targetCohortIds.includes(c.id);
                                                            return (
                                                                <div
                                                                    key={c.id}
                                                                    className={`do-map-dropdown__item sm-check-item ${isSelected ? 'is-selected' : ''}`}
                                                                    onClick={() => toggleTargetCohort(c.id)}
                                                                >
                                                                    <input type="checkbox" checked={isSelected} readOnly />
                                                                    <span>{c.name}</span>
                                                                </div>
                                                            );
                                                        })
                                                    ) : (
                                                        <div className="do-map-dropdown__empty">No cohorts found.</div>
                                                    )}
                                                </div>
                                            </div>
                                        )}
                                    </div>

                                    {!targetCohortIds.includes('ALL') && targetCohortIds.length > 0 && (
                                        <div className="sm-tag-row">
                                            {targetCohortIds.map(id => {
                                                const match = cohorts.find(c => c.id === id);
                                                const displayLabel = id === 'Unassigned' ? 'General Pool (Unassigned)' : (match?.name || id);
                                                return (
                                                    <span key={id} className="do-chip sm-tag-chip">
                                                        {displayLabel}
                                                        {!isEditingReadonly && (
                                                            <button
                                                                type="button"
                                                                onClick={() => toggleTargetCohort(id)}
                                                                className="sm-tag-chip__x"
                                                                aria-label={`Remove ${displayLabel}`}
                                                            >
                                                                <X size={12} />
                                                            </button>
                                                        )}
                                                    </span>
                                                );
                                            })}
                                        </div>
                                    )}
                                </div>

                                {/* Multiple Submissions Toggle */}
                                <div className="sm-subbox">
                                    <label className="sm-toggle-row">
                                        <input
                                            type="checkbox"
                                            checked={allowMultipleResponses}
                                            disabled={isEditingReadonly}
                                            onChange={e => setAllowMultipleResponses(e.target.checked)}
                                        />
                                        <div>
                                            <strong>Allow Multiple Submissions</strong>
                                            <span>
                                                If unchecked, participants can only complete this survey once per browser/account.
                                            </span>
                                        </div>
                                    </label>
                                </div>

                                {/* Questions List */}
                                <div className="sm-questions-wrap">
                                    <div className="sm-questions-head">
                                        <span className="sm-label" style={{ margin: 0 }}>
                                            Questions ({questions.length})
                                        </span>
                                        {!isEditingReadonly && (
                                            <button type="button" onClick={handleAddQuestion} className="sm-btn sm-btn--ghost">
                                                <Plus size={13} /> Add Question
                                            </button>
                                        )}
                                    </div>

                                    {questions.length === 0 ? (
                                        <div className="sm-empty-builder">
                                            <HelpCircle size={30} color="var(--do-muted)" />
                                            <strong>No Questions Added Yet</strong>
                                            <p>
                                                Build your survey by adding rating scales, multiple choice options, location autocompletes, or free text fields.
                                            </p>
                                            {!isEditingReadonly && (
                                                <button
                                                    type="button"
                                                    onClick={handleAddQuestion}
                                                    className="sm-btn sm-btn--accent"
                                                >
                                                    <Plus size={14} /> Add First Question
                                                </button>
                                            )}
                                        </div>
                                    ) : (
                                        <div className="sm-q-list">
                                            {questions.map((q, idx) => (
                                                <div key={q.id} className="sm-q-card">
                                                    <div className="sm-q-card__row">
                                                        <span className="do-hub__rank">{String(idx + 1).padStart(2, '0')}</span>
                                                        <input
                                                            type="text"
                                                            className="sm-input"
                                                            value={q.label}
                                                            disabled={isEditingReadonly}
                                                            onChange={e => handleUpdateQuestion(idx, { label: e.target.value })}
                                                            placeholder="Question label..."
                                                            style={{ flex: 1 }}
                                                        />
                                                        <select
                                                            className="sm-input sm-select"
                                                            value={q.type}
                                                            disabled={isEditingReadonly}
                                                            onChange={e => handleUpdateQuestion(idx, { type: e.target.value as any })}
                                                        >
                                                            <option value="rating">Star Rating</option>
                                                            <option value="single_choice">Multiple Choice</option>
                                                            <option value="nps">NPS Scale (0-10)</option>
                                                            <option value="address">Address Autocomplete</option>
                                                            <option value="text">Open Text</option>
                                                        </select>
                                                        {!isEditingReadonly && (
                                                            <button
                                                                type="button"
                                                                onClick={() => handleRemoveQuestion(idx)}
                                                                className="sm-icon-btn sm-icon-btn--crit"
                                                                title="Remove Question"
                                                            >
                                                                <Trash2 size={14} />
                                                            </button>
                                                        )}
                                                    </div>

                                                    {q.type === 'single_choice' && (
                                                        <div className="sm-q-card__options">
                                                            <label className="sm-label">Comma-separated Options:</label>
                                                            <input
                                                                type="text"
                                                                className="sm-input"
                                                                disabled={isEditingReadonly}
                                                                value={q.options?.join(', ') || ''}
                                                                onChange={e => handleUpdateQuestion(idx, { options: e.target.value.split(',').map(s => s.trim()) })}
                                                                placeholder="Option 1, Option 2, Option 3"
                                                            />
                                                        </div>
                                                    )}
                                                </div>
                                            ))}
                                        </div>
                                    )}

                                    {!isEditingReadonly && (
                                        <div className="sm-builder-foot">
                                            <button
                                                type="button"
                                                onClick={handleSaveTemplate}
                                                className="sm-btn sm-btn--primary"
                                                disabled={isSaving}
                                            >
                                                <Save size={14} /> {isSaving ? 'Saving...' : 'Save Template'}
                                            </button>
                                        </div>
                                    )}
                                </div>
                            </div>
                        </div>
                    </div>
                </section>
            )}

            {/* ─── TAB 2: ANALYTICS & RESPONSES ─── */}
            {activeTab === 'analytics' && (
                <>
                    {/* Sticky Control Dock */}
                    <div className="do-sticky-dock sm-dock">
                        <div className="sm-dock__inner">
                            <div className="sm-dock__filters">
                                <div className="sm-dock__group">
                                    <span className="sm-label" style={{ margin: 0 }}>Template:</span>
                                    <div className="sm-cohort-picker" style={{ minWidth: '280px' }} ref={dropdownRef}>
                                        <button
                                            type="button"
                                            onClick={() => setIsDropdownOpen(!isDropdownOpen)}
                                            className="sm-input sm-select-trigger"
                                        >
                                            <span>{activeSurveyObj ? activeSurveyObj.title : 'Select Template...'}</span>
                                            <ChevronDown size={14} />
                                        </button>

                                        {isDropdownOpen && (
                                            <div className="do-map-dropdown__menu sm-dropdown-menu">
                                                <div className="do-map-dropdown__search">
                                                    <Search size={14} />
                                                    <input
                                                        autoFocus
                                                        type="text"
                                                        value={templateSearchQuery}
                                                        onChange={(e) => setTemplateSearchQuery(e.target.value)}
                                                        placeholder="Search templates..."
                                                    />
                                                </div>
                                                <div className="do-map-dropdown__list">
                                                    {filteredSurveysForDropdown.length > 0 ? (
                                                        filteredSurveysForDropdown.map(s => (
                                                            <div
                                                                key={s.id}
                                                                className={`do-map-dropdown__item sm-tpl-option ${selectedSurveyForAnalytics === s.id ? 'is-selected' : ''}`}
                                                                onClick={() => {
                                                                    setSelectedSurveyForAnalytics(s.id);
                                                                    setSelectedAssessmentFilter('ALL');
                                                                    setIsDropdownOpen(false);
                                                                    setTemplateSearchQuery('');
                                                                }}
                                                            >
                                                                <strong>{s.title}</strong>
                                                                <span>{s.questions?.length || 0} Questions · {s.targetType}</span>
                                                            </div>
                                                        ))
                                                    ) : (
                                                        <div className="do-map-dropdown__empty">No templates found.</div>
                                                    )}
                                                </div>
                                            </div>
                                        )}
                                    </div>
                                </div>

                                {linkedAssessments.length > 0 && (
                                    <div className="sm-dock__group">
                                        <Filter size={14} color="var(--do-muted)" />
                                        <span className="sm-label" style={{ margin: 0 }}>Assessment:</span>
                                        <select
                                            className="sm-input sm-select"
                                            style={{ width: '260px' }}
                                            value={selectedAssessmentFilter}
                                            onChange={(e) => setSelectedAssessmentFilter(e.target.value)}
                                        >
                                            <option value="ALL">All Linked Assessments ({allSurveyResponses.length})</option>
                                            {linkedAssessments.map(a => (
                                                <option key={a.id} value={a.id}>
                                                    {a.moduleNumber ? `${a.moduleNumber} • ` : ''}{a.title}
                                                </option>
                                            ))}
                                        </select>
                                    </div>
                                )}
                            </div>

                            <div className="sm-dock__actions">
                                {selectedSurveyForAnalytics && (
                                    <button
                                        type="button"
                                        onClick={() => handleCopyPublicLink(selectedSurveyForAnalytics)}
                                        className="sm-btn sm-btn--ghost"
                                    >
                                        <LinkIcon size={14} /> Public Link
                                    </button>
                                )}
                                <button type="button" onClick={exportExcel} className="sm-btn sm-btn--primary">
                                    <DownloadCloud size={14} /> Export Excel
                                </button>
                            </div>
                        </div>
                    </div>

                    {activeSurveyObj ? (
                        <>
                            {analyticsSummary && (
                                <section className="do-section" style={{ marginTop: '1.5rem' }}>
                                    <header className="do-section__head">
                                        <h2>Question Telemetry & Distribution</h2>
                                        <p>Aggregated scores and response breakdowns across {filteredResponses.length.toLocaleString()} submission{filteredResponses.length !== 1 ? 's' : ''}.</p>
                                    </header>

                                    <div className="sm-analytics-grid">
                                        {Object.entries(analyticsSummary).map(([qId, data]) => {
                                            const scaleMax = data.maxScale || 5;
                                            const scorePct = data.avgRating !== undefined ? pctOf(data.avgRating, scaleMax) : 0;

                                            return (
                                                <div key={qId} className="do-panel sm-metric-card">
                                                    <div className="do-panel__head">
                                                        <h3>{data.label}</h3>
                                                        <span className="do-chip">{data.type.replace('_', ' ')}</span>
                                                    </div>

                                                    <div className="do-panel__body sm-metric-card__body">
                                                        {data.avgRating !== undefined && (
                                                            <>
                                                                <div className="sm-score-row">
                                                                    <div className="sm-score-row__val">
                                                                        <Star size={24} color="#f59e0b" fill="#f59e0b" />
                                                                        <strong>{data.avgRating}</strong>
                                                                        <span>/ {scaleMax}</span>
                                                                    </div>
                                                                    <span className="do-status do-t-warn">
                                                                        {data.totalAnswered} Answered
                                                                    </span>
                                                                </div>
                                                                <SegmentedMeter pct={scorePct} value={data.avgRating} />
                                                            </>
                                                        )}

                                                        {data.choiceBreakdown && (
                                                            <div className="sm-choice-list">
                                                                {data.choiceBreakdown.map((item) => (
                                                                    <div key={item.option} className="sm-choice-row">
                                                                        <div className="sm-choice-row__top">
                                                                            <span>{item.option}</span>
                                                                            <strong>{item.percentage}% <em>({item.count})</em></strong>
                                                                        </div>
                                                                        <span className="do-bar">
                                                                            <span style={{ width: `${item.percentage}%` }} />
                                                                        </span>
                                                                    </div>
                                                                ))}
                                                            </div>
                                                        )}

                                                        {data.textCount !== undefined && (
                                                            <div className="sm-score-row">
                                                                <div className="sm-score-row__val">
                                                                    <MessageSquare size={20} color="var(--do-ink)" />
                                                                    <strong>{data.textCount}</strong>
                                                                    <span>Comments captured</span>
                                                                </div>
                                                                <span className="do-chip">See Table</span>
                                                            </div>
                                                        )}

                                                        {data.addressCount !== undefined && (
                                                            <div className="sm-score-row">
                                                                <div className="sm-score-row__val">
                                                                    <MapPin size={20} color="var(--do-accent-deep)" />
                                                                    <strong>{data.addressCount}</strong>
                                                                    <span>Locations captured</span>
                                                                </div>
                                                                <span className="do-chip">See Table</span>
                                                            </div>
                                                        )}
                                                    </div>
                                                </div>
                                            );
                                        })}
                                    </div>
                                </section>
                            )}

                            {/* Individual Submissions Table */}
                            <section className="do-section">
                                <div className="do-panel do-panel--sticky-table">
                                    <div className="do-panel__head" style={{ flexWrap: 'wrap' }}>
                                        <h3>
                                            <Users size={16} />
                                            Individual Submissions
                                            <span className="do-chip">{finalDisplayedResponses.length}</span>
                                            {selectedAssessmentFilter !== 'ALL' && (
                                                <span className="do-status do-t-ok">Filtered View</span>
                                            )}
                                        </h3>

                                        <div className="sm-table-search">
                                            <Search size={14} />
                                            <input
                                                type="text"
                                                value={responseSearchQuery}
                                                onChange={(e) => setResponseSearchQuery(e.target.value)}
                                                placeholder="Search name, email, phone..."
                                            />
                                            {responseSearchQuery && (
                                                <button
                                                    type="button"
                                                    className="sm-clear-inline"
                                                    onClick={() => setResponseSearchQuery('')}
                                                    aria-label="Clear search"
                                                >
                                                    <X size={13} />
                                                </button>
                                            )}
                                        </div>
                                    </div>

                                    {finalDisplayedResponses.length > 0 ? (
                                        <div className="do-table-scroll">
                                            <table className="mlab-table do-table--fixed">
                                                <colgroup>
                                                    <col style={{ width: '18%' }} />
                                                    <col style={{ width: '28%' }} />
                                                    <col style={{ width: '28%' }} />
                                                    <col style={{ width: '14%' }} />
                                                    <col style={{ width: '12%' }} />
                                                </colgroup>
                                                <thead>
                                                    <tr>
                                                        <th>Date Submitted</th>
                                                        <th>Participant</th>
                                                        <th>Assessment / Module</th>
                                                        <th>Contact Status</th>
                                                        <th style={{ textAlign: 'right' }}>Actions</th>
                                                    </tr>
                                                </thead>
                                                <tbody>
                                                    {finalDisplayedResponses.map(resp => {
                                                        const parentAssessment = resp.assessmentId ? assessmentsMap.get(resp.assessmentId) : null;
                                                        const respondentInitial = (resp.learnerName || 'A').charAt(0).toUpperCase();

                                                        return (
                                                            <tr
                                                                key={resp.id}
                                                                className={`do-reg-row ${resp.isVerifiedRespondent ? 'do-t-ok' : 'do-t-neutral'}`}
                                                            >
                                                                <td>
                                                                    <div className="do-cell-stack">
                                                                        <span className="do-cell-stack__main">
                                                                            {new Date(resp.submittedAt).toLocaleDateString('en-ZA', {
                                                                                day: 'numeric',
                                                                                month: 'short',
                                                                                year: 'numeric'
                                                                            })}
                                                                        </span>
                                                                        <span className="do-cell-stack__sub">
                                                                            {new Date(resp.submittedAt).toLocaleTimeString('en-ZA', {
                                                                                hour: '2-digit',
                                                                                minute: '2-digit'
                                                                            })}
                                                                        </span>
                                                                    </div>
                                                                </td>

                                                                <td>
                                                                    <div className="do-reg-learner">
                                                                        <span className="do-reg-avatar">{respondentInitial}</span>
                                                                        <div className="do-reg-learner__meta">
                                                                            <strong>{resp.learnerName || 'Anonymous Respondent'}</strong>
                                                                            <span>{resp.learnerEmail || resp.learnerPhone || 'No contact provided'}</span>
                                                                        </div>
                                                                    </div>
                                                                </td>

                                                                <td>
                                                                    {parentAssessment ? (
                                                                        <div className="do-cell-stack">
                                                                            <span className="do-cell-stack__main" style={{ overflow: 'hidden', textOverflow: 'ellipsis' }}>
                                                                                <BookOpen size={12} color="var(--do-accent-deep)" />
                                                                                {parentAssessment.title}
                                                                            </span>
                                                                            {parentAssessment.moduleInfo?.moduleNumber && (
                                                                                <span className="do-cell-stack__sub">
                                                                                    Module: {parentAssessment.moduleInfo.moduleNumber}
                                                                                </span>
                                                                            )}
                                                                        </div>
                                                                    ) : resp.assessmentId === 'public_link' ? (
                                                                        <span className="do-chip">Public Share Link</span>
                                                                    ) : (
                                                                        <span className="do-cell-stack__sub">{resp.assessmentId || 'Unlinked'}</span>
                                                                    )}
                                                                </td>

                                                                <td>
                                                                    {resp.isVerifiedRespondent ? (
                                                                        <span className="do-status do-t-ok">
                                                                            <CheckCircle2 size={12} /> Verified
                                                                        </span>
                                                                    ) : (
                                                                        <span className="do-status do-t-neutral">
                                                                            Unverified
                                                                        </span>
                                                                    )}
                                                                </td>

                                                                <td style={{ textAlign: 'right' }}>
                                                                    <div className="do-act-row">
                                                                        <button
                                                                            type="button"
                                                                            onClick={() => setViewingResponse(resp)}
                                                                            title="View Detailed Response"
                                                                            className="sm-icon-btn sm-icon-btn--info"
                                                                        >
                                                                            <Eye size={13} /> View
                                                                        </button>
                                                                        <button
                                                                            type="button"
                                                                            onClick={() => handleDeleteResponse(resp.id)}
                                                                            title="Delete Response"
                                                                            className="sm-icon-btn sm-icon-btn--crit"
                                                                        >
                                                                            <Trash2 size={13} />
                                                                        </button>
                                                                    </div>
                                                                </td>
                                                            </tr>
                                                        );
                                                    })}
                                                </tbody>
                                            </table>
                                        </div>
                                    ) : (
                                        <div className="do-empty">
                                            {responseSearchQuery
                                                ? `No individual submissions match "${responseSearchQuery}".`
                                                : 'No responses found for this criteria.'}
                                        </div>
                                    )}
                                </div>
                            </section>
                        </>
                    ) : (
                        <div className="do-panel" style={{ marginTop: '1.5rem' }}>
                            <div className="do-empty">
                                Please select a survey template from the dropdown above to view its analytics.
                            </div>
                        </div>
                    )}
                </>
            )}

            {/* ── MODAL 1: VIEW INDIVIDUAL RESPONSE (FROSTED DO-MODAL) ── */}
            {viewingResponse && activeSurveyObj && createPortal(
                <div className="do-modal-overlay" onClick={() => setViewingResponse(null)}>
                    <div className="do-modal sm-modal--wide" onClick={e => e.stopPropagation()}>
                        <div className="do-modal__head">
                            <span className="do-card__icon do-t-info"><User size={18} /></span>
                            <div className="do-modal__titles">
                                <h2>Participant Submission</h2>
                                <p>
                                    Submitted {new Date(viewingResponse.submittedAt).toLocaleString('en-ZA')}
                                </p>
                            </div>
                            <button
                                type="button"
                                className="do-modal__close"
                                onClick={() => setViewingResponse(null)}
                                aria-label="Close modal"
                            >
                                <X size={16} />
                            </button>
                        </div>

                        <div className="do-modal__body sm-modal-scroll">
                            <div className="do-modal__subject">
                                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: '8px' }}>
                                    <span>Respondent Profile</span>
                                    {viewingResponse.isVerifiedRespondent ? (
                                        <span className="do-status do-t-ok"><CheckCircle2 size={11} /> Verified Contact</span>
                                    ) : (
                                        <span className="do-status do-t-neutral">Unverified</span>
                                    )}
                                </div>
                                <strong>{viewingResponse.learnerName || 'Anonymous Respondent'}</strong>
                                {(viewingResponse.learnerEmail || viewingResponse.learnerPhone) && (
                                    <div style={{ fontSize: '0.78rem', color: 'var(--do-muted)', marginTop: '2px' }}>
                                        {[viewingResponse.learnerEmail, viewingResponse.learnerPhone].filter(Boolean).join(' · ')}
                                    </div>
                                )}
                                {viewingResponse.assessmentId && viewingResponse.assessmentId !== 'public_link' && (
                                    <div style={{ marginTop: '6px', paddingTop: '6px', borderTop: '1px solid var(--do-line)', fontSize: '0.78rem', color: 'var(--do-ink)', display: 'flex', alignItems: 'center', gap: '6px' }}>
                                        <BookOpen size={13} color="var(--do-accent-deep)" />
                                        <span>
                                            {assessmentsMap.get(viewingResponse.assessmentId)?.title || viewingResponse.assessmentId}
                                            {assessmentsMap.get(viewingResponse.assessmentId)?.moduleInfo?.moduleNumber
                                                ? ` (${assessmentsMap.get(viewingResponse.assessmentId)?.moduleInfo?.moduleNumber})`
                                                : ''}
                                        </span>
                                    </div>
                                )}
                            </div>

                            <div className="sm-answer-list">
                                {activeSurveyObj.questions.map((q, idx) => {
                                    const answer = viewingResponse.answers?.[q.id];

                                    return (
                                        <div key={q.id} className="sm-answer-card">
                                            <div className="sm-answer-card__q">
                                                <span className="do-hub__rank">{String(idx + 1).padStart(2, '0')}</span>
                                                <span>{q.label}</span>
                                            </div>

                                            <div className="sm-answer-card__a">
                                                {answer === undefined || answer === '' ? (
                                                    <span style={{ color: 'var(--do-muted)', fontStyle: 'italic' }}>
                                                        Skipped / No Answer
                                                    </span>
                                                ) : q.type === 'rating' ? (
                                                    <div style={{ display: 'flex', alignItems: 'center', gap: '6px' }}>
                                                        <Star size={16} color="#f59e0b" fill="#f59e0b" />
                                                        <strong>{answer}</strong> / {q.maxStars || 5}
                                                    </div>
                                                ) : q.type === 'address' ? (
                                                    <div className="sm-address-box">
                                                        <div>
                                                            <MapPin size={13} color="var(--do-accent-deep)" />
                                                            <strong>{answer.formattedAddress}</strong>
                                                        </div>
                                                        {answer.localMunicipality && <span>Municipality: {answer.localMunicipality}</span>}
                                                        {answer.districtOrMetro && <span>District: {answer.districtOrMetro}</span>}
                                                        {answer.province && <span>Province: {answer.province}</span>}
                                                    </div>
                                                ) : (
                                                    <span style={{ whiteSpace: 'pre-wrap' }}>{String(answer)}</span>
                                                )}
                                            </div>
                                        </div>
                                    );
                                })}
                            </div>
                        </div>

                        <div className="do-modal__foot">
                            <button
                                type="button"
                                className="sm-btn sm-btn--primary"
                                onClick={() => setViewingResponse(null)}
                            >
                                Close View
                            </button>
                        </div>
                    </div>
                </div>,
                document.body
            )}

            {/* ── MODAL 2: MANAGE SHARING ACCESS (FROSTED DO-MODAL) ── */}
            {sharingSurvey && createPortal(
                <div
                    className="do-modal-overlay"
                    onClick={() => {
                        if (!isSavingShare) {
                            setSharingSurvey(null);
                            setShareSearchQuery('');
                        }
                    }}
                >
                    <div className="do-modal" onClick={e => e.stopPropagation()}>
                        <div className="do-modal__head">
                            <span className="do-card__icon do-t-ok"><Share2 size={18} /></span>
                            <div className="do-modal__titles">
                                <h2>Manage Sharing Access</h2>
                                <p>Grant staff read & analytics export access for “{sharingSurvey.title}”.</p>
                            </div>
                            <button
                                type="button"
                                className="do-modal__close"
                                disabled={isSavingShare}
                                onClick={() => {
                                    setSharingSurvey(null);
                                    setShareSearchQuery('');
                                }}
                                aria-label="Close modal"
                            >
                                <X size={16} />
                            </button>
                        </div>

                        <div className="do-modal__body">
                            <div className="sm-sidebar-search" style={{ border: '1px solid var(--do-line)' }}>
                                <Search size={14} />
                                <input
                                    type="text"
                                    autoFocus
                                    value={shareSearchQuery}
                                    onChange={(e) => setShareSearchQuery(e.target.value)}
                                    placeholder="Search staff by name or role..."
                                />
                            </div>

                            <div className="sm-share-list">
                                {filteredStaffForSharing.length === 0 ? (
                                    <div className="do-empty">
                                        {shareSearchQuery
                                            ? `No eligible staff match "${shareSearchQuery}".`
                                            : 'No eligible staff members available.'}
                                    </div>
                                ) : (
                                    filteredStaffForSharing.map(s => {
                                        const staffId = s.authUid || s.id;
                                        const isSelected = selectedStaffForSharing.includes(staffId);

                                        return (
                                            <div
                                                key={s.id}
                                                onClick={() => toggleLocalStaffSelection(staffId)}
                                                className={`sm-share-row ${isSelected ? 'is-selected' : ''}`}
                                            >
                                                <div className="sm-share-row__info">
                                                    <strong>{s.fullName}</strong>
                                                    <span>{String(s.role).replace('_', ' ')}</span>
                                                </div>
                                                <input
                                                    type="checkbox"
                                                    checked={isSelected}
                                                    readOnly
                                                    style={{ width: '16px', height: '16px', accentColor: 'var(--do-ink)', pointerEvents: 'none' }}
                                                />
                                            </div>
                                        );
                                    })
                                )}
                            </div>
                        </div>

                        <div className="do-modal__foot" style={{ justifyContent: 'space-between' }}>
                            <button
                                type="button"
                                className="sm-btn sm-btn--ghost"
                                disabled={isSavingShare}
                                onClick={() => {
                                    setSharingSurvey(null);
                                    setShareSearchQuery('');
                                }}
                            >
                                Cancel
                            </button>
                            <button
                                type="button"
                                className="sm-btn sm-btn--primary"
                                disabled={isSavingShare}
                                onClick={handleConfirmShare}
                            >
                                {isSavingShare ? (
                                    <><Loader2 size={13} className="spin" /> Saving...</>
                                ) : (
                                    <><Share2 size={13} /> Save & Share ({selectedStaffForSharing.length})</>
                                )}
                            </button>
                        </div>
                    </div>
                </div>,
                document.body
            )}
        </div>
    );
};
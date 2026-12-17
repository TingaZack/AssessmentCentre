// src/components/views/ViewPortfolio/QCTOPoEDossierManager.tsx

import React, { useEffect, useState, useMemo } from 'react';
import { createPortal } from 'react-dom';
import {
    FileBadge, ShieldCheck, Printer,
    Save, Loader2, Eye, FileText, Award, ClipboardList,
    UserCheck, Scale, MessageSquare, BookOpen, PenTool, CheckSquare, Square,
    Filter, RotateCcw, Sparkles, Sliders, Lock, X, AlertTriangle, CheckCircle2
} from 'lucide-react';
import { doc, getDoc, setDoc, collection, query, where, getDocs, limit } from 'firebase/firestore';
import moment from 'moment';
import { useToast } from '../../components/common/Toast/Toast';
import { db } from '../../lib/firebase';

interface QCTOPoEDossierManagerProps {
    enrollment: any;
    activeCohort: any;
    activeCohortName: string;
    matchingProgramme: any;
    submissions: any[];
    assignedTeam: {
        facilitator: string;
        assistantFacilitator: string;
        assessor: string;
        moderator: string;
    };
    activeEmployerDetails: any;
    staffList: any[];
    currentUser: any;
}

type DossierSectionKey =
    | 'checklist'
    | 'progress_competence'
    | 'learning_plan'
    | 'induction_commitment'
    | 'evaluation'
    | 'vaccs_moderation'
    | 'registration_docs'
    | 'coaching_appeals';

type ChecklistStatus = 'Yes' | 'No' | 'N/A';
type ModuleOutcome = 'C' | 'NYC' | 'Pending';
type SignerRoleType = 'learner' | 'assessor' | 'moderator';

interface ChecklistOverrideEntry {
    status: ChecklistStatus;
    comment: string;
    isOverridden: boolean;
    overriddenBy?: string;
    overriddenAt?: string;
}

interface ModuleOverrideEntry {
    outcome: ModuleOutcome;
    reason?: string;
    overriddenBy?: string;
    overriddenAt?: string;
}

interface PendingSignatureModalState {
    fieldPrefix: string;
    documentTitle: string;
    declarationText: string;
    signerRole: SignerRoleType;
    signerName: string;
    signatureUrl: string;
}

const ASSESSOR_CHECKLIST_ITEMS = [
    { id: 1, label: 'Progress report', autoKey: 'progress' },
    { id: 2, label: 'Competence record and final assessment report', autoKey: 'competence' },
    { id: 3, label: 'Learner evaluation report', autoKey: 'evaluation' },
    { id: 4, label: 'Learner registration form', autoKey: 'registration' },
    { id: 5, label: 'Letter of commitment from learner', autoKey: 'commitment' },
    { id: 6, label: 'Programme Induction', autoKey: 'induction' },
    { id: 7, label: 'Appeals Form (policy & form included)', autoKey: 'appeals' },
    { id: 8, label: 'Learner complaint form', autoKey: 'complaint' },
    { id: 9, label: 'Actual learning plan and evidence control sheet', autoKey: 'learning_plan' },
    { id: 10, label: 'Learner coaching record', autoKey: 'coaching' },
    { id: 11, label: 'Corrective action plan (if applicable)', autoKey: 'remediation' },
    { id: 12, label: 'Moderation report', autoKey: 'moderation' },
    { id: 13, label: 'Learner agreement completed and filed', autoKey: 'agreement' },
    { id: 14, label: 'Learner registration form (verified demographics)', autoKey: 'registration' },
    { id: 15, label: 'Learner curriculum vitae', autoKey: 'cv' },
    { id: 16, label: 'Certified ID document', autoKey: 'id' },
    { id: 17, label: 'Certified qualification/s (not older than 3 months at filing)', autoKey: 'qual' },
    { id: 18, label: 'Attendance register', autoKey: 'attendance' },
];

const INDUCTION_ITEMS = [
    'Programme orientation',
    'Link to Learning Pathway',
    'Completion of Administrative Documentation',
    'Distribution of Learning Material',
    'Assessment process and plan',
    'Judging Evidence and the VACCS Principle of Assessment',
    'Appeals Procedure',
    'Timetables',
    'Learning Material',
    'Roll Out',
    'Modules',
    'Learning Plan',
    'Knowledge, Practical and Workplace Requirements',
    'Portfolio of Evidence Submission Process',
];

const LEARNER_EVALUATION_QUESTIONS = [
    'In what way did the Assessor encourage and positively motivate you during the Assessment?',
    'Did the Assessor put you at ease before and during the assessment process, and if yes, how was this done?',
    'How were you encouraged to take part in the assessment process?',
    'Was the process of assessment explained to you before assessments begun?',
    "Did you fully understand the assessor's questions the first time you were asked?",
    'Did the Assessor use language that was easy for you to understand?',
    'If observation was used as a method of assessment, did you at any time feel uneasy during the process of observation? If yes, please explain further.',
    'What would you do if you disagreed with the assessment judgment?',
    'At the end of the assessment process, was feedback given to you in a clear and constructive fashion? If not, how could improvements be made?',
    'Were any special provisions (requests) made by you, honoured by the Assessor?',
    'Was all the evidence provided by you to the Assessor, assessed? If not, list what evidence still needs to be assessed.',
    'Do you believe that all the knowledge, practical and workplace requirements of the components against which you were being measured were considered during the assessment?',
    'Did the Assessor make you aware of the final outcome of the assessment?',
    'Do you believe that the assessment process was a positive experience? If not, please briefly explain why.',
    'Did you benefit from this assessment process? Please explain.',
    'Were you aware, at any stage during the assessment process, of any discriminatory process conducted by the assessor against you? Please explain.',
    'Did your assessor make an attempt to explain to you how the assessment activities related to other associated issues in the workplace environment?',
    'How did your assessor explain to you the assessment activities related to other associated issues in the workplace environment?',
];

const VACCS_PRINCIPLES = [
    { key: 'relevant', label: 'Relevant', desc: 'Relates directly to the specific knowledge, practical, and workplace programme components.' },
    { key: 'valid', label: 'Valid', desc: 'Demonstrates real behavioural practice and allows accurate judgement of competence.' },
    { key: 'authentic', label: 'Authentic', desc: 'Evidence is the candidate’s own direct work (or verified RPL certificate).' },
    { key: 'consistent', label: 'Consistent', desc: 'Produces the same outcome across multiple assessors and occasions.' },
    { key: 'current', label: 'Current', desc: 'Demonstrates current competence and recent evidence.' },
    { key: 'sufficient', label: 'Sufficient', desc: 'Covers all range conditions beyond reasonable doubt.' },
];

export const QCTOPoEDossierManager: React.FC<QCTOPoEDossierManagerProps> = ({
    enrollment,
    activeCohort,
    activeCohortName,
    matchingProgramme,
    submissions,
    assignedTeam,
    activeEmployerDetails,
    staffList,
    currentUser,
}) => {
    const toast = useToast();
    const [activeSection, setActiveSection] = useState<DossierSectionKey>('checklist');
    const [loadingDossier, setLoadingDossier] = useState(true);
    const [saving, setSaving] = useState(false);
    const [coachingSessions, setCoachingSessions] = useState<any[]>([]);
    const [attendanceRecordCount, setAttendanceRecordCount] = useState<number>(0);
    const [presentSessionCount, setPresentSessionCount] = useState<number>(0);
    const [checklistFilter, setChecklistFilter] = useState<'all' | 'ready' | 'attention' | 'overridden'>('all');

    // Pulled digital signature URLs from user/staff profiles
    const [resolvedSignatures, setResolvedSignatures] = useState<{
        currentUser: string;
        learner: string;
        assessor: string;
        moderator: string;
    }>({
        currentUser: currentUser?.signatureUrl || '',
        learner: enrollment?.signatureUrl || '',
        assessor: '',
        moderator: '',
    });

    // Confirmation & Preview Modal before applying signature
    const [pendingSignatureModal, setPendingSignatureModal] = useState<PendingSignatureModalState | null>(null);

    const learnerHumanId = enrollment?.learnerId || enrollment?.id || '';
    const cohortId = activeCohort?.id || enrollment?.cohortId || 'default';
    const dossierDocId = `${cohortId}_${learnerHumanId}`;

    const role = (currentUser?.role || 'learner').toLowerCase();
    const isSuperAdmin = currentUser?.isSuperAdmin === true;
    const isAdmin = ['admin', 'assistant_admin', 'super_admin'].includes(role) || isSuperAdmin;
    const isStaff = role !== 'learner';
    const isAssessorOrAdmin = role === 'assessor' || isAdmin;
    const isModeratorOrAdmin = role === 'moderator' || isAdmin;

    // Resolve uploaded documents
    const uploadedDocs = useMemo(() => {
        const raw = (enrollment as any)?.uploadedDocuments;
        return Array.isArray(raw) ? raw : [];
    }, [enrollment]);

    const legacyDocs = (enrollment as any)?.documents || {};
    const getDocUrl = (docId: string, legacyKey?: string) =>
        uploadedDocs.find((d: any) => d.id === docId)?.url || (legacyKey ? legacyDocs[legacyKey] : undefined);

    const idUrl = getDocUrl('id', 'idUrl');
    const qualUrl = getDocUrl('qual', 'qualUrl');
    const cvUrl = getDocUrl('cv', 'cvUrl');
    const poaUrl = getDocUrl('poa', 'poaUrl');
    const agreementUrl = getDocUrl('agreement') || getDocUrl('appointment');

    // Resolve Assessor & Moderator Staff Profiles
    const assessorStaff = useMemo(
        () => staffList?.find((s: any) => s.id === activeCohort?.assessorId || s.authUid === activeCohort?.assessorId),
        [staffList, activeCohort?.assessorId]
    );
    const moderatorStaff = useMemo(
        () => staffList?.find((s: any) => s.id === activeCohort?.moderatorId || s.authUid === activeCohort?.moderatorId),
        [staffList, activeCohort?.moderatorId]
    );

    // Pull saved signature images from Firestore users / staff profiles
    useEffect(() => {
        let cancelled = false;

        const fetchUserSignatureByUidOrIdNumber = async (uid?: string, idNumber?: string): Promise<string> => {
            if (uid) {
                try {
                    const userSnap = await getDoc(doc(db, 'users', uid));
                    if (userSnap.exists()) {
                        const d = userSnap.data();
                        const url = d?.signatureUrl || d?.existingSignatureUrl || '';
                        if (url) return url;
                    }
                } catch { }
            }
            if (idNumber) {
                try {
                    const q = query(collection(db, 'users'), where('idNumber', '==', String(idNumber).trim()), limit(1));
                    const snap = await getDocs(q);
                    if (!snap.empty) {
                        const d = snap.docs[0].data();
                        const url = d?.signatureUrl || d?.existingSignatureUrl || '';
                        if (url) return url;
                    }
                } catch { }
            }
            return '';
        };

        const hydrateSignatures = async () => {
            const [currSig, learnerSig, assessorSig, moderatorSig] = await Promise.all([
                currentUser?.signatureUrl
                    ? Promise.resolve(currentUser.signatureUrl)
                    : fetchUserSignatureByUidOrIdNumber(currentUser?.uid, currentUser?.idNumber),
                enrollment?.signatureUrl
                    ? Promise.resolve(enrollment.signatureUrl)
                    : fetchUserSignatureByUidOrIdNumber(enrollment?.authUid || enrollment?.uid, enrollment?.idNumber),
                (assessorStaff as any)?.signatureUrl
                    ? Promise.resolve((assessorStaff as any).signatureUrl)
                    : fetchUserSignatureByUidOrIdNumber(assessorStaff?.authUid || activeCohort?.assessorId),
                (moderatorStaff as any)?.signatureUrl
                    ? Promise.resolve((moderatorStaff as any).signatureUrl)
                    : fetchUserSignatureByUidOrIdNumber(moderatorStaff?.authUid || activeCohort?.moderatorId),
            ]);

            if (!cancelled) {
                setResolvedSignatures({
                    currentUser: currSig,
                    learner: learnerSig,
                    assessor: assessorSig,
                    moderator: moderatorSig,
                });
            }
        };

        hydrateSignatures();
        return () => {
            cancelled = true;
        };
    }, [
        currentUser?.uid,
        currentUser?.idNumber,
        currentUser?.signatureUrl,
        enrollment?.authUid,
        enrollment?.uid,
        enrollment?.idNumber,
        enrollment?.signatureUrl,
        assessorStaff,
        moderatorStaff,
        activeCohort?.assessorId,
        activeCohort?.moderatorId,
    ]);

    const defaultLocationLabel = useMemo(() => {
        const d = enrollment?.demographics || {};
        return [d.provinceCode, d.localMunicipality].filter(Boolean).join(' · ');
    }, [enrollment?.demographics]);

    // Interactive Dossier State (persisted to qcto_poe_dossiers/{cohortId}_{learnerId})
    const [dossier, setDossier] = useState<any>({
        checklist: {} as Record<number, ChecklistOverrideEntry>,
        moduleOverrides: {} as Record<string, ModuleOverrideEntry>,
        overallDecision: '' as '' | 'C' | 'NYC',
        overallDecisionOverridden: false,
        assessorFeedback: '',
        assessorDeclarationSignedAt: '',
        assessorDeclarationSignatureUrl: '',
        assessorDeclarationSignerName: '',
        moderatorSignedAt: '',
        moderatorSignatureUrl: '',
        moderatorSignerName: '',
        moderatorReportNotes: '',
        learnerProgressSignedAt: '',
        learnerProgressSignatureUrl: '',
        learnerProgressSignerName: '',
        inductionTicks: {} as Record<number, boolean>,
        inductionSignedAt: '',
        inductionSignatureUrl: '',
        inductionSignerName: '',
        commitmentProvinceTown: defaultLocationLabel,
        commitmentLearnerSignedAt: '',
        commitmentLearnerSignatureUrl: '',
        commitmentLearnerSignerName: '',
        commitmentAssessorSignedAt: '',
        commitmentAssessorSignatureUrl: '',
        commitmentAssessorSignerName: '',
        evaluationResponses: {} as Record<number, string>,
        evaluationOtherComments: '',
        evaluationLearnerSignedAt: '',
        evaluationLearnerSignatureUrl: '',
        evaluationLearnerSignerName: '',
        evaluationAssessorSignedAt: '',
        evaluationAssessorSignatureUrl: '',
        evaluationAssessorSignerName: '',
        evaluationModeratorSignedAt: '',
        evaluationModeratorSignatureUrl: '',
        evaluationModeratorSignerName: '',
        vaccsMatrix: {
            relevant: { knowledge: true, practical: true },
            valid: { knowledge: true, practical: true },
            authentic: { knowledge: true, practical: true },
            consistent: { knowledge: true, practical: true },
            current: { knowledge: true, practical: true },
            sufficient: { knowledge: true, practical: true },
        },
        vaccsAssessorSignedAt: '',
        vaccsAssessorSignatureUrl: '',
        vaccsAssessorSignerName: '',
        vaccsLearnerSignedAt: '',
        vaccsLearnerSignatureUrl: '',
        vaccsLearnerSignerName: '',
        complaints: [] as Array<{
            id: string;
            date: string;
            nature: string;
            receivedBy: string;
            designation: string;
            actionBy: string;
            status: string;
        }>,
    });

    const [newComplaintText, setNewComplaintText] = useState('');

    // Hydrate saved dossier, coaching sessions, and live attendance records
    useEffect(() => {
        if (!learnerHumanId) return;
        let cancelled = false;

        const load = async () => {
            setLoadingDossier(true);
            try {
                const snap = await getDoc(doc(db, 'qcto_poe_dossiers', dossierDocId));
                if (snap.exists() && !cancelled) {
                    const saved = snap.data();
                    setDossier((prev: any) => ({
                        ...prev,
                        ...saved,
                        commitmentProvinceTown: saved?.commitmentProvinceTown || defaultLocationLabel,
                    }));
                }

                const lookupIds = Array.from(
                    new Set([learnerHumanId, enrollment?.id, enrollment?.authUid, enrollment?.idNumber].filter(Boolean))
                );

                if (lookupIds.length > 0) {
                    const coachQ = query(
                        collection(db, 'coaching_sessions'),
                        where('learnerId', 'in', lookupIds.slice(0, 10))
                    );
                    const coachSnap = await getDocs(coachQ);
                    if (!cancelled) {
                        setCoachingSessions(coachSnap.docs.map(d => ({ id: d.id, ...d.data() })));
                    }
                }

                if (cohortId && cohortId !== 'default') {
                    const attQ = query(
                        collection(db, 'attendance'),
                        where('cohortId', '==', cohortId),
                        limit(250)
                    );
                    const attSnap = await getDocs(attQ);
                    if (!cancelled) {
                        let totalSessions = 0;
                        let presentCount = 0;
                        const idSet = new Set(lookupIds.map(String));

                        attSnap.docs.forEach(d => {
                            const data = d.data();
                            const records = data.records || data.attendees || {};
                            if (Array.isArray(records)) {
                                const match = records.find(
                                    (r: any) => idSet.has(String(r.learnerId || r.id || r.idNumber))
                                );
                                if (match) {
                                    totalSessions++;
                                    if (['present', 'late', 'excused', 'Present', 'Late'].includes(match.status)) {
                                        presentCount++;
                                    }
                                }
                            } else if (typeof records === 'object') {
                                const matchedKey = Object.keys(records).find(k => idSet.has(k));
                                if (matchedKey) {
                                    totalSessions++;
                                    const val = records[matchedKey];
                                    const st = typeof val === 'string' ? val : val?.status;
                                    if (['present', 'late', 'excused', 'Present', 'Late'].includes(st)) {
                                        presentCount++;
                                    }
                                }
                            }
                        });

                        setAttendanceRecordCount(totalSessions);
                        setPresentSessionCount(presentCount);
                    }
                }
            } catch (err) {
                console.warn('QCTO Dossier load notice:', err);
            } finally {
                if (!cancelled) setLoadingDossier(false);
            }
        };

        load();
        return () => {
            cancelled = true;
        };
    }, [dossierDocId, learnerHumanId, cohortId, enrollment?.id, enrollment?.authUid, enrollment?.idNumber, defaultLocationLabel]);

    // Auto-build Module Outcome Rows verifying EVERY assigned assessment per module + Assessor Overrides
    const moduleRows = useMemo(() => {
        const isSubCompetent = (s: any) => {
            if (!['graded', 'moderated', 'appealed'].includes(s.status)) return false;
            const comp = String(s.competency || '').toUpperCase();
            const pct = s.totalMarks > 0 ? ((s.marks || 0) / s.totalMarks) * 100 : 0;
            return ['C', 'HC', '3', '4'].includes(comp) || pct >= 80 || s.status === 'moderated';
        };

        const isSubNYC = (s: any) => {
            if (!['graded', 'moderated', 'appealed'].includes(s.status)) return false;
            const comp = String(s.competency || '').toUpperCase();
            return ['NYC', 'DEV', '1', '2'].includes(comp);
        };

        const buildGroup = (
            mods: any[] = [],
            category: 'KNOWLEDGE MODULE' | 'PRACTICAL SKILLS MODULE' | 'WORK EXPERIENCE MODULE'
        ) =>
            mods.map((m: any) => {
                const code = m.code || m.moduleCode || '';
                const title = m.name || m.title || 'Untitled Module';
                const linkedSubs = submissions.filter(
                    s => s.moduleNumber === code || s.moduleNumber === title
                );

                const totalLinked = linkedSubs.length;
                const competentCount = linkedSubs.filter(isSubCompetent).length;
                const anyNYC = linkedSubs.some(isSubNYC);
                const allGraded =
                    totalLinked > 0 &&
                    linkedSubs.every(s => ['graded', 'moderated', 'appealed'].includes(s.status));

                let autoOutcome: ModuleOutcome = 'Pending';
                if (totalLinked > 0) {
                    if (anyNYC) {
                        autoOutcome = 'NYC';
                    } else if (allGraded && competentCount === totalLinked) {
                        autoOutcome = 'C';
                    }
                }

                const overrideEntry: ModuleOverrideEntry | undefined = dossier.moduleOverrides?.[code];
                const isOverridden = Boolean(overrideEntry?.outcome);
                const effectiveOutcome: ModuleOutcome = isOverridden ? overrideEntry!.outcome : autoOutcome;

                const anySub = linkedSubs[0];
                const latestGraded = linkedSubs.find(s => ['graded', 'moderated', 'appealed'].includes(s.status));

                return {
                    category,
                    code,
                    title,
                    totalAssessments: totalLinked,
                    competentAssessments: competentCount,
                    autoOutcome,
                    outcome: effectiveOutcome,
                    isOverridden,
                    overrideMeta: overrideEntry,
                    facilitator: anySub?.facilitatorName || assignedTeam.facilitator,
                    facilitationDate: anySub?.assignedAt ? moment(anySub.assignedAt).format('DD-MM-YYYY') : '—',
                    evidenceDate: (latestGraded as any)?.submittedAt
                        ? moment((latestGraded as any).submittedAt).format('DD-MM-YYYY')
                        : latestGraded?.assignedAt
                            ? moment(latestGraded.assignedAt).format('DD-MM-YYYY')
                            : '—',
                };
            });

        return {
            knowledge: buildGroup(matchingProgramme?.knowledgeModules, 'KNOWLEDGE MODULE'),
            practical: buildGroup(matchingProgramme?.practicalModules, 'PRACTICAL SKILLS MODULE'),
            workplace: buildGroup(matchingProgramme?.workExperienceModules, 'WORK EXPERIENCE MODULE'),
        };
    }, [matchingProgramme, submissions, assignedTeam.facilitator, dossier.moduleOverrides]);

    const allModuleRows = useMemo(
        () => [...moduleRows.knowledge, ...moduleRows.practical, ...moduleRows.workplace],
        [moduleRows]
    );

    const computedOverallDecision = useMemo((): '' | 'C' | 'NYC' => {
        if (allModuleRows.length === 0) return '';
        if (allModuleRows.some(r => r.outcome === 'NYC')) return 'NYC';
        if (allModuleRows.every(r => r.outcome === 'C')) return 'C';
        return '';
    }, [allModuleRows]);

    const effectiveOverallDecision: '' | 'C' | 'NYC' = dossier.overallDecisionOverridden
        ? dossier.overallDecision
        : dossier.overallDecision || computedOverallDecision;

    const appealsList = useMemo(
        () => submissions.filter(s => s.status === 'appealed' || s.appeal?.status),
        [submissions]
    );

    // Fully Automated 18-Point Checklist Evaluation + Assessor Overrides
    const resolvedChecklist = useMemo(() => {
        const totalModules = allModuleRows.length;
        const gradedModules = allModuleRows.filter(r => r.outcome !== 'Pending').length;
        const competentModules = allModuleRows.filter(r => r.outcome === 'C').length;
        const totalAssessments = submissions.length;
        const gradedAssessments = submissions.filter(s =>
            ['graded', 'moderated', 'appealed'].includes(s.status)
        ).length;

        const hasAnyNYC =
            allModuleRows.some(r => r.outcome === 'NYC') ||
            submissions.some(s => (s.attemptNumber || 1) > 1 || Boolean(s.latestCoachingLog));
        const remediationCompleted =
            !hasAnyNYC ||
            submissions.some(s => (s.attemptNumber || 1) > 1 && ['graded', 'moderated'].includes(s.status));

        const evaluationAnsweredCount = Object.values(dossier.evaluationResponses || {}).filter(
            v => String(v || '').trim() !== ''
        ).length;
        const inductionTickedCount = Object.values(dossier.inductionTicks || {}).filter(Boolean).length;
        const moderatedScriptsCount = submissions.filter(s => s.status === 'moderated').length;

        const autoStatusMap: Record<string, { status: ChecklistStatus; note: string }> = {
            progress: {
                status:
                    totalModules > 0 &&
                        gradedModules === totalModules &&
                        totalAssessments > 0 &&
                        gradedAssessments === totalAssessments
                        ? 'Yes'
                        : 'No',
                note: `Auto: ${gradedModules}/${totalModules} modules · ${gradedAssessments}/${totalAssessments} assessments graded`,
            },
            competence: {
                status:
                    effectiveOverallDecision === 'C' ||
                        (totalModules > 0 &&
                            competentModules === totalModules &&
                            totalAssessments > 0 &&
                            gradedAssessments === totalAssessments)
                        ? 'Yes'
                        : 'No',
                note: `Auto: ${competentModules}/${totalModules} modules Competent (C)`,
            },
            evaluation: {
                status:
                    evaluationAnsweredCount === LEARNER_EVALUATION_QUESTIONS.length &&
                        Boolean(dossier.evaluationLearnerSignedAt)
                        ? 'Yes'
                        : 'No',
                note: `Auto: ${evaluationAnsweredCount}/${LEARNER_EVALUATION_QUESTIONS.length} questions answered${dossier.evaluationLearnerSignedAt ? ' · Signed' : ' · Unsigned'
                    }`,
            },
            registration: {
                status: Boolean(enrollment?.idNumber && enrollment?.demographics?.provinceCode) ? 'Yes' : 'No',
                note: enrollment?.idNumber
                    ? 'Auto: Learner registration & LEISA demographics verified'
                    : 'Auto: Missing registration fields',
            },
            commitment: {
                status: Boolean(dossier.commitmentLearnerSignedAt) ? 'Yes' : 'No',
                note: dossier.commitmentLearnerSignedAt
                    ? `Auto: Signed ${dossier.commitmentLearnerSignedAt}`
                    : 'Auto: Awaiting learner signature',
            },
            induction: {
                status:
                    inductionTickedCount === INDUCTION_ITEMS.length && Boolean(dossier.inductionSignedAt)
                        ? 'Yes'
                        : 'No',
                note: `Auto: ${inductionTickedCount}/${INDUCTION_ITEMS.length} induction items ticked${dossier.inductionSignedAt ? ' · Signed' : ' · Unsigned'
                    }`,
            },
            appeals: {
                status: 'Yes',
                note:
                    appealsList.length > 0
                        ? `Auto: ${appealsList.length} appeal record(s) attached`
                        : 'Auto: QCTO appeals procedure & form included',
            },
            complaint: {
                status: 'Yes',
                note:
                    (dossier.complaints || []).length > 0
                        ? `Auto: ${dossier.complaints.length} complaint record(s) logged`
                        : 'Auto: Learner complaint form included',
            },
            learning_plan: {
                status:
                    totalModules > 0 &&
                        allModuleRows.every(r => r.totalAssessments > 0) &&
                        Boolean(dossier.assessorDeclarationSignedAt)
                        ? 'Yes'
                        : 'No',
                note: `Auto: ${allModuleRows.filter(r => r.totalAssessments > 0).length}/${totalModules} modules mapped${dossier.assessorDeclarationSignedAt ? ' · Declaration signed' : ' · Declaration unsigned'
                    }`,
            },
            coaching: {
                status: coachingSessions.length > 0 || submissions.some(s => s.latestCoachingLog) ? 'Yes' : 'No',
                note: `Auto: ${coachingSessions.length} coaching session(s) on record`,
            },
            remediation: {
                status: !hasAnyNYC ? 'N/A' : remediationCompleted ? 'Yes' : 'No',
                note: !hasAnyNYC
                    ? 'Auto: N/A (No NYC outcomes recorded)'
                    : remediationCompleted
                        ? 'Auto: Remediation coaching & re-assessment verified'
                        : 'Auto: Pending remediation re-assessment',
            },
            moderation: {
                status: Boolean(dossier.moderatorSignedAt) || moderatedScriptsCount > 0 ? 'Yes' : 'No',
                note: dossier.moderatorSignedAt
                    ? `Auto: Endorsed by Moderator (${dossier.moderatorSignedAt})`
                    : `Auto: ${moderatedScriptsCount} moderated script(s) on file`,
            },
            agreement: {
                status: Boolean(agreementUrl || enrollment?.profileCompleted) ? 'Yes' : 'No',
                note: agreementUrl ? 'Auto: Signed learner agreement on file' : 'Auto: Learner onboarding completed',
            },
            cv: {
                status: Boolean(cvUrl) ? 'Yes' : 'No',
                note: cvUrl ? 'Auto: Learner CV verified on file' : 'Auto: CV not uploaded',
            },
            id: {
                status: Boolean(idUrl) ? 'Yes' : 'No',
                note: idUrl ? 'Auto: Certified ID copy verified on file' : 'Auto: Certified ID missing',
            },
            qual: {
                status: Boolean(qualUrl) ? 'Yes' : 'No',
                note: qualUrl ? 'Auto: Certified qualification verified on file' : 'Auto: Certified qualification missing',
            },
            attendance: {
                status: attendanceRecordCount > 0 ? 'Yes' : 'No',
                note:
                    attendanceRecordCount > 0
                        ? `Auto: ${presentSessionCount}/${attendanceRecordCount} register entries verified`
                        : 'Auto: No attendance register records found yet',
            },
        };

        return ASSESSOR_CHECKLIST_ITEMS.map(item => {
            const manual: ChecklistOverrideEntry | undefined = dossier.checklist?.[item.id];
            const auto = autoStatusMap[item.autoKey] || { status: 'No' as ChecklistStatus, note: '' };
            const isOverridden = Boolean(manual?.isOverridden);

            return {
                ...item,
                autoStatus: auto.status,
                autoNote: auto.note,
                status: isOverridden && manual ? manual.status : auto.status,
                comment: isOverridden && manual ? manual.comment : auto.note,
                isOverridden,
                overriddenBy: manual?.overriddenBy,
                overriddenAt: manual?.overriddenAt,
            };
        });
    }, [
        dossier,
        allModuleRows,
        submissions,
        effectiveOverallDecision,
        enrollment,
        appealsList.length,
        coachingSessions.length,
        agreementUrl,
        cvUrl,
        idUrl,
        qualUrl,
        attendanceRecordCount,
        presentSessionCount,
    ]);

    const checklistCompletedCount = resolvedChecklist.filter(c => c.status === 'Yes' || c.status === 'N/A').length;
    const overriddenChecklistCount = resolvedChecklist.filter(c => c.isOverridden).length;
    const overriddenModulesCount = allModuleRows.filter(m => m.isOverridden).length;

    const filteredChecklist = useMemo(() => {
        if (checklistFilter === 'ready') {
            return resolvedChecklist.filter(r => r.status === 'Yes' || r.status === 'N/A');
        }
        if (checklistFilter === 'attention') {
            return resolvedChecklist.filter(r => r.status === 'No');
        }
        if (checklistFilter === 'overridden') {
            return resolvedChecklist.filter(r => r.isOverridden);
        }
        return resolvedChecklist;
    }, [resolvedChecklist, checklistFilter]);

    // ── Override Handlers ────────────────────────────────────────────────────
    const handleOverrideChecklistItem = (
        itemId: number,
        nextStatus: ChecklistStatus,
        nextComment: string
    ) => {
        const nowStr = moment().format('DD MMM YYYY HH:mm');
        const actor = currentUser?.fullName || currentUser?.email || 'Assessor';

        setDossier((prev: any) => ({
            ...prev,
            checklist: {
                ...(prev.checklist || {}),
                [itemId]: {
                    status: nextStatus,
                    comment: nextComment,
                    isOverridden: true,
                    overriddenBy: actor,
                    overriddenAt: nowStr,
                } as ChecklistOverrideEntry,
            },
        }));
    };

    const handleResetChecklistItem = (itemId: number) => {
        setDossier((prev: any) => {
            const nextChecklist = { ...(prev.checklist || {}) };
            delete nextChecklist[itemId];
            return { ...prev, checklist: nextChecklist };
        });
        toast.info('Checklist item restored to automatic verification.');
    };

    const handleResetAllChecklistOverrides = () => {
        setDossier((prev: any) => ({ ...prev, checklist: {} }));
        toast.info('All checklist overrides cleared — live auto-checks restored.');
    };

    const handleOverrideModuleOutcome = (moduleCode: string, nextValue: string) => {
        if (nextValue === 'AUTO') {
            setDossier((prev: any) => {
                const nextMods = { ...(prev.moduleOverrides || {}) };
                delete nextMods[moduleCode];
                return { ...prev, moduleOverrides: nextMods };
            });
            return;
        }

        const nowStr = moment().format('DD MMM YYYY HH:mm');
        const actor = currentUser?.fullName || currentUser?.email || 'Assessor';

        setDossier((prev: any) => ({
            ...prev,
            moduleOverrides: {
                ...(prev.moduleOverrides || {}),
                [moduleCode]: {
                    outcome: nextValue as ModuleOutcome,
                    overriddenBy: actor,
                    overriddenAt: nowStr,
                },
            },
        }));
    };

    const handleOverrideOverallDecision = (nextVal: string) => {
        if (nextVal === 'AUTO') {
            setDossier((prev: any) => ({
                ...prev,
                overallDecision: computedOverallDecision,
                overallDecisionOverridden: false,
            }));
            return;
        }

        setDossier((prev: any) => ({
            ...prev,
            overallDecision: nextVal as '' | 'C' | 'NYC',
            overallDecisionOverridden: true,
        }));
    };

    const handleSaveDossier = async (
        overridePatch?: Record<string, any>,
        successMsg = 'QCTO PoE Dossier & overrides saved.'
    ) => {
        setSaving(true);
        try {
            const resolvedSummary = resolvedChecklist.reduce((acc, item) => {
                acc[item.id] = {
                    label: item.label,
                    status: item.status,
                    comment: item.comment,
                    isOverridden: item.isOverridden,
                };
                return acc;
            }, {} as Record<number, any>);

            const payload = {
                ...dossier,
                ...(overridePatch || {}),
                overallDecision: effectiveOverallDecision,
                resolvedChecklistSnapshot: resolvedSummary,
                learnerId: learnerHumanId,
                learnerName: enrollment?.fullName || '',
                learnerIdNumber: enrollment?.idNumber || '',
                cohortId,
                cohortName: activeCohortName,
                saqaId: matchingProgramme?.saqaId || '118707',
                programmeTitle: matchingProgramme?.name || 'Occupational Certificate: Software Developer',
                updatedAt: new Date().toISOString(),
                updatedBy: currentUser?.fullName || currentUser?.uid || 'System',
            };

            await setDoc(doc(db, 'qcto_poe_dossiers', dossierDocId), payload, { merge: true });
            setDossier(payload);
            toast.success(successMsg);
        } catch (err: any) {
            console.error('Failed to save QCTO dossier:', err);
            toast.error(`Save failed: ${err?.message || 'Permission error'}`);
        } finally {
            setSaving(false);
        }
    };

    // Opens the Signature Preview & Confirmation Modal before committing
    const openSignaturePreview = (
        fieldPrefix: string,
        documentTitle: string,
        declarationText: string,
        signerRole: SignerRoleType
    ) => {
        const signerName =
            signerRole === 'learner'
                ? enrollment?.fullName || currentUser?.fullName || 'Learner'
                : signerRole === 'assessor'
                    ? currentUser?.fullName || assignedTeam.assessor
                    : currentUser?.fullName || assignedTeam.moderator;

        const signatureUrl =
            resolvedSignatures.currentUser ||
            (signerRole === 'learner'
                ? resolvedSignatures.learner
                : signerRole === 'assessor'
                    ? resolvedSignatures.assessor
                    : resolvedSignatures.moderator);

        setPendingSignatureModal({
            fieldPrefix,
            documentTitle,
            declarationText,
            signerRole,
            signerName,
            signatureUrl,
        });
    };

    const confirmAndApplySignature = async () => {
        if (!pendingSignatureModal) return;
        const { fieldPrefix, documentTitle, signerName, signatureUrl } = pendingSignatureModal;

        if (!signatureUrl) {
            toast.error('No digital signature found on your profile. Please set up your signature first.');
            return;
        }

        const nowStr = moment().format('DD MMMM YYYY');
        setPendingSignatureModal(null);

        await handleSaveDossier(
            {
                [`${fieldPrefix}SignedAt`]: nowStr,
                [`${fieldPrefix}SignatureUrl`]: signatureUrl,
                [`${fieldPrefix}SignerName`]: signerName,
                [`${fieldPrefix}SignerUid`]: currentUser?.uid || '',
            },
            `${documentTitle} signed by ${signerName} (${nowStr}).`
        );
    };

    const handleRevokeSignature = async (fieldPrefix: string, documentTitle: string) => {
        await handleSaveDossier(
            {
                [`${fieldPrefix}SignedAt`]: '',
                [`${fieldPrefix}SignatureUrl`]: '',
                [`${fieldPrefix}SignerName`]: '',
                [`${fieldPrefix}SignerUid`]: '',
            },
            `Signature removed from ${documentTitle}.`
        );
    };

    const handleAddComplaint = async () => {
        if (!newComplaintText.trim()) return;
        const nextComplaints = [
            ...(dossier.complaints || []),
            {
                id: `cmp_${Date.now()}`,
                date: moment().format('DD MMM YYYY'),
                nature: newComplaintText.trim(),
                receivedBy: assignedTeam.assessor,
                designation: 'Registered Assessor',
                actionBy: 'Pending Review',
                status: 'Open',
            },
        ];
        setNewComplaintText('');
        await handleSaveDossier({ complaints: nextComplaints }, 'Learner complaint recorded in PoE.');
    };

    /* ── REUSABLE SIGNATURE SLOT WITH LIVE PULL, PREVIEW & ROLE LOCK ── */
    const renderSignatureSlot = (opts: {
        fieldPrefix: string;
        label: string;
        documentTitle: string;
        declarationText: string;
        requiredRole: SignerRoleType;
        expectedSignerName: string;
    }) => {
        const { fieldPrefix, label, documentTitle, declarationText, requiredRole, expectedSignerName } = opts;

        const signedAt: string = dossier[`${fieldPrefix}SignedAt`] || '';
        const stampedSigUrl: string = dossier[`${fieldPrefix}SignatureUrl`] || '';
        const stampedSignerName: string = dossier[`${fieldPrefix}SignerName`] || expectedSignerName;

        const isSigned = Boolean(signedAt);

        // Role authorization: only the matching role (or Super Admin) can sign this slot
        const canSignThisSlot =
            isSuperAdmin ||
            (requiredRole === 'learner' && role === 'learner') ||
            (requiredRole === 'assessor' && role === 'assessor') ||
            (requiredRole === 'moderator' && role === 'moderator');

        const availablePreviewSig =
            (canSignThisSlot ? resolvedSignatures.currentUser : '') ||
            (requiredRole === 'learner'
                ? resolvedSignatures.learner
                : requiredRole === 'assessor'
                    ? resolvedSignatures.assessor
                    : resolvedSignatures.moderator);

        const roleDisplay =
            requiredRole === 'learner'
                ? 'Learner'
                : requiredRole === 'assessor'
                    ? 'Registered Assessor'
                    : 'Internal Moderator';

        return (
            <div
                className="do-modal__subject"
                style={{
                    borderLeftColor: isSigned ? 'var(--do-accent-deep)' : canSignThisSlot ? 'var(--do-ink)' : 'var(--do-line)',
                    background: isSigned ? 'var(--do-accent-bg)' : 'var(--do-surface)',
                    gap: 8,
                }}
            >
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 8 }}>
                    <span>{label}</span>
                    {isSigned ? (
                        <span className="do-status do-t-ok">
                            <CheckCircle2 size={10} /> Signed
                        </span>
                    ) : canSignThisSlot ? (
                        <span className="do-status do-t-info">Ready to Sign</span>
                    ) : (
                        <span className="do-status do-t-neutral">
                            <Lock size={10} /> {roleDisplay} Only
                        </span>
                    )}
                </div>

                {isSigned ? (
                    <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
                        {stampedSigUrl && stampedSigUrl !== 'SIGNED_ELECTRONICALLY' ? (
                            <div
                                style={{
                                    background: '#ffffff',
                                    border: '1px solid var(--do-line)',
                                    padding: '6px 10px',
                                    display: 'inline-flex',
                                    alignItems: 'center',
                                    justifyContent: 'center',
                                    maxWidth: 220,
                                    height: 58,
                                }}
                            >
                                <img
                                    src={stampedSigUrl}
                                    alt={`${stampedSignerName} signature`}
                                    crossOrigin="anonymous"
                                    style={{ maxHeight: 46, maxWidth: '100%', objectFit: 'contain' }}
                                />
                            </div>
                        ) : null}

                        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', flexWrap: 'wrap', gap: 6 }}>
                            <strong style={{ fontSize: '0.8rem' }}>
                                {stampedSignerName} · {signedAt}
                            </strong>
                            {(canSignThisSlot || isAdmin) && (
                                <button
                                    type="button"
                                    className="do-btn do-btn--outline do-btn--xs"
                                    disabled={saving}
                                    onClick={() => handleRevokeSignature(fieldPrefix, documentTitle)}
                                >
                                    <RotateCcw size={10} /> Clear
                                </button>
                            )}
                        </div>
                    </div>
                ) : canSignThisSlot ? (
                    <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
                        {availablePreviewSig ? (
                            <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
                                <div
                                    style={{
                                        background: '#ffffff',
                                        border: '1px dashed var(--do-line)',
                                        padding: '4px 8px',
                                        height: 46,
                                        minWidth: 130,
                                        display: 'inline-flex',
                                        alignItems: 'center',
                                        justifyContent: 'center',
                                    }}
                                    title="Pulled from your profile signature"
                                >
                                    <img
                                        src={availablePreviewSig}
                                        alt="Signature preview"
                                        crossOrigin="anonymous"
                                        style={{ maxHeight: 38, maxWidth: 140, objectFit: 'contain', opacity: 0.85 }}
                                    />
                                </div>
                                <span style={{ fontSize: '0.72rem', color: 'var(--do-muted)' }}>
                                    Profile signature pulled & ready
                                </span>
                            </div>
                        ) : (
                            <span style={{ fontSize: '0.75rem', color: '#b45309', fontWeight: 600 }}>
                                No signature on file — set up your signature in My Profile first.
                            </span>
                        )}

                        <div>
                            <button
                                type="button"
                                className="do-btn do-btn--ink do-btn--xs"
                                disabled={saving}
                                onClick={() =>
                                    openSignaturePreview(fieldPrefix, documentTitle, declarationText, requiredRole)
                                }
                            >
                                <PenTool size={11} /> Preview & Sign
                            </button>
                        </div>
                    </div>
                ) : (
                    <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8 }}>
                        <strong style={{ fontSize: '0.8rem', color: 'var(--do-muted)' }}>
                            Awaiting {roleDisplay} Signature ({expectedSignerName})
                        </strong>
                    </div>
                )}
            </div>
        );
    };

    const renderDocCard = (title: string, docType: string, url?: string, subtitle?: string) => (
        <div
            key={docType}
            className="do-panel"
            style={{
                borderTop: `3px solid ${url ? 'var(--do-accent-deep)' : '#dc2626'}`,
                display: 'flex',
                flexDirection: 'column',
                justifyContent: 'space-between',
            }}
        >
            <div className="do-panel__body" style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 12 }}>
                <div style={{ display: 'flex', alignItems: 'center', gap: 12 }}>
                    <div className="do-card__icon" style={{ color: url ? 'var(--do-accent-deep)' : '#dc2626' }}>
                        <FileText size={18} />
                    </div>
                    <div>
                        <strong style={{ display: 'block', fontSize: '0.86rem', color: 'var(--do-ink)' }}>{title}</strong>
                        {subtitle && <span style={{ display: 'block', fontSize: '0.72rem', color: 'var(--do-muted)' }}>{subtitle}</span>}
                        <span className={`do-status ${url ? 'do-t-ok' : 'do-t-crit'}`} style={{ marginTop: 4 }}>
                            {url ? 'Verified & On File' : 'Document Missing'}
                        </span>
                    </div>
                </div>

                {url ? (
                    <a
                        href={url}
                        target="_blank"
                        rel="noreferrer"
                        className="do-btn do-btn--ink do-btn--xs"
                        style={{ textDecoration: 'none' }}
                    >
                        <Eye size={12} /> View
                    </a>
                ) : (
                    <span className="do-chip">Pending Upload</span>
                )}
            </div>
        </div>
    );

    const SECTIONS: Array<{ id: DossierSectionKey; label: string; icon: any }> = [
        { id: 'checklist', label: `1. PoE Checklist (${checklistCompletedCount}/18)`, icon: ClipboardList },
        { id: 'progress_competence', label: '2. Progress & Competence Report', icon: Award },
        { id: 'learning_plan', label: '3. Learning Plan & Control Sheet', icon: BookOpen },
        { id: 'induction_commitment', label: '4. Induction & Commitment', icon: UserCheck },
        { id: 'evaluation', label: '5. Learner Evaluation (18 Qs)', icon: MessageSquare },
        { id: 'vaccs_moderation', label: '6. Judging Evidence (VACCS)', icon: ShieldCheck },
        { id: 'registration_docs', label: '7. Registration & Supporting Docs', icon: FileBadge },
        { id: 'coaching_appeals', label: '8. Coaching, Appeals & Complaints', icon: Scale },
    ];

    if (loadingDossier) {
        return (
            <div className="do-panel">
                <div className="do-empty" style={{ padding: '3rem', gap: 10 }}>
                    <Loader2 size={22} className="spin" />
                    <span>Compiling QCTO Portfolio of Evidence Dossier…</span>
                </div>
            </div>
        );
    }

    return (
        <div style={{ display: 'flex', flexDirection: 'column', gap: '1.25rem' }}>
            {/* ── DIGITAL SIGNATURE PREVIEW & CONFIRMATION MODAL ── */}
            {pendingSignatureModal &&
                createPortal(
                    <div
                        className="do-page do-modal-overlay"
                        onClick={() => setPendingSignatureModal(null)}
                        style={{ zIndex: 100000 }}
                    >
                        <div
                            className="do-modal do-t-ok"
                            onClick={e => e.stopPropagation()}
                            style={{ maxWidth: 500 }}
                        >
                            <div className="do-modal__head">
                                <div className="do-card__icon">
                                    <PenTool size={18} />
                                </div>
                                <div className="do-modal__titles">
                                    <h2>Preview & Confirm Digital Signature</h2>
                                    <p>{pendingSignatureModal.documentTitle}</p>
                                </div>
                                <button
                                    type="button"
                                    className="do-modal__close"
                                    onClick={() => setPendingSignatureModal(null)}
                                >
                                    <X size={16} />
                                </button>
                            </div>

                            <div className="do-modal__body" style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
                                <div className="do-modal__subject">
                                    <span>Attestation & Declaration</span>
                                    <p style={{ margin: '4px 0 0', fontSize: '0.82rem', lineHeight: 1.5, color: 'var(--do-ink)' }}>
                                        {pendingSignatureModal.declarationText}
                                    </p>
                                </div>

                                <div
                                    style={{
                                        display: 'grid',
                                        gridTemplateColumns: '1fr 1fr',
                                        gap: 10,
                                    }}
                                >
                                    <div className="do-modal__subject">
                                        <span>Signatory</span>
                                        <strong>{pendingSignatureModal.signerName}</strong>
                                    </div>
                                    <div className="do-modal__subject">
                                        <span>Date Stamp</span>
                                        <strong>{moment().format('DD MMMM YYYY')}</strong>
                                    </div>
                                </div>

                                <div>
                                    <span
                                        style={{
                                            display: 'block',
                                            fontFamily: 'var(--font-heading)',
                                            fontSize: '0.68rem',
                                            fontWeight: 700,
                                            letterSpacing: '0.08em',
                                            textTransform: 'uppercase',
                                            color: 'var(--do-muted)',
                                            marginBottom: 6,
                                        }}
                                    >
                                        Signature Preview (Pulled from Profile)
                                    </span>

                                    {pendingSignatureModal.signatureUrl ? (
                                        <div
                                            style={{
                                                background: '#ffffff',
                                                border: '1px solid var(--do-ink)',
                                                padding: '14px',
                                                height: 110,
                                                display: 'flex',
                                                alignItems: 'center',
                                                justifyContent: 'center',
                                            }}
                                        >
                                            <img
                                                src={pendingSignatureModal.signatureUrl}
                                                alt="Digital signature preview"
                                                crossOrigin="anonymous"
                                                style={{ maxHeight: 82, maxWidth: '100%', objectFit: 'contain' }}
                                            />
                                        </div>
                                    ) : (
                                        <div
                                            className="do-modal__subject"
                                            style={{
                                                borderLeftColor: '#dc2626',
                                                background: '#fef2f2',
                                                flexDirection: 'row',
                                                alignItems: 'center',
                                                gap: 10,
                                            }}
                                        >
                                            <AlertTriangle size={18} color="#dc2626" />
                                            <div>
                                                <strong style={{ color: '#991b1b', fontSize: '0.82rem' }}>
                                                    No Signature Found on Profile
                                                </strong>
                                                <p style={{ margin: '2px 0 0', fontSize: '0.76rem', color: '#b91c1c' }}>
                                                    Please draw or upload your digital signature in your Compliance Profile before signing QCTO records.
                                                </p>
                                            </div>
                                        </div>
                                    )}
                                </div>
                            </div>

                            <div className="do-modal__foot">
                                <button
                                    type="button"
                                    className="do-btn do-btn--outline"
                                    onClick={() => setPendingSignatureModal(null)}
                                >
                                    Cancel
                                </button>
                                <button
                                    type="button"
                                    className="do-btn do-btn--accent"
                                    disabled={!pendingSignatureModal.signatureUrl || saving}
                                    onClick={confirmAndApplySignature}
                                >
                                    {saving ? <Loader2 size={13} className="spin" /> : <CheckCircle2 size={13} />}
                                    Confirm & Apply Signature
                                </button>
                            </div>
                        </div>
                    </div>,
                    document.body
                )}

            {/* ── DOSSIER HEADER & COVER METADATA ── */}
            <div className="do-panel" style={{ borderTop: '3px solid var(--do-ink)' }}>
                <div className="do-panel__head" style={{ flexWrap: 'wrap' }}>
                    <h3>
                        <FileBadge size={16} /> QCTO Portfolio of Evidence Dossier · SAQA ID {matchingProgramme?.saqaId || '118707'}
                    </h3>
                    <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
                        <span className={`do-status ${checklistCompletedCount === 18 ? 'do-t-ok' : 'do-t-warn'}`}>
                            {checklistCompletedCount} / 18 Checklist Items Ready
                        </span>
                        {(overriddenChecklistCount > 0 || overriddenModulesCount > 0) && (
                            <span className="do-status do-t-info">
                                <Sliders size={10} /> {overriddenChecklistCount + overriddenModulesCount} Override(s) Active
                            </span>
                        )}
                        <button
                            type="button"
                            className="do-btn do-btn--outline do-btn--xs"
                            onClick={() => window.print()}
                        >
                            <Printer size={12} /> Print Full PoE Dossier
                        </button>
                        <button
                            type="button"
                            className="do-btn do-btn--accent do-btn--xs"
                            disabled={saving}
                            onClick={() => handleSaveDossier()}
                        >
                            {saving ? <Loader2 size={12} className="spin" /> : <Save size={12} />}
                            {saving ? 'Saving…' : 'Save Dossier'}
                        </button>
                    </div>
                </div>

                {/* Cover Sheet Summary Grid */}
                <div className="do-panel__body">
                    <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(220px, 1fr))', gap: 10 }}>
                        <div className="do-modal__subject">
                            <span>Learner Name & ID</span>
                            <strong>{enrollment.fullName} · {enrollment.idNumber}</strong>
                        </div>
                        <div className="do-modal__subject">
                            <span>Programme & NQF Level</span>
                            <strong>{matchingProgramme?.name || '118707 - Software Developer NQF Level 5'}</strong>
                        </div>
                        <div className="do-modal__subject">
                            <span>Registered Assessor & ID</span>
                            <strong>
                                {assignedTeam.assessor}
                                {(assessorStaff as any)?.idNumber ? ` · ${(assessorStaff as any).idNumber}` : ''}
                            </strong>
                        </div>
                        <div className="do-modal__subject">
                            <span>Practicals Place / SDP</span>
                            <strong>{activeEmployerDetails?.companyName || activeCohortName}</strong>
                        </div>
                    </div>
                </div>

                {/* Section Pill Navigation */}
                <div
                    className="do-toolbar"
                    style={{ margin: 0, borderLeft: 'none', borderRight: 'none', borderBottom: 'none', gap: 6 }}
                >
                    {SECTIONS.map(sec => {
                        const Icon = sec.icon;
                        const active = activeSection === sec.id;
                        return (
                            <button
                                key={sec.id}
                                type="button"
                                className="do-btn do-btn--outline do-btn--xs"
                                onClick={() => setActiveSection(sec.id)}
                                style={
                                    active
                                        ? {
                                            background: 'var(--do-ink)',
                                            borderColor: 'var(--do-ink)',
                                            color: 'var(--do-surface)',
                                        }
                                        : undefined
                                }
                            >
                                <Icon size={12} /> {sec.label}
                            </button>
                        );
                    })}
                </div>
            </div>

            {/* ── SECTION 1: AUTOMATED & OVERRIDABLE 18-POINT ASSESSOR POE CHECKLIST ── */}
            {activeSection === 'checklist' && (
                <div className="do-panel">
                    <div className="do-panel__head" style={{ flexWrap: 'wrap' }}>
                        <h3><ClipboardList size={15} /> Assessor PoE Checklist (18-Point QCTO Audit)</h3>
                        <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
                            <span className="do-chip">
                                <Sparkles size={11} style={{ marginRight: 4 }} /> Live Auto-Verified
                            </span>
                            <span className="do-chip">{checklistCompletedCount} / 18 Ready</span>
                        </div>
                    </div>

                    <div className="do-toolbar" style={{ margin: 0, borderTop: 'none', borderLeft: 'none', borderRight: 'none' }}>
                        <div className="do-toolbar__left" style={{ flex: 1 }}>
                            <div style={{ display: 'inline-flex', alignItems: 'center', gap: 4, flexWrap: 'wrap' }}>
                                {([
                                    { id: 'all', label: `All (${resolvedChecklist.length})` },
                                    { id: 'ready', label: `Verified (${checklistCompletedCount})` },
                                    { id: 'attention', label: `Needs Attention (${resolvedChecklist.length - checklistCompletedCount})` },
                                    { id: 'overridden', label: `Overridden (${overriddenChecklistCount})` },
                                ] as const).map(tab => {
                                    const active = checklistFilter === tab.id;
                                    return (
                                        <button
                                            key={tab.id}
                                            type="button"
                                            className="do-btn do-btn--outline do-btn--xs"
                                            onClick={() => setChecklistFilter(tab.id)}
                                            style={
                                                active
                                                    ? {
                                                        background: 'var(--do-ink)',
                                                        borderColor: 'var(--do-ink)',
                                                        color: 'var(--do-surface)',
                                                    }
                                                    : undefined
                                            }
                                        >
                                            {tab.label}
                                        </button>
                                    );
                                })}
                            </div>
                        </div>

                        <div className="do-toolbar__right">
                            {isAssessorOrAdmin && overriddenChecklistCount > 0 && (
                                <button
                                    type="button"
                                    className="do-btn do-btn--crit do-btn--xs"
                                    onClick={handleResetAllChecklistOverrides}
                                    title="Remove all manual overrides and restore live automated checks"
                                >
                                    <RotateCcw size={12} /> Reset All Overrides
                                </button>
                            )}
                        </div>
                    </div>

                    <div className="do-table-scroll">
                        <table className="mlab-table">
                            <thead>
                                <tr>
                                    <th style={{ width: 48 }}>#</th>
                                    <th>Contents</th>
                                    <th style={{ width: 150 }}>Status (Yes / No)</th>
                                    <th style={{ width: 135 }}>Verification Source</th>
                                    <th>Assessor / Moderator Comment</th>
                                </tr>
                            </thead>
                            <tbody>
                                {filteredChecklist.map(row => (
                                    <tr
                                        key={row.id}
                                        className={`do-reg-row ${row.status === 'Yes' || row.status === 'N/A' ? 'do-t-ok' : 'do-t-warn'}`}
                                    >
                                        <td><strong>{row.id}.</strong></td>
                                        <td>
                                            <span style={{ fontWeight: 600, color: 'var(--do-ink)' }}>{row.label}</span>
                                        </td>
                                        <td>
                                            <div className="do-field" style={{ height: 32, minWidth: 105 }}>
                                                <select
                                                    disabled={!isAssessorOrAdmin}
                                                    value={row.status}
                                                    onChange={e =>
                                                        handleOverrideChecklistItem(
                                                            row.id,
                                                            e.target.value as ChecklistStatus,
                                                            row.comment
                                                        )
                                                    }
                                                    style={{ width: '100%' }}
                                                >
                                                    <option value="Yes">Yes</option>
                                                    <option value="No">No</option>
                                                    <option value="N/A">N/A</option>
                                                </select>
                                            </div>
                                        </td>
                                        <td>
                                            {row.isOverridden ? (
                                                <div style={{ display: 'inline-flex', alignItems: 'center', gap: 4 }}>
                                                    <span
                                                        className="do-status do-t-info"
                                                        title={`Overridden by ${row.overriddenBy || 'Assessor'} (${row.overriddenAt || ''}). Auto value: ${row.autoStatus}`}
                                                    >
                                                        Override
                                                    </span>
                                                    {isAssessorOrAdmin && (
                                                        <button
                                                            type="button"
                                                            className="do-btn do-btn--outline do-btn--xs"
                                                            onClick={() => handleResetChecklistItem(row.id)}
                                                            title={`Revert to Auto (${row.autoStatus})`}
                                                            style={{ padding: '0 6px', height: 24 }}
                                                        >
                                                            <RotateCcw size={11} />
                                                        </button>
                                                    )}
                                                </div>
                                            ) : (
                                                <span className="do-chip">
                                                    <Sparkles size={10} style={{ marginRight: 3 }} /> Auto
                                                </span>
                                            )}
                                        </td>
                                        <td>
                                            <div className="do-field" style={{ width: '100%', height: 32 }}>
                                                <input
                                                    type="text"
                                                    disabled={!isAssessorOrAdmin}
                                                    placeholder="Add verification note…"
                                                    value={row.comment}
                                                    onChange={e =>
                                                        handleOverrideChecklistItem(
                                                            row.id,
                                                            row.status,
                                                            e.target.value
                                                        )
                                                    }
                                                    style={{ width: '100%' }}
                                                />
                                            </div>
                                        </td>
                                    </tr>
                                ))}
                            </tbody>
                        </table>
                    </div>
                </div>
            )}

            {/* ── SECTION 2: PROGRESS REPORT & FINAL COMPETENCE RECORD ── */}
            {activeSection === 'progress_competence' && (
                <div className="do-panel">
                    <div className="do-panel__head" style={{ flexWrap: 'wrap' }}>
                        <h3><Award size={15} /> Progress Report & Final Competence Record</h3>
                        <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
                            <span className={`do-status ${effectiveOverallDecision === 'C' ? 'do-t-ok' : effectiveOverallDecision === 'NYC' ? 'do-t-crit' : 'do-t-warn'}`}>
                                {effectiveOverallDecision === 'C'
                                    ? 'Decision: Competent (C)'
                                    : effectiveOverallDecision === 'NYC'
                                        ? 'Decision: Not Yet Competent (NYC)'
                                        : 'Decision: Pending'}
                            </span>
                            <div className="do-field" style={{ height: 32 }}>
                                <Filter size={12} />
                                <span>Overall Override:</span>
                                <select
                                    disabled={!isAssessorOrAdmin}
                                    value={dossier.overallDecisionOverridden ? dossier.overallDecision : 'AUTO'}
                                    onChange={e => handleOverrideOverallDecision(e.target.value)}
                                >
                                    <option value="AUTO">
                                        Auto ({computedOverallDecision || 'Pending'})
                                    </option>
                                    <option value="C">Override: C — Competent</option>
                                    <option value="NYC">Override: NYC — Not Yet Competent</option>
                                </select>
                            </div>
                        </div>
                    </div>

                    <div className="do-table-scroll">
                        <table className="mlab-table">
                            <thead>
                                <tr>
                                    <th>Module Code</th>
                                    <th>Module Title</th>
                                    <th>Component</th>
                                    <th>Assessments</th>
                                    <th>Outcome (C / NYC)</th>
                                    {isAssessorOrAdmin && <th style={{ width: 190 }}>Assessor Override</th>}
                                </tr>
                            </thead>
                            <tbody>
                                {allModuleRows.length === 0 ? (
                                    <tr>
                                        <td colSpan={isAssessorOrAdmin ? 6 : 5}>
                                            <div className="do-empty">No curriculum modules linked to this cohort.</div>
                                        </td>
                                    </tr>
                                ) : (
                                    allModuleRows.map((m, i) => (
                                        <tr
                                            key={`${m.code}_${i}`}
                                            className={`do-reg-row ${m.outcome === 'C' ? 'do-t-ok' : m.outcome === 'NYC' ? 'do-t-crit' : 'do-t-neutral'}`}
                                        >
                                            <td style={{ fontFamily: 'monospace', fontWeight: 700 }}>{m.code}</td>
                                            <td>{m.title}</td>
                                            <td><span className="do-chip">{m.category.replace(' MODULE', '')}</span></td>
                                            <td>
                                                <span className="do-chip">
                                                    {m.competentAssessments}/{m.totalAssessments} Competent
                                                </span>
                                            </td>
                                            <td>
                                                <div style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}>
                                                    <span className={`do-status ${m.outcome === 'C' ? 'do-t-ok' : m.outcome === 'NYC' ? 'do-t-crit' : 'do-t-warn'}`}>
                                                        {m.outcome}
                                                    </span>
                                                    {m.isOverridden && (
                                                        <span className="do-status do-t-info">Override</span>
                                                    )}
                                                </div>
                                            </td>
                                            {isAssessorOrAdmin && (
                                                <td>
                                                    <div className="do-field" style={{ height: 30, width: '100%' }}>
                                                        <select
                                                            value={m.isOverridden ? m.outcome : 'AUTO'}
                                                            onChange={e => handleOverrideModuleOutcome(m.code, e.target.value)}
                                                            style={{ width: '100%' }}
                                                        >
                                                            <option value="AUTO">Auto ({m.autoOutcome})</option>
                                                            <option value="C">Override: C</option>
                                                            <option value="NYC">Override: NYC</option>
                                                            <option value="Pending">Override: Pending</option>
                                                        </select>
                                                    </div>
                                                </td>
                                            )}
                                        </tr>
                                    ))
                                )}
                            </tbody>
                        </table>
                    </div>

                    <div className="do-panel__body" style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
                        <div className="do-modal__field">
                            <label>Additional Feedback / Override Rationale from Learner or Assessor</label>
                            <textarea
                                rows={2}
                                disabled={!isStaff}
                                value={dossier.assessorFeedback}
                                onChange={e => setDossier((prev: any) => ({ ...prev, assessorFeedback: e.target.value }))}
                                placeholder="Enter overall progress, override justification, or moderation feedback…"
                                style={{
                                    width: '100%',
                                    background: 'var(--do-surface)',
                                    color: 'var(--do-ink)',
                                    border: '1px solid var(--do-line)',
                                    borderRadius: 0,
                                    padding: '8px 10px',
                                    fontFamily: 'inherit',
                                    fontSize: '0.82rem',
                                }}
                            />
                        </div>

                        <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(240px, 1fr))', gap: 10 }}>
                            {renderSignatureSlot({
                                fieldPrefix: 'learnerProgress',
                                label: 'Learner Sign & Date',
                                documentTitle: 'Progress Report & Final Competence Record',
                                declarationText: `I, ${enrollment.fullName}, acknowledge the module progress outcomes and feedback recorded on my QCTO Progress Report.`,
                                requiredRole: 'learner',
                                expectedSignerName: enrollment.fullName,
                            })}
                            {renderSignatureSlot({
                                fieldPrefix: 'assessorDeclaration',
                                label: 'Assessor Sign & Date',
                                documentTitle: 'Competence Record & Final Assessment Report',
                                declarationText: `I, ${assignedTeam.assessor}, declare that ${enrollment.fullName} has been assessed against the QCTO qualification standards and the recorded competence outcomes are valid and authentic.`,
                                requiredRole: 'assessor',
                                expectedSignerName: assignedTeam.assessor,
                            })}
                            {renderSignatureSlot({
                                fieldPrefix: 'moderator',
                                label: 'Moderator Endorsement Sign & Date',
                                documentTitle: 'Internal Moderation Endorsement',
                                declarationText: `I, ${assignedTeam.moderator}, confirm that internal quality assurance moderation has been conducted on ${enrollment.fullName}'s Portfolio of Evidence.`,
                                requiredRole: 'moderator',
                                expectedSignerName: assignedTeam.moderator,
                            })}
                        </div>
                    </div>
                </div>
            )}

            {/* ── SECTION 3: ACTUAL LEARNING PLAN & EVIDENCE CONTROL SHEET ── */}
            {activeSection === 'learning_plan' && (
                <div className="do-panel">
                    <div className="do-panel__head">
                        <h3><BookOpen size={15} /> Actual Learning Plan & Evidence Control Sheet</h3>
                        <span className="do-chip">Declaration by Assessor</span>
                    </div>
                    <div className="do-table-scroll">
                        <table className="mlab-table">
                            <thead>
                                <tr>
                                    <th>Unit / Module Code</th>
                                    <th>Facilitated By</th>
                                    <th>Facilitation Date</th>
                                    <th>Evidence Collection</th>
                                    <th>Outcome</th>
                                </tr>
                            </thead>
                            <tbody>
                                {allModuleRows.map((m, idx) => (
                                    <tr key={`lp_${m.code}_${idx}`}>
                                        <td style={{ fontFamily: 'monospace', fontWeight: 700 }}>{m.code}</td>
                                        <td>{m.facilitator}</td>
                                        <td>{m.facilitationDate}</td>
                                        <td>{m.evidenceDate}</td>
                                        <td>
                                            <div style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}>
                                                <span className={`do-status ${m.outcome === 'C' ? 'do-t-ok' : m.outcome === 'NYC' ? 'do-t-crit' : 'do-t-warn'}`}>
                                                    {m.outcome}
                                                </span>
                                                {m.isOverridden && <span className="do-status do-t-info">Override</span>}
                                            </div>
                                        </td>
                                    </tr>
                                ))}
                            </tbody>
                        </table>
                    </div>
                    <div className="do-panel__body" style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
                        <div className="do-modal__subject" style={{ borderLeftColor: 'var(--do-accent-deep)' }}>
                            <span>Declaration by Assessor</span>
                            <p style={{ margin: '4px 0 0', fontSize: '0.82rem', color: 'var(--do-ink)' }}>
                                I, <strong>{assignedTeam.assessor}</strong>, declare that <strong>{enrollment.fullName}</strong> has completed the above components and has fulfilled the requirements of the programme ({matchingProgramme?.name || '118707 Software Developer NQF Level 5'}).
                            </p>
                        </div>

                        {renderSignatureSlot({
                            fieldPrefix: 'assessorDeclaration',
                            label: 'Assessor Declaration Signature',
                            documentTitle: 'Actual Learning Plan — Declaration by Assessor',
                            declarationText: `I, ${assignedTeam.assessor}, declare that ${enrollment.fullName} has completed the listed components and fulfilled the requirements of the programme.`,
                            requiredRole: 'assessor',
                            expectedSignerName: assignedTeam.assessor,
                        })}
                    </div>
                </div>
            )}

            {/* ── SECTION 4: PROGRAMME INDUCTION & LETTER OF COMMITMENT ── */}
            {activeSection === 'induction_commitment' && (
                <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(360px, 1fr))', gap: '1.25rem' }}>
                    <div className="do-panel">
                        <div className="do-panel__head">
                            <h3><UserCheck size={15} /> Programme Induction Checklist</h3>
                            <span className="do-chip">
                                {Object.values(dossier.inductionTicks || {}).filter(Boolean).length} / {INDUCTION_ITEMS.length}
                            </span>
                        </div>
                        <div className="do-panel__body" style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
                            {INDUCTION_ITEMS.map((item, idx) => {
                                const checked = Boolean(dossier.inductionTicks?.[idx]);
                                return (
                                    <div
                                        key={idx}
                                        onClick={() => {
                                            if (role === 'learner' || isAdmin) {
                                                setDossier((prev: any) => ({
                                                    ...prev,
                                                    inductionTicks: { ...prev.inductionTicks, [idx]: !checked },
                                                }));
                                            }
                                        }}
                                        style={{
                                            display: 'flex',
                                            alignItems: 'center',
                                            gap: 10,
                                            padding: '6px 8px',
                                            border: '1px solid var(--do-line-soft)',
                                            cursor: role === 'learner' || isAdmin ? 'pointer' : 'default',
                                            background: checked ? 'var(--do-accent-bg)' : 'var(--do-surface)',
                                        }}
                                    >
                                        {checked ? <CheckSquare size={15} color="var(--do-accent-deep)" /> : <Square size={15} color="var(--do-muted)" />}
                                        <span style={{ fontSize: '0.8rem', color: 'var(--do-ink)' }}>{item}</span>
                                    </div>
                                );
                            })}

                            <div style={{ marginTop: 6 }}>
                                {renderSignatureSlot({
                                    fieldPrefix: 'induction',
                                    label: 'Learner Induction Acknowledgement',
                                    documentTitle: 'Programme Induction Acknowledgement',
                                    declarationText: `I, ${enrollment.fullName}, hereby acknowledge that I have been inducted in all 14 programme areas above and have received all relevant learning material.`,
                                    requiredRole: 'learner',
                                    expectedSignerName: enrollment.fullName,
                                })}
                            </div>
                        </div>
                    </div>

                    <div className="do-panel">
                        <div className="do-panel__head">
                            <h3><FileText size={15} /> Letter of Commitment from Learner</h3>
                            <span className={`do-status ${dossier.commitmentLearnerSignedAt ? 'do-t-ok' : 'do-t-warn'}`}>
                                {dossier.commitmentLearnerSignedAt ? 'Signed' : 'Pending'}
                            </span>
                        </div>
                        <div className="do-panel__body" style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
                            <p style={{ margin: 0, fontSize: '0.82rem', lineHeight: 1.55, color: 'var(--do-ink)' }}>
                                I undertake to fulfil all the requirements of the assessment and training practices as specified by the assessor and service provider. I also declare that all the work handed in including assignments and case studies is authentic (my own work) and current.
                            </p>
                            <div className="do-modal__field">
                                <label>Province and Town of Course Attending</label>
                                <div className="do-field" style={{ width: '100%', height: 36 }}>
                                    <input
                                        type="text"
                                        disabled={role !== 'learner' && !isAdmin}
                                        value={dossier.commitmentProvinceTown}
                                        onChange={e => setDossier((prev: any) => ({ ...prev, commitmentProvinceTown: e.target.value }))}
                                        placeholder="e.g. Northern Cape · Kimberley / Gauteng · Johannesburg"
                                        style={{ width: '100%' }}
                                    />
                                </div>
                            </div>

                            {renderSignatureSlot({
                                fieldPrefix: 'commitmentLearner',
                                label: 'Learner Signature',
                                documentTitle: 'Letter of Commitment from Learner',
                                declarationText: `I, ${enrollment.fullName}, undertake to fulfil all assessment and training requirements and declare that all submitted work is authentic and my own.`,
                                requiredRole: 'learner',
                                expectedSignerName: enrollment.fullName,
                            })}

                            {renderSignatureSlot({
                                fieldPrefix: 'commitmentAssessor',
                                label: 'Received by Assessor (Counter-Signature)',
                                documentTitle: 'Letter of Commitment — Assessor Receipt',
                                declarationText: `I, ${assignedTeam.assessor}, confirm receipt of ${enrollment.fullName}'s signed Letter of Commitment.`,
                                requiredRole: 'assessor',
                                expectedSignerName: assignedTeam.assessor,
                            })}
                        </div>
                    </div>
                </div>
            )}

            {/* ── SECTION 5: LEARNER EVALUATION REPORT ── */}
            {activeSection === 'evaluation' && (
                <div className="do-panel">
                    <div className="do-panel__head" style={{ flexWrap: 'wrap' }}>
                        <h3><MessageSquare size={15} /> Learner Evaluation Report (18 QCTO Questions)</h3>
                        <span className="do-chip">
                            {Object.values(dossier.evaluationResponses || {}).filter(v => String(v || '').trim() !== '').length} / {LEARNER_EVALUATION_QUESTIONS.length} Answered
                        </span>
                    </div>
                    <div className="do-table-scroll">
                        <table className="mlab-table">
                            <thead>
                                <tr>
                                    <th style={{ width: 44 }}>No</th>
                                    <th>Question</th>
                                    <th style={{ width: '42%' }}>Learner Response</th>
                                </tr>
                            </thead>
                            <tbody>
                                {LEARNER_EVALUATION_QUESTIONS.map((q, idx) => (
                                    <tr key={idx}>
                                        <td><strong>{idx + 1}</strong></td>
                                        <td style={{ fontSize: '0.8rem' }}>{q}</td>
                                        <td>
                                            <div className="do-field" style={{ width: '100%', height: 32 }}>
                                                <input
                                                    type="text"
                                                    disabled={role !== 'learner' && !isAdmin}
                                                    value={dossier.evaluationResponses?.[idx] || ''}
                                                    onChange={e =>
                                                        setDossier((prev: any) => ({
                                                            ...prev,
                                                            evaluationResponses: {
                                                                ...prev.evaluationResponses,
                                                                [idx]: e.target.value,
                                                            },
                                                        }))
                                                    }
                                                    placeholder="Enter learner response…"
                                                    style={{ width: '100%' }}
                                                />
                                            </div>
                                        </td>
                                    </tr>
                                ))}
                            </tbody>
                        </table>
                    </div>

                    <div className="do-panel__body" style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(240px, 1fr))', gap: 10 }}>
                        {renderSignatureSlot({
                            fieldPrefix: 'evaluationLearner',
                            label: 'Learner Signature',
                            documentTitle: 'Learner Evaluation Report',
                            declarationText: `I, ${enrollment.fullName}, confirm that the evaluation responses recorded above reflect my true assessment experience.`,
                            requiredRole: 'learner',
                            expectedSignerName: enrollment.fullName,
                        })}
                        {renderSignatureSlot({
                            fieldPrefix: 'evaluationAssessor',
                            label: 'Assessor Signature',
                            documentTitle: 'Learner Evaluation Report — Assessor Review',
                            declarationText: `I, ${assignedTeam.assessor}, have reviewed the learner's post-assessment evaluation feedback.`,
                            requiredRole: 'assessor',
                            expectedSignerName: assignedTeam.assessor,
                        })}
                        {renderSignatureSlot({
                            fieldPrefix: 'evaluationModerator',
                            label: 'Moderator Signature',
                            documentTitle: 'Learner Evaluation Report — Moderator Verification',
                            declarationText: `I, ${assignedTeam.moderator}, verify that the Learner Evaluation Report is complete and filed in the PoE.`,
                            requiredRole: 'moderator',
                            expectedSignerName: assignedTeam.moderator,
                        })}
                    </div>
                </div>
            )}

            {/* ── SECTION 6: JUDGING EVIDENCE · VACCS RUBRIC ── */}
            {activeSection === 'vaccs_moderation' && (
                <div className="do-panel">
                    <div className="do-panel__head">
                        <h3><ShieldCheck size={15} /> Judging Evidence — VACCS Assessment Principles</h3>
                        <span className="do-status do-t-ok">Valid · Authentic · Current · Consistent · Sufficient</span>
                    </div>
                    <div className="do-table-scroll">
                        <table className="mlab-table">
                            <thead>
                                <tr>
                                    <th>Assessment Principle</th>
                                    <th>QCTO Verification Criteria</th>
                                    <th style={{ width: 140 }}>Knowledge (Y/N)</th>
                                    <th style={{ width: 140 }}>Practical (Y/N)</th>
                                </tr>
                            </thead>
                            <tbody>
                                {VACCS_PRINCIPLES.map(p => {
                                    const entry = dossier.vaccsMatrix?.[p.key] || { knowledge: true, practical: true };
                                    return (
                                        <tr key={p.key} className="do-reg-row do-t-ok">
                                            <td><strong>{p.label}</strong></td>
                                            <td style={{ fontSize: '0.8rem', color: 'var(--do-muted)' }}>{p.desc}</td>
                                            <td>
                                                <button
                                                    type="button"
                                                    disabled={!isAssessorOrAdmin}
                                                    className="do-btn do-btn--outline do-btn--xs"
                                                    onClick={() =>
                                                        setDossier((prev: any) => ({
                                                            ...prev,
                                                            vaccsMatrix: {
                                                                ...prev.vaccsMatrix,
                                                                [p.key]: { ...entry, knowledge: !entry.knowledge },
                                                            },
                                                        }))
                                                    }
                                                    style={
                                                        entry.knowledge
                                                            ? {
                                                                background: 'var(--do-ink)',
                                                                borderColor: 'var(--do-ink)',
                                                                color: 'var(--do-accent)',
                                                            }
                                                            : undefined
                                                    }
                                                >
                                                    {entry.knowledge ? <CheckSquare size={12} /> : <Square size={12} />}
                                                    {entry.knowledge ? 'Yes (Y)' : 'No (N)'}
                                                </button>
                                            </td>
                                            <td>
                                                <button
                                                    type="button"
                                                    disabled={!isAssessorOrAdmin}
                                                    className="do-btn do-btn--outline do-btn--xs"
                                                    onClick={() =>
                                                        setDossier((prev: any) => ({
                                                            ...prev,
                                                            vaccsMatrix: {
                                                                ...prev.vaccsMatrix,
                                                                [p.key]: { ...entry, practical: !entry.practical },
                                                            },
                                                        }))
                                                    }
                                                    style={
                                                        entry.practical
                                                            ? {
                                                                background: 'var(--do-ink)',
                                                                borderColor: 'var(--do-ink)',
                                                                color: 'var(--do-accent)',
                                                            }
                                                            : undefined
                                                    }
                                                >
                                                    {entry.practical ? <CheckSquare size={12} /> : <Square size={12} />}
                                                    {entry.practical ? 'Yes (Y)' : 'No (N)'}
                                                </button>
                                            </td>
                                        </tr>
                                    );
                                })}
                            </tbody>
                        </table>
                    </div>

                    <div className="do-panel__body" style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(260px, 1fr))', gap: 10 }}>
                        {renderSignatureSlot({
                            fieldPrefix: 'vaccsAssessor',
                            label: 'Assessor Signature (VACCS Attestation)',
                            documentTitle: 'Judging Evidence — VACCS Principles',
                            declarationText: `I, ${assignedTeam.assessor}, confirm that all submitted evidence satisfies the Valid, Authentic, Current, Consistent, and Sufficient (VACCS) assessment principles.`,
                            requiredRole: 'assessor',
                            expectedSignerName: assignedTeam.assessor,
                        })}
                        {renderSignatureSlot({
                            fieldPrefix: 'vaccsLearner',
                            label: 'Learner Signature',
                            documentTitle: 'Judging Evidence — Learner Acknowledgement',
                            declarationText: `I, ${enrollment.fullName}, acknowledge the VACCS evidence judgement criteria applied to my Portfolio of Evidence.`,
                            requiredRole: 'learner',
                            expectedSignerName: enrollment.fullName,
                        })}
                    </div>
                </div>
            )}

            {/* ── SECTION 7: REGISTRATION FORM & SUPPORTING DOCUMENTS ── */}
            {activeSection === 'registration_docs' && (
                <div style={{ display: 'flex', flexDirection: 'column', gap: '1.25rem' }}>
                    <div className="do-panel">
                        <div className="do-panel__head">
                            <h3><UserCheck size={15} /> Learner Registration Form (Auto-Hydrated)</h3>
                            <span className="do-chip">QCTO LEISA Verified</span>
                        </div>
                        <div className="do-panel__body" style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(210px, 1fr))', gap: 10 }}>
                            <div className="do-modal__subject"><span>Full Name</span><strong>{enrollment.fullName}</strong></div>
                            <div className="do-modal__subject"><span>National ID</span><strong>{enrollment.idNumber}</strong></div>
                            <div className="do-modal__subject"><span>Equity / Gender</span><strong>{enrollment.demographics?.equityCode || '—'} · {enrollment.demographics?.genderCode || '—'}</strong></div>
                            <div className="do-modal__subject"><span>Home Language</span><strong>{enrollment.demographics?.homeLanguageCode || '—'}</strong></div>
                            <div className="do-modal__subject"><span>Email & Cell</span><strong>{enrollment.email || '—'} · {enrollment.phone || '—'}</strong></div>
                            <div className="do-modal__subject"><span>Province & Municipality</span><strong>{enrollment.demographics?.provinceCode || '—'} · {enrollment.demographics?.localMunicipality || '—'}</strong></div>
                            <div className="do-modal__subject" style={{ gridColumn: '1 / -1' }}>
                                <span>Residential Address</span>
                                <strong>
                                    {[enrollment.demographics?.learnerHomeAddress1, enrollment.demographics?.learnerHomeAddress2, enrollment.demographics?.learnerHomeAddressPostalCode]
                                        .filter(Boolean)
                                        .join(', ') || 'On file in learner profile'}
                                </strong>
                            </div>
                        </div>
                    </div>

                    <div className="do-panel">
                        <div className="do-panel__head">
                            <h3><FileBadge size={15} /> Supporting Documents (Section 13)</h3>
                            <span className="do-chip">Certified Copies & Registers</span>
                        </div>
                        <div className="do-panel__body">
                            <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(300px, 1fr))', gap: '1rem' }}>
                                {renderDocCard('1. Certified Copy of Learner ID', 'id', idUrl, 'Must not be older than 3 months at filing')}
                                {renderDocCard('2. Certified Copy of Qualifications', 'qual', qualUrl, 'SAQA evaluation required if foreign')}
                                {renderDocCard('3. Learner Curriculum Vitae (CV)', 'cv', cvUrl)}
                                {renderDocCard('4. Proof of Residential Address', 'poa', poaUrl)}
                                {renderDocCard('5. Learner Agreement', 'agreement', agreementUrl)}
                                {uploadedDocs
                                    .filter((d: any) => !['id', 'qual', 'cv', 'poa', 'agreement'].includes(d.id))
                                    .map((d: any, idx: number) =>
                                        renderDocCard(d.name || 'Additional Supporting Document', d.id || `extra_${idx}`, d.url)
                                    )}
                            </div>
                        </div>
                    </div>
                </div>
            )}

            {/* ── SECTION 8: COACHING RECORD, APPEALS & COMPLAINTS ── */}
            {activeSection === 'coaching_appeals' && (
                <div style={{ display: 'flex', flexDirection: 'column', gap: '1.25rem' }}>
                    <div className="do-panel">
                        <div className="do-panel__head">
                            <h3><BookOpen size={15} /> Learner Coaching Record</h3>
                            <span className="do-chip">{coachingSessions.length} Session{coachingSessions.length !== 1 ? 's' : ''}</span>
                        </div>
                        {coachingSessions.length === 0 ? (
                            <div className="do-empty">No 1-on-1 coaching sessions logged yet.</div>
                        ) : (
                            <div className="do-table-scroll">
                                <table className="mlab-table">
                                    <thead>
                                        <tr>
                                            <th>Date</th>
                                            <th>Facilitator / Mentor</th>
                                            <th>Topic / On-Job Coaching</th>
                                            <th>Status</th>
                                        </tr>
                                    </thead>
                                    <tbody>
                                        {coachingSessions.map(cs => (
                                            <tr key={cs.id}>
                                                <td>{cs.dateTime ? moment(cs.dateTime).format('DD MMM YYYY') : '—'}</td>
                                                <td>{cs.staffName || assignedTeam.facilitator}</td>
                                                <td>{cs.topic || cs.notes || 'Remediation Coaching'}</td>
                                                <td><span className="do-status do-t-ok">{cs.status}</span></td>
                                            </tr>
                                        ))}
                                    </tbody>
                                </table>
                            </div>
                        )}
                    </div>

                    <div className="do-panel">
                        <div className="do-panel__head">
                            <h3><Scale size={15} /> Appeals & Learner Complaint Log</h3>
                            <span className="do-chip">{appealsList.length} Appeal{appealsList.length !== 1 ? 's' : ''} · {(dossier.complaints || []).length} Complaint{(dossier.complaints || []).length !== 1 ? 's' : ''}</span>
                        </div>
                        <div className="do-panel__body" style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
                            {appealsList.length > 0 && (
                                <div className="do-modal__subject" style={{ borderLeftColor: '#dc2626', background: '#fef2f2' }}>
                                    <span>Active / Historical Module Appeals</span>
                                    {appealsList.map(ap => (
                                        <strong key={ap.id} style={{ fontSize: '0.8rem', color: '#991b1b' }}>
                                            {ap.moduleNumber} — {ap.title}: {ap.appeal?.reason || 'Formal appeal lodged'}
                                        </strong>
                                    ))}
                                </div>
                            )}

                            <div style={{ display: 'flex', gap: 8, alignItems: 'center' }}>
                                <div className="do-field" style={{ flex: 1, height: 36 }}>
                                    <input
                                        type="text"
                                        value={newComplaintText}
                                        onChange={e => setNewComplaintText(e.target.value)}
                                        placeholder="Log a formal learner complaint (Nature of Complaint)…"
                                        style={{ width: '100%' }}
                                    />
                                </div>
                                <button type="button" className="do-btn do-btn--ink" onClick={handleAddComplaint}>
                                    Log Complaint
                                </button>
                            </div>

                            {(dossier.complaints || []).map((c: any) => (
                                <div key={c.id} className="do-modal__subject">
                                    <span>{c.date} · Received by {c.receivedBy}</span>
                                    <strong>{c.nature}</strong>
                                </div>
                            ))}
                        </div>
                    </div>
                </div>
            )}
        </div>
    );
};
// src/components/views/MentorApprovalView/MentorApprovalView.tsx

import React, { useEffect, useState, useMemo } from 'react';
import { useParams, useNavigate, useLocation, useSearchParams } from 'react-router-dom';
import { createPortal } from 'react-dom';
import {
  CheckCircle, AlertCircle, Loader2,
  Check, CalendarRange, Info, ShieldCheck, Clock,
  XCircle, MessageSquare, Square, CheckSquare,
  Eye, EyeOff, ExternalLink, Paperclip, History, Edit2, PenTool, ListChecks, Link2, FileCode,
  FileText, ArrowLeft, Lock, UserCheck, X, ChevronDown, ChevronUp, Award, PackageCheck, Wrench
} from 'lucide-react';
import moment from 'moment';
import { getFunctions, httpsCallable } from 'firebase/functions';
import { doc, getDoc, updateDoc, collection, query, where, getDocs, limit } from 'firebase/firestore';
import { onAuthStateChanged } from 'firebase/auth';
import { db, auth } from '../../../lib/firebase';
import { useStore } from '../../../store/useStore';
import { getSfiaSkillByCode, SFIA_LEVEL_META, type SfiaLevel, type SfiaSkillSelection } from '../../../data/sfiaCatalog';

import ReactQuill from 'react-quill-new';
import 'react-quill-new/dist/quill.snow.css';

import '../DashboardOverview/DashboardOverview.css';
import './MentorApprovalView.css';
import mLabLogo from '../../../assets/logo/mlab_logo_white.png';
import { StatusModal, type StatusType } from '../../common/StatusModal/StatusModal';
import { SignatureSetupModal } from '../../auth/SignatureSetupModal';

interface WorkplaceLog {
  id: string;
  learnerId: string;
  learnerName?: string;
  totalHours?: number;
  dateString?: string;
  startTime?: string;
  endTime?: string;
  tasksPerformed?: string;
  isQctoAligned?: boolean;
  alignmentFramework?: 'qcto' | 'sfia' | 'general';
  sfiaAlignment?: any;
  moduleName?: string;
  topicCode?: string;
  topicTitle?: string;
  cohortId?: string;
  workActivityCode?: string;
  workActivityLabel?: string;
  evidenceUrl?: string;
  rejectionReason?: string;
  supervisorComment?: string;
  selectedMilestones?: string[];
  customEvidenceTracking?: any[];
  cwkEvidence?: Record<string, string>;
  history?: any[];
  employerId?: string;
  placementId?: string;
  mentorId?: string;
  secondaryMentorIds?: string[];
  mentorEmail?: string;
  status?: string;
  [key: string]: any;
}

interface GroupedLearner {
  learnerName: string;
  totalHours: number;
  entries: WorkplaceLog[];
}

interface LogDecision {
  status?: 'approved' | 'rejected';
  reason: string;
}

type Tone = 'ok' | 'info' | 'warn' | 'crit' | 'neutral' | 'violet';

const resolveLogFramework = (entry: any): 'qcto' | 'sfia' | 'general' => {
  if (entry?.alignmentFramework === 'sfia' || entry?.alignmentFramework === 'qcto' || entry?.alignmentFramework === 'general') {
    return entry.alignmentFramework;
  }
  if (Array.isArray(entry?.sfiaAlignment?.skills) && entry.sfiaAlignment.skills.length > 0) {
    return 'sfia';
  }
  return entry?.isQctoAligned ? 'qcto' : 'general';
};

function FullScreenCard({ tone, icon, title, message, buttonLabel, onButton }: {
  tone: Tone;
  icon: React.ReactNode;
  title: string;
  message: string;
  buttonLabel?: string;
  onButton?: () => void;
}) {
  return (
    <div
      className="do-page"
      style={{
        position: 'absolute',
        inset: 0,
        overflowY: 'auto',
        alignItems: 'center',
        justifyContent: 'center',
        padding: '1.5rem'
      }}
    >
      <div className={`do-panel ${tone}`} style={{ maxWidth: 460, width: '100%', borderTop: '3px solid var(--t)' }}>
        <div className="do-panel__body" style={{ display: 'flex', flexDirection: 'column', alignItems: 'center', textAlign: 'center', gap: '1rem', padding: '2.25rem 1.75rem' }}>
          <div className="do-card__icon" style={{ width: 52, height: 52 }}>{icon}</div>
          <h2 style={{ margin: 0, fontFamily: 'var(--font-heading)', fontSize: '1.15rem', fontWeight: 700, letterSpacing: '0.06em', textTransform: 'uppercase', color: 'var(--do-ink)' }}>
            {title}
          </h2>
          <p style={{ margin: 0, fontSize: '0.85rem', lineHeight: 1.55, color: 'var(--do-muted)' }}>
            {message}
          </p>
          {buttonLabel && onButton && (
            <button type="button" className="do-btn do-btn--ink" style={{ marginTop: 4 }} onClick={onButton}>
              {buttonLabel}
            </button>
          )}
        </div>
      </div>
    </div>
  );
}

export const MentorApprovalView: React.FC = () => {
  const { tokenId } = useParams();
  const navigate = useNavigate();
  const location = useLocation();
  const [searchParams] = useSearchParams();
  const user = useStore((state: any) => state.user);

  const [loading, setLoading] = useState(true);
  const [isSaving, setIsSaving] = useState(false);
  const [tokenData, setTokenData] = useState<any>(null);
  const [logs, setLogs] = useState<GroupedLearner[]>([]);
  const [status, setStatus] = useState<'valid' | 'expired' | 'already_approved' | 'not_found'>('valid');

  const [authUid, setAuthUid] = useState<string>(() => String(auth.currentUser?.uid || user?.uid || '').trim());
  const [isAuthenticated, setIsAuthenticated] = useState<boolean>(Boolean(auth.currentUser || user?.uid));
  const [isDirectLogMode, setIsDirectLogMode] = useState(false);
  const [isAuthorizedSignatory, setIsAuthorizedSignatory] = useState(false);
  const [signatoryBlockReason, setSignatoryBlockReason] = useState<string>('');

  const [resolvedModulesByLearner, setResolvedModulesByLearner] = useState<Record<string, any[]>>({});

  const [registeredModal, setRegisteredModal] = useState<{
    isOpen: boolean;
    type: StatusType;
    title: string;
    message: string;
  } | null>(null);

  const [existingSignatureUrl, setExistingSignatureUrl] = useState<string | null>(null);
  const [pendingSignatureBase64, setPendingSignatureBase64] = useState<string | null>(null);
  const [showSignatureModal, setShowSignatureModal] = useState(false);

  const [decisions, setDecisions] = useState<Record<string, LogDecision>>({});

  const [selectedIds, setSelectedIds] = useState<Set<string>>(new Set());
  const [showBulkModal, setShowBulkModal] = useState<'approve' | 'reject' | null>(null);
  const [bulkReason, setBulkReason] = useState('');

  const [previewEvidenceId, setPreviewEvidenceId] = useState<string | null>(null);
  const [previewCustomSeId, setPreviewCustomSeId] = useState<string | null>(null);
  const [previewCwkId, setPreviewCwkId] = useState<string | null>(null);

  const [expandedHistoryIds, setExpandedHistoryIds] = useState<Set<string>>(new Set());
  const [expandedTasksIds, setExpandedTasksIds] = useState<Set<string>>(new Set());
  const [showFullReason, setShowFullReason] = useState(false);

  const isExplicitReadOnly = searchParams.get('readOnly') === 'true' || searchParams.get('mode') === 'readOnly';
  const [isLogFinalized, setIsLogFinalized] = useState(false);
  const isReadOnly = isExplicitReadOnly || isLogFinalized || !isAuthorizedSignatory;

  const resolvedActiveUid = String(user?.uid || auth.currentUser?.uid || authUid || '').trim();

  const isImageFile = (url: string) => {
    if (!url) return false;
    const cleanUrl = url.split('?')[0];
    return /\.(jpeg|jpg|gif|png|webp|svg)$/i.test(cleanUrl);
  };

  const handleBackNavigation = (e?: React.MouseEvent) => {
    if (e) {
      e.preventDefault();
      e.stopPropagation();
    }

    const authed = isAuthenticated || Boolean(resolvedActiveUid);
    if (authed) {
      if (window.history.length > 1) {
        navigate(-1);
      } else {
        window.close();
      }
      return;
    }

    navigate('/login', { replace: true });
  };

  // ─── CACHE-FIRST, SINGLE-RUN ASSIGNED-MENTOR VERIFICATION & DATA HYDRATION ───
  useEffect(() => {
    let cancelled = false;

    const fetchSecureData = async () => {
      if (!tokenId) return;
      setLoading(true);
      setSignatoryBlockReason('');

      try {
        const currentAuthUser = await new Promise<any>((resolve) => {
          if (auth.currentUser) {
            resolve(auth.currentUser);
            return;
          }
          const unsubscribe = onAuthStateChanged(auth, (u) => {
            unsubscribe();
            resolve(u);
          });
        });

        if (cancelled) return;

        const storeSnapshot = useStore.getState() as any;
        const storeLearners: any[] = storeSnapshot.learners || [];
        const storeStaff: any[] = storeSnapshot.staff || [];
        const storeEmployers: any[] = storeSnapshot.employers || [];
        const storePlacements: any[] = storeSnapshot.placements || [];

        const activeUser = currentAuthUser || user;
        const authed = Boolean(activeUser?.uid);
        setIsAuthenticated(authed);

        const isFirestoreDocId = tokenId.length <= 32 && !tokenId.includes('.');

        const userUid = String(activeUser?.uid || user?.uid || '').trim();
        setAuthUid(userUid);

        const userEmail = String(activeUser?.email || user?.email || '').toLowerCase().trim();
        const myStaffDoc = storeStaff.find((s: any) =>
          (userUid && (s.authUid === userUid || s.id === userUid)) ||
          (userEmail && s.email && String(s.email).toLowerCase().trim() === userEmail)
        );
        const myStaffId = String(myStaffDoc?.id || '').trim();
        const candidateMentorIds = new Set<string>([userUid, myStaffId].filter(Boolean));

        if (activeUser?.uid) {
          try {
            const navPrefetchedLog = (location.state as any)?.prefetchedLog;
            let logData: WorkplaceLog | null =
              navPrefetchedLog && navPrefetchedLog.id === tokenId
                ? (navPrefetchedLog as WorkplaceLog)
                : null;

            if (!logData) {
              const logSnap = await getDoc(doc(db, 'workplace_logs', tokenId));
              if (logSnap.exists()) {
                logData = { id: logSnap.id, ...logSnap.data() } as WorkplaceLog;
              }
            }

            if (cancelled) return;

            if (logData) {
              const staffRoles = ['admin', 'super_admin', 'superadmin', 'facilitator', 'assistant_facilitator', 'assessor', 'moderator'];
              const activeRole = String(activeUser.role || user?.role || '').toLowerCase();
              const isStaff = staffRoles.includes(activeRole) || (user as any)?.isSuperAdmin === true;

              // 1. Resolve Learner Record (memory first, Firestore fallback)
              let learnerRecord: any = storeLearners.find(
                (l: any) => l.id === logData!.learnerId || l.learnerId === logData!.learnerId || l.idNumber === logData!.learnerId
              );

              // 2. Resolve Placement Record (memory first)
              let placementRecord: any = storePlacements.find(
                (p: any) =>
                  (logData!.placementId && p.id === logData!.placementId) ||
                  (p.learnerId === logData!.learnerId && ['Active Placement', 'Pending Match', 'active'].includes(p.status))
              ) || null;

              const lookupPromises: Promise<void>[] = [];

              if (!learnerRecord && logData.learnerId) {
                lookupPromises.push(
                  (async () => {
                    try {
                      const lSnap = await getDoc(doc(db, 'learners', logData!.learnerId));
                      if (lSnap.exists()) {
                        learnerRecord = { id: lSnap.id, ...lSnap.data() };
                      } else {
                        const qLearner = query(
                          collection(db, 'learners'),
                          where('idNumber', '==', String(logData!.learnerId).trim()),
                          limit(1)
                        );
                        const qSnap = await getDocs(qLearner);
                        if (!qSnap.empty) {
                          learnerRecord = { id: qSnap.docs[0].id, ...qSnap.docs[0].data() };
                        }
                      }
                    } catch { }
                  })()
                );
              }

              if (!placementRecord && logData.placementId) {
                lookupPromises.push(
                  (async () => {
                    try {
                      const placeSnap = await getDoc(doc(db, 'placements', logData!.placementId!));
                      if (placeSnap.exists()) {
                        placementRecord = { id: placeSnap.id, ...placeSnap.data() };
                      }
                    } catch { }
                  })()
                );
              }

              if (lookupPromises.length > 0) {
                await Promise.all(lookupPromises);
              }

              if (cancelled) return;

              // 3. Determine True Primary Assigned Mentor (Log Entry -> Placement -> Learner)
              const trueMentorId = String(
                logData.mentorId || placementRecord?.mentorId || learnerRecord?.mentorId || ''
              ).trim();

              let assignedMentorProfile: any = storeStaff.find(
                (s: any) =>
                  trueMentorId && (s.id === trueMentorId || s.authUid === trueMentorId || s.uid === trueMentorId)
              );

              const resolvedEmployerId =
                placementRecord?.employerId ||
                assignedMentorProfile?.employerId ||
                logData.employerId ||
                learnerRecord?.employerId;

              let hostCompanyName = '';
              if (resolvedEmployerId) {
                const memEmp = storeEmployers.find((e: any) => e.id === resolvedEmployerId);
                if (memEmp) {
                  hostCompanyName = memEmp.name || memEmp.companyName || memEmp.employerName || memEmp.company || '';
                }
              }

              const secondaryLookups: Promise<void>[] = [];

              if (!assignedMentorProfile && trueMentorId) {
                secondaryLookups.push(
                  (async () => {
                    try {
                      const mUserSnap = await getDoc(doc(db, 'users', trueMentorId));
                      if (mUserSnap.exists()) {
                        assignedMentorProfile = { id: mUserSnap.id, ...mUserSnap.data() };
                      } else {
                        const qStaffUser = query(collection(db, 'users'), where('staffId', '==', trueMentorId), limit(1));
                        const qStaffSnap = await getDocs(qStaffUser);
                        if (!qStaffSnap.empty) {
                          assignedMentorProfile = { id: qStaffSnap.docs[0].id, ...qStaffSnap.docs[0].data() };
                        }
                      }
                    } catch { }
                  })()
                );
              }

              if (!hostCompanyName && resolvedEmployerId) {
                secondaryLookups.push(
                  (async () => {
                    try {
                      const empSnap = await getDoc(doc(db, 'employers', resolvedEmployerId));
                      if (empSnap.exists()) {
                        const eData = empSnap.data();
                        hostCompanyName = eData.name || eData.companyName || eData.employerName || eData.company || '';
                      } else {
                        const userEmpSnap = await getDoc(doc(db, 'users', resolvedEmployerId));
                        if (userEmpSnap.exists()) {
                          const uData = userEmpSnap.data();
                          hostCompanyName = uData.companyName || uData.company || uData.fullName || uData.name || '';
                        }
                      }
                    } catch { }
                  })()
                );
              }

              if (secondaryLookups.length > 0) {
                await Promise.all(secondaryLookups);
              }

              if (cancelled) return;

              const trueMentorAuthUid = String(assignedMentorProfile?.authUid || trueMentorId || '').trim();
              const trueMentorStaffId = String(assignedMentorProfile?.id || trueMentorId || '').trim();
              const trueMentorEmail = String(
                assignedMentorProfile?.email || logData.mentorEmail || placementRecord?.mentorEmail || learnerRecord?.mentorEmail || ''
              ).toLowerCase().trim();

              const assignedMentorDisplayName =
                assignedMentorProfile?.fullName ||
                assignedMentorProfile?.name ||
                logData.mentorName ||
                placementRecord?.mentorName ||
                learnerRecord?.mentorName ||
                'Assigned Mentor';

              // 4. Strict Authorization Check: ONLY the primary assigned mentor can sign/approve/reject
              const isExactAssignedMentor = Boolean(
                (trueMentorAuthUid && candidateMentorIds.has(trueMentorAuthUid)) ||
                (trueMentorStaffId && candidateMentorIds.has(trueMentorStaffId)) ||
                (trueMentorEmail && userEmail && trueMentorEmail === userEmail)
              );

              if (isExactAssignedMentor || isStaff) {
                setIsDirectLogMode(true);
                setIsAuthorizedSignatory(isExactAssignedMentor);

                if (!isExactAssignedMentor) {
                  setSignatoryBlockReason(
                    `View-Only Access: This logbook entry is assigned to ${assignedMentorDisplayName}. Only the assigned workplace mentor can approve, reject, or digitally sign this logbook.`
                  );
                }

                if (!hostCompanyName) {
                  hostCompanyName =
                    assignedMentorProfile?.companyName ||
                    assignedMentorProfile?.company ||
                    logData.employerName ||
                    logData.hostCompany ||
                    'Host Company';
                }

                setTokenData({
                  mentorName: assignedMentorDisplayName,
                  mentorEmail: trueMentorEmail,
                  company: hostCompanyName,
                });

                if (isExactAssignedMentor && (user?.signatureUrl || assignedMentorProfile?.signatureUrl)) {
                  setExistingSignatureUrl(user?.signatureUrl || assignedMentorProfile?.signatureUrl);
                } else if (logData.mentorSignatureUrl) {
                  setExistingSignatureUrl(logData.mentorSignatureUrl);
                } else if (assignedMentorProfile?.signatureUrl) {
                  setExistingSignatureUrl(assignedMentorProfile.signatureUrl);
                }

                setLogs([{
                  learnerName: learnerRecord?.fullName || logData.learnerName || 'Learner',
                  totalHours: logData.totalHours || 0,
                  entries: [logData]
                }]);

                const isFinalized = logData.status === 'Approved' || logData.status === 'Rejected';
                if (isExplicitReadOnly || isFinalized || !isExactAssignedMentor) {
                  if (isFinalized) setIsLogFinalized(true);
                  if (logData.status === 'Approved' || logData.status === 'Rejected') {
                    setDecisions({
                      [logData.id]: {
                        status: logData.status === 'Approved' ? 'approved' : 'rejected',
                        reason: logData.supervisorComment || logData.rejectionReason || ''
                      }
                    });
                  } else {
                    setDecisions({});
                  }
                } else {
                  setDecisions({});
                }

                setStatus('valid');
                setLoading(false);
                return;
              } else {
                setStatus('not_found');
                setLoading(false);
                return;
              }
            }
          } catch (directErr) {
            console.warn('Direct Firestore log fetch attempt failed:', directErr);
          }
        }

        if (isFirestoreDocId && !activeUser) {
          navigate(`/login?redirectTo=${encodeURIComponent(window.location.pathname)}`, { replace: true });
          return;
        }

        const fn = getFunctions();
        const rpc = httpsCallable(fn, 'getMentorVerificationDetails');
        const res: any = await rpc({ tokenId });
        const data = res.data;

        if (cancelled) return;

        setStatus(data.status);

        if (data.status === 'valid') {
          const rawToken = data.tokenData || {};
          const tokenMentorEmail = String(rawToken.mentorEmail || '').toLowerCase().trim();
          const tokenMentorId = String(rawToken.mentorId || '').trim();

          let tokenAuthorized = true;
          if (activeUser?.uid) {
            const matchesTokenMentor =
              (tokenMentorId && candidateMentorIds.has(tokenMentorId)) ||
              (tokenMentorEmail && userEmail && tokenMentorEmail === userEmail);

            if (!matchesTokenMentor) {
              tokenAuthorized = false;
              setSignatoryBlockReason(
                'View-Only Access: You are signed in with an account that does not match the assigned mentor for this verification link.'
              );
            }
          }

          setIsAuthorizedSignatory(tokenAuthorized);

          let guestCompanyName = rawToken.company || rawToken.companyName || rawToken.hostCompany || rawToken.employerName || '';

          if (!guestCompanyName && data.logs?.[0]?.entries?.[0]?.employerId) {
            const targetEmpId = data.logs[0].entries[0].employerId;
            const memEmp = storeEmployers.find((e: any) => e.id === targetEmpId);
            if (memEmp) {
              guestCompanyName = memEmp.name || memEmp.companyName || '';
            } else {
              try {
                const empSnap = await getDoc(doc(db, 'employers', targetEmpId));
                if (empSnap.exists()) {
                  const eData = empSnap.data();
                  guestCompanyName = eData.name || eData.companyName || eData.employerName || eData.company || '';
                }
              } catch { }
            }
          }

          if (cancelled) return;

          setTokenData({
            ...rawToken,
            company: guestCompanyName || 'Host Company'
          });
          setLogs(data.logs);

          if (data.existingSignatureUrl) {
            setExistingSignatureUrl(data.existingSignatureUrl);
          }

          if (isExplicitReadOnly) {
            setIsLogFinalized(true);
          }

          setDecisions({});
        }
      } catch (err) {
        console.error('Verification data pipeline error:', err);
        if (!cancelled) setStatus('not_found');
      } finally {
        if (!cancelled) setLoading(false);
      }
    };

    fetchSecureData();

    return () => {
      cancelled = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [tokenId, user?.uid, isExplicitReadOnly]);

  const allEntries = useMemo(() => logs.flatMap(l => l.entries), [logs]);

  // ─── EXACT QCTO BLUEPRINT LOADER ───
  useEffect(() => {
    const hydrateModulesBlueprint = async () => {
      const qctoEntries = allEntries.filter(e => resolveLogFramework(e) === 'qcto');
      if (qctoEntries.length === 0) return;

      const cache: Record<string, any[]> = {};

      for (const entry of qctoEntries) {
        const key = entry.learnerId || entry.cohortId || 'default';
        if (cache[key]) continue;

        let resolvedModulesArray: any[] = [];

        if (entry.learnerId) {
          try {
            let profileDoc = await getDoc(doc(db, 'users', entry.learnerId));
            if (!profileDoc.exists()) {
              const q = query(collection(db, 'users'), where('idNumber', '==', String(entry.learnerId).trim()), limit(1));
              const snap = await getDocs(q);
              if (!snap.empty) profileDoc = snap.docs[0];
            }
            if (profileDoc.exists() && profileDoc.data().workExperienceModules) {
              resolvedModulesArray = profileDoc.data().workExperienceModules;
            }
          } catch (e) { console.warn(e); }
        }

        if ((!resolvedModulesArray || resolvedModulesArray.length === 0) && entry.cohortId) {
          try {
            const cohortDoc = await getDoc(doc(db, 'cohorts', entry.cohortId));
            if (cohortDoc.exists()) {
              const cData = cohortDoc.data();
              const templateId = cData.programmeId || cData.qualificationId;
              if (templateId) {
                const templateDoc = await getDoc(doc(db, 'programmes', templateId));
                if (templateDoc.exists()) {
                  resolvedModulesArray = templateDoc.data().workExperienceModules || [];
                } else {
                  const qualDoc = await getDoc(doc(db, 'qualifications', templateId));
                  if (qualDoc.exists()) {
                    resolvedModulesArray = qualDoc.data().workExperienceModules || [];
                  }
                }
              }
            }
          } catch (err) { console.error(err); }
        }

        cache[key] = resolvedModulesArray;
      }

      setResolvedModulesByLearner(cache);
    };

    hydrateModulesBlueprint();
  }, [allEntries]);

  const getEntryModuleDetails = (entry: WorkplaceLog) => {
    const key = entry.learnerId || entry.cohortId || 'default';
    const modulesList = resolvedModulesByLearner[key] || [];

    const matchingModule = modulesList.find((m: any) =>
      m.code === entry.workActivityCode ||
      m.name === entry.workActivityLabel ||
      m.name === entry.moduleName ||
      m.topics?.some((t: any) =>
        (entry.topicTitle && t.title?.trim().toLowerCase() === entry.topicTitle.trim().toLowerCase()) ||
        t.criteria?.some((c: any) => entry.selectedMilestones?.includes(c.code))
      )
    );

    const moduleCode = matchingModule?.code || entry.workActivityCode || '';
    const moduleTitle = matchingModule?.name || entry.moduleName || entry.workActivityLabel || 'Workplace Module';

    let topicCode = String(entry.topicCode || '').trim();
    let topicTitle = String(entry.topicTitle || '').trim();

    if (matchingModule?.topics?.length) {
      const matchedTopic =
        matchingModule.topics.find((t: any) =>
          (topicCode && t.code === topicCode) ||
          (topicTitle && t.title?.trim().toLowerCase() === topicTitle.toLowerCase())
        ) ||
        matchingModule.topics.find((t: any) =>
          t.criteria?.some((c: any) => entry.selectedMilestones?.includes(c.code))
        );

      if (matchedTopic) {
        if (!topicCode && matchedTopic.code) topicCode = String(matchedTopic.code).trim();
        if (!topicTitle && matchedTopic.title) topicTitle = String(matchedTopic.title).trim();
      }
    }

    if (topicCode && topicTitle && topicTitle.toLowerCase().startsWith(topicCode.toLowerCase())) {
      topicTitle = topicTitle.slice(topicCode.length).replace(/^[\s:\-–—]+/, '').trim();
    }

    return {
      code: moduleCode,
      title: moduleTitle,
      topicCode,
      topicTitle,
      topics: matchingModule?.topics || []
    };
  };

  const milestoneDescriptionsLookup = useMemo(() => {
    const dictionaryMap: Record<string, string> = {};

    Object.values(resolvedModulesByLearner).forEach((modArr: any[]) => {
      (modArr || []).forEach((mod: any) => {
        (mod.topics || []).forEach((topic: any) => {
          (topic.criteria || []).forEach((criterion: any) => {
            if (criterion.code) {
              dictionaryMap[criterion.code] = criterion.description || criterion.label || criterion.title || '';
            }
          });
        });
      });
    });

    logs.forEach((group: GroupedLearner) => {
      group.entries.forEach((entry: WorkplaceLog) => {
        if (entry?.milestoneLabels) {
          Object.entries(entry.milestoneLabels).forEach(([code, label]) => {
            if (label) dictionaryMap[code] = label as string;
          });
        }
        if (entry?.milestoneTranslations) {
          Object.entries(entry.milestoneTranslations).forEach(([code, label]) => {
            if (label) dictionaryMap[code] = label as string;
          });
        }
      });
    });

    return dictionaryMap;
  }, [logs, resolvedModulesByLearner]);

  const isAllSelected = allEntries.length > 0 && selectedIds.size === allEntries.length;

  const totalLogsCount = allEntries.length;
  const approvedCount = Object.values(decisions).filter(d => d.status === 'approved').length;
  const rejectedCount = Object.values(decisions).filter(d => d.status === 'rejected').length;
  const pendingCount = totalLogsCount - (approvedCount + rejectedCount);
  const totalLoggedHours = useMemo(
    () => allEntries.reduce((sum, e) => sum + (Number(e.totalHours) || 0), 0),
    [allEntries]
  );

  const selectedReasonsHtml = useMemo(() => {
    if (selectedIds.size === 0) return '';
    const reasons: string[] = [];
    selectedIds.forEach(id => {
      const r = decisions[id]?.reason;
      if (r) {
        const cleaned = r.replace(/ /g, ' ').trim();
        const plainCheck = cleaned.replace(/(<([^>]+)>)/gi, '').trim();
        if (plainCheck) reasons.push(cleaned);
      }
    });
    return Array.from(new Set(reasons)).join('<hr style="border:0; border-top:1px dashed #cbd5e1; margin:8px 0;" />');
  }, [selectedIds, decisions]);

  const plainTextTotal = useMemo(() => {
    return selectedReasonsHtml.replace(/(<([^>]+)>)/gi, '').trim();
  }, [selectedReasonsHtml]);

  const isReasonLong = plainTextTotal.length > 150;

  const handleDecisionChange = (logId: string, decisionStatus: 'approved' | 'rejected') => {
    if (isReadOnly) return;
    setDecisions(prev => ({
      ...prev,
      [logId]: {
        status: decisionStatus,
        reason: prev[logId]?.reason || ''
      }
    }));
  };

  const handleReasonChange = (logId: string, reason: string) => {
    if (isReadOnly) return;
    setDecisions(prev => ({
      ...prev,
      [logId]: {
        status: prev[logId]?.status,
        reason
      }
    }));
  };

  const toggleHistoryAccordion = (logId: string) => {
    setExpandedHistoryIds(prev => {
      const next = new Set(prev);
      if (next.has(logId)) next.delete(logId); else next.add(logId);
      return next;
    });
  };

  const toggleTasksExpanded = (logId: string) => {
    setExpandedTasksIds(prev => {
      const next = new Set(prev);
      if (next.has(logId)) next.delete(logId); else next.add(logId);
      return next;
    });
  };

  const toggleSelection = (id: string) => {
    if (isReadOnly) return;
    setSelectedIds(prev => {
      const next = new Set(prev);
      if (next.has(id)) {
        next.delete(id);
        setDecisions(dPrev => {
          const dNext = { ...dPrev };
          delete dNext[id];
          return dNext;
        });
      } else {
        next.add(id);
      }
      return next;
    });
  };

  const toggleSelectAll = () => {
    if (isReadOnly) return;
    if (isAllSelected) {
      setSelectedIds(new Set());
      setDecisions({});
    } else {
      setSelectedIds(new Set(allEntries.map(e => e.id)));
    }
  };

  const handleBulkActionConfirm = () => {
    if (isReadOnly) return;
    const plainTextBulk = bulkReason.replace(/(<([^>]+)>)/gi, '').trim();

    if (showBulkModal === 'reject' && !plainTextBulk) {
      alert('Please provide a reason so the learner(s) can fix their submission.');
      return;
    }

    const targetStatus: 'approved' | 'rejected' = showBulkModal === 'approve' ? 'approved' : 'rejected';

    setDecisions(prev => {
      const next = { ...prev };
      selectedIds.forEach(id => {
        next[id] = { status: targetStatus, reason: bulkReason };
      });
      return next;
    });

    setBulkReason('');
    setShowBulkModal(null);
  };

  const handleSubmitReview = async () => {
    if (isReadOnly || !isAuthorizedSignatory) return;
    const rejectedLogs = Object.values(decisions).filter(d => d.status === 'rejected');

    if (rejectedLogs.some(d => (d.reason || '').replace(/(<([^>]+)>)/gi, '').trim().length < 5)) {
      alert('Please provide a short reason for all rejected timesheets so the learner knows what to fix.');
      return;
    }

    if (pendingCount > 0) {
      alert(`You still have ${pendingCount} unreviewed logs. Please approve or reject all logs before submitting.`);
      return;
    }

    if (!pendingSignatureBase64 && !existingSignatureUrl) {
      alert('A digital signature is legally required. Please add your signature in the declaration box on the left before submitting.');
      setShowSignatureModal(true);
      return;
    }

    setIsSaving(true);
    try {
      if (isDirectLogMode && resolvedActiveUid) {
        for (const logId of Object.keys(decisions)) {
          const decision = decisions[logId];
          const logRef = doc(db, 'workplace_logs', logId);
          const logSnap = await getDoc(logRef);

          if (logSnap.exists()) {
            const existingData = logSnap.data();
            const history = existingData.history || [];

            if (existingData.status === 'Rejected' || existingData.status === 'Approved') {
              const alreadyArchived = history.some((h: any) => h.updatedAt === existingData.updatedAt);
              if (!alreadyArchived) {
                history.push({ ...existingData });
              }
            }

            await updateDoc(logRef, {
              status: decision.status === 'approved' ? 'Approved' : 'Rejected',
              rejectionReason: decision.status === 'rejected' ? decision.reason : null,
              supervisorComment: decision.status === 'approved' ? decision.reason : null,
              history: history,
              verifiedBy: resolvedActiveUid,
              verifiedAt: new Date().toISOString(),
              mentorSignatureUrl: pendingSignatureBase64 || existingSignatureUrl || user?.signatureUrl || null,
              updatedAt: new Date().toISOString()
            });
          }
        }

        if (pendingSignatureBase64 && resolvedActiveUid && !user?.signatureUrl) {
          const userRef = doc(db, 'users', resolvedActiveUid);
          await updateDoc(userRef, { signatureUrl: pendingSignatureBase64 });
        }

        setSelectedIds(new Set());
        setIsLogFinalized(true);

        const hasRejections = rejectedCount > 0;
        setRegisteredModal({
          isOpen: true,
          type: hasRejections ? 'warning' : 'success',
          title: hasRejections ? 'Review Submitted with Rejections' : 'Workplace Log Approved',
          message: hasRejections
            ? `Your review has been submitted. ${approvedCount} log(s) approved, and ${rejectedCount} log(s) sent back to the learner for revision.`
            : `All ${approvedCount} workplace log entries have been verified, signed, and saved successfully.`
        });
        return;
      }

      const fn = getFunctions();
      const rpc = httpsCallable(fn, 'submitMentorApproval');

      await rpc({
        tokenId,
        userAgent: navigator.userAgent,
        decisions,
        signatureBase64: pendingSignatureBase64,
        existingSignatureUrl: pendingSignatureBase64 ? null : existingSignatureUrl
      });

      setSelectedIds(new Set());
      setIsLogFinalized(true);

      if (isAuthenticated) {
        const hasRejections = rejectedCount > 0;
        setRegisteredModal({
          isOpen: true,
          type: hasRejections ? 'warning' : 'success',
          title: hasRejections ? 'Review Submitted with Rejections' : 'Timesheets Processed',
          message: hasRejections
            ? `Your review has been recorded. ${approvedCount} timesheet(s) approved and ${rejectedCount} sent back for revision.`
            : `Thank you. All ${approvedCount} timesheet(s) have been verified, signed, and recorded.`
        });
      } else {
        setStatus('already_approved');
      }
    } catch (err) {
      console.error('Submission Error:', err);
      alert('Something went wrong saving the log. Please try again or refresh.');
    } finally {
      setIsSaving(false);
    }
  };

  const initials = (name: string) => name ? name.split(' ').map(n => n[0]).join('').toUpperCase().slice(0, 2) : 'L';

  const quillModules = useMemo(() => {
    if (isReadOnly) return { toolbar: false };
    return {
      toolbar: [
        [{ 'header': [1, 2, 3, false] }],
        ['bold', 'italic', 'underline', 'strike'],
        ['blockquote', 'code-block'],
        [{ 'list': 'ordered' }, { 'list': 'bullet' }],
        ['clean']
      ]
    };
  }, [isReadOnly]);

  if (loading) return (
    <div
      className="do-page"
      style={{
        position: 'absolute',
        inset: 0,
        overflowY: 'auto',
        alignItems: 'center',
        justifyContent: 'center',
        padding: '1.5rem'
      }}
    >
      <div className="do-panel" style={{ maxWidth: 420, width: '100%', borderTop: '3px solid var(--do-ink)' }}>
        <div className="do-panel__body" style={{ display: 'flex', flexDirection: 'column', alignItems: 'center', textAlign: 'center', gap: '0.85rem', padding: '2.25rem 1.5rem' }}>
          <div className="do-card__icon"><Loader2 size={22} className="spin" /></div>
          <h2 style={{ margin: 0, fontFamily: 'var(--font-heading)', fontSize: '1rem', fontWeight: 700, letterSpacing: '0.08em', textTransform: 'uppercase', color: 'var(--do-ink)' }}>
            Establishing Secure Connection
          </h2>
          <p style={{ margin: 0, fontSize: '0.82rem', color: 'var(--do-muted)' }}>
            Loading workplace verification environment…
          </p>
        </div>
      </div>
    </div>
  );

  if (status === 'already_approved') {
    return (
      <FullScreenCard
        tone="do-t-ok"
        icon={<CheckCircle size={28} />}
        title="Timesheets Processed"
        message="Thank you. Your review has been recorded. Approved timesheets have been signed, and rejected ones have been sent back to the learners."
        buttonLabel={isAuthenticated ? 'Done' : 'Return to Login'}
        onButton={() => handleBackNavigation()}
      />
    );
  }

  if (status === 'expired' || status === 'not_found') {
    return (
      <FullScreenCard
        tone="do-t-crit"
        icon={<AlertCircle size={28} />}
        title="Verification Failed"
        message="This secure verification link is no longer active, or has already been used. Please contact mLab administration to request a new link."
        buttonLabel={isAuthenticated ? 'Go Back' : 'Return to Login'}
        onButton={() => handleBackNavigation()}
      />
    );
  }

  return (
    <div
      className="do-page do-reg-page mav-scroll-host"
      style={{
        position: 'absolute',
        top: 0,
        left: 0,
        right: 0,
        bottom: 0,
        width: '100%',
        maxWidth: '100%',
        height: '100vh',
        overflowY: 'auto',
        overflowX: 'hidden',
        boxSizing: 'border-box',
        padding: '1.5rem 2rem 3rem'
      }}
    >

      {registeredModal?.isOpen && createPortal(
        <StatusModal
          type={registeredModal.type}
          title={registeredModal.title}
          message={registeredModal.message}
          confirmText="Done"
          onClose={() => {
            setRegisteredModal(null);
            if (isAuthenticated) {
              handleBackNavigation();
            }
          }}
        />,
        document.body
      )}

      {showSignatureModal && !isReadOnly && (
        <SignatureSetupModal
          userUid={resolvedActiveUid || undefined}
          isGuestMode={!resolvedActiveUid}
          guestName={tokenData?.mentorName || 'Workplace Mentor'}
          guestCompany={tokenData?.company || 'Host Company'}
          existingSignatureUrl={existingSignatureUrl}
          onGuestSave={(base64) => setPendingSignatureBase64(base64)}
          onComplete={async () => {
            setShowSignatureModal(false);
            if (resolvedActiveUid) {
              try {
                const userSnap = await getDoc(doc(db, 'users', resolvedActiveUid));
                if (userSnap.exists() && userSnap.data()?.signatureUrl) {
                  const freshSigUrl = userSnap.data().signatureUrl;
                  setExistingSignatureUrl(freshSigUrl);
                  setPendingSignatureBase64(null);
                  const storeState = useStore.getState() as any;
                  if (storeState.user?.uid === resolvedActiveUid && storeState.setUser) {
                    storeState.setUser({ ...storeState.user, signatureUrl: freshSigUrl });
                  }
                }
              } catch (err) {
                console.warn('Could not refresh saved signature URL:', err);
              }
            }
          }}
        />
      )}

      <style dangerouslySetInnerHTML={{
        __html: `
        .mav-scroll-host {
            overflow-y: auto !important;
            -webkit-overflow-scrolling: touch;
        }
        .quill-content-display {
            width: 100% !important;
            max-width: 100% !important;
            box-sizing: border-box !important;
            overflow-x: hidden !important;
        }
        .quill-content-display *, .quill-content-display p, .quill-content-display span, .quill-content-display li {
            white-space: normal !important;
            word-break: break-word !important;
            line-height: 1.6 !important;
            color: var(--do-ink) !important;
        }
        .quill-content-display ul, .quill-content-display ol { padding-left: 20px !important; margin: 8px 0 !important; }
        .quill-content-display li { margin-bottom: 4px !important; }
        .quill-content-display a { color: #2563eb !important; text-decoration: underline !important; font-weight: 600 !important; }
        .quill-content-display code { background-color: var(--do-canvas) !important; color: var(--do-ink) !important; padding: 3px 6px !important; font-family: monospace !important; font-size: 0.85em !important; }
        .quill-content-display pre, .quill-content-display pre.ql-syntax {
            white-space: pre !important;
            overflow-x: auto !important;
            max-width: 100% !important;
            background-color: var(--do-ink-deep) !important;
            color: #f8fafc !important;
            padding: 12px 16px !important;
            font-family: monospace !important;
            font-size: 0.85rem !important;
            line-height: 1.5 !important;
            margin: 10px 0 !important;
            border: 1px solid #334155 !important;
            display: block !important;
        }
        .quill-content-display blockquote { border-left: 3px solid var(--do-ink) !important; padding-left: 12px !important; margin: 12px 0 !important; color: var(--do-muted) !important; font-style: italic !important; }
        .quill-content-display table { border-collapse: collapse !important; width: 100% !important; margin: 12px 0 !important; font-size: 0.85rem !important; }
        .quill-content-display table th, .quill-content-display table td { border: 1px solid var(--do-line) !important; padding: 8px 12px !important; text-align: left !important; }
        .quill-content-display table th { background-color: var(--do-canvas) !important; font-weight: 700 !important; color: var(--do-ink) !important; }

        .mav-tasks-clamped {
            position: relative;
            max-height: 165px;
            overflow: hidden;
        }
        .mav-tasks-clamped::after {
            content: "";
            position: absolute;
            left: 0;
            right: 0;
            bottom: 0;
            height: 44px;
            background: linear-gradient(to bottom, rgba(244, 247, 248, 0), var(--do-canvas));
            pointer-events: none;
        }

        .ql-container.ql-snow { background-color: #ffffff !important; border-radius: 0 !important; }
        .ql-editor { color: var(--do-ink) !important; background-color: #ffffff !important; font-family: inherit !important; font-size: 0.86rem !important; }
        .ql-toolbar.ql-snow { background-color: var(--do-canvas) !important; border-bottom: 1px solid var(--do-line) !important; border-radius: 0 !important; }

        .mav-workspace {
            display: flex;
            gap: 1.25rem;
            width: 100%;
            align-items: flex-start;
            flex-shrink: 0;
        }
        .mav-workspace__aside {
            width: 340px;
            min-width: 340px;
            flex-shrink: 0;
            position: sticky;
            top: 0;
            display: flex;
            flex-direction: column;
            gap: 1rem;
        }
        .mav-workspace__main {
            flex: 1 1 auto;
            min-width: 0;
            display: flex;
            flex-direction: column;
            gap: 1rem;
        }
        @media (max-width: 980px) {
            .mav-workspace {
                flex-direction: column;
            }
            .mav-workspace__aside {
                width: 100%;
                min-width: 0;
                position: static;
            }
        }
      `}} />

      {/* BULK ACTION MODAL */}
      {showBulkModal && !isReadOnly && createPortal(
        <div className="do-page do-modal-overlay" onClick={() => { setShowBulkModal(null); setBulkReason(''); }}>
          <div className={`do-modal ${showBulkModal === 'reject' ? 'do-t-crit' : 'do-t-ok'}`} onClick={e => e.stopPropagation()} style={{ maxWidth: 680 }}>
            <div className="do-modal__head">
              <div className="do-card__icon">
                {showBulkModal === 'reject' ? <XCircle size={18} /> : <CheckCircle size={18} />}
              </div>
              <div className="do-modal__titles">
                <h2>Bulk {showBulkModal === 'reject' ? 'Reject' : 'Approve'} ({selectedIds.size} Selected)</h2>
                <p>
                  {showBulkModal === 'reject'
                    ? 'Provide structural adjustment remarks. This will apply to all selected logs.'
                    : 'Add optional approval feedback or commendation notes for the learners.'}
                </p>
              </div>
              <button type="button" className="do-modal__close" onClick={() => { setShowBulkModal(null); setBulkReason(''); }}>
                <X size={16} />
              </button>
            </div>

            <div className="do-modal__body">
              <div className="do-modal__field">
                <label>
                  {showBulkModal === 'reject' ? <>Required Reason for Rejection <em>*</em></> : 'Optional Supervisor Comments'}
                </label>
                <div style={{ background: 'var(--do-surface)', border: `1px solid ${showBulkModal === 'reject' ? '#fca5a5' : 'var(--do-line)'}`, overflow: 'hidden' }}>
                  <ReactQuill
                    theme="snow"
                    value={bulkReason}
                    onChange={setBulkReason}
                    modules={quillModules}
                    placeholder={showBulkModal === 'reject' ? "Describe what modification benchmarks the learners must reach…" : "Great job applying risk assessment criteria today…"}
                    style={{ height: '200px', marginBottom: '42px' }}
                  />
                </div>
              </div>
            </div>

            <div className="do-modal__foot">
              <button
                type="button"
                className="do-btn do-btn--outline"
                onClick={() => { setShowBulkModal(null); setBulkReason(''); }}
              >
                Cancel
              </button>
              <button
                type="button"
                className={`do-btn ${showBulkModal === 'reject' ? 'do-btn--crit' : 'do-btn--accent'}`}
                onClick={handleBulkActionConfirm}
              >
                {showBulkModal === 'reject' ? <XCircle size={14} /> : <CheckCircle size={14} />}
                Confirm {showBulkModal === 'reject' ? 'Rejection' : 'Approval'}
              </button>
            </div>
          </div>
        </div>,
        document.body
      )}

      {/* ── LAYER 1 · HERO ── */}
      <header className="do-hero" style={{ paddingBottom: '1.75rem', marginBottom: '1.25rem', flexShrink: 0 }}>
        <div className="do-hero__left">
          <div className="do-hero__icon" style={{ width: 'auto', padding: '0 12px' }}>
            <img src={mLabLogo} alt="mLab Logo" style={{ width: 64, height: 'auto' }} />
          </div>
          <div>
            <div style={{ display: 'flex', alignItems: 'center', gap: 10, marginBottom: 4 }}>
              {isAuthenticated && (
                <button type="button" onClick={handleBackNavigation} className="do-hero__back">
                  <ArrowLeft size={13} /> Back
                </button>
              )}
              <span className="do-hero__eyebrow" style={{ margin: 0 }}>Workplace Verification Portal</span>
            </div>
            <h1 className="do-hero__title">Logbook Sign-Off & Audit</h1>
            <p className="do-hero__sub">
              {tokenData?.mentorName || 'Workplace Supervisor'} · {tokenData?.company || 'Host Company'}
            </p>
          </div>
        </div>

        <div className="do-hero__right">
          <span className={`do-pill ${isReadOnly ? 'is-warn' : 'is-ok'}`}>
            <span className="do-dot" style={{ background: isReadOnly ? '#f59e0b' : '#94c73d' }} />
            {!isAuthorizedSignatory
              ? 'Read-Only (Not Assigned Mentor)'
              : isReadOnly
                ? 'Read-Only Mode'
                : isDirectLogMode
                  ? 'Assigned Mentor Verification'
                  : 'Secure Verification Link'}
          </span>
          <span className="do-pill">
            {totalLogsCount} Entr{totalLogsCount !== 1 ? 'ies' : 'y'} · {totalLoggedHours.toFixed(1)} Total Hours
          </span>
        </div>
      </header>

      {/* READ-ONLY SIGNATORY NOTICE BANNER */}
      {signatoryBlockReason && (
        <div
          className="do-panel do-t-warn"
          style={{ borderTop: 'none', borderLeft: '4px solid #f59e0b', marginBottom: '1.25rem', flexShrink: 0 }}
        >
          <div className="do-panel__body" style={{ display: 'flex', alignItems: 'center', gap: 12, padding: '0.85rem 1.15rem' }}>
            <Lock size={18} color="#d97706" style={{ flexShrink: 0 }} />
            <div style={{ fontSize: '0.82rem', color: 'var(--do-ink)', fontWeight: 600 }}>
              {signatoryBlockReason}
            </div>
          </div>
        </div>
      )}

      {/* ── LAYER 2 · TWO-COLUMN WORKSPACE (Signatory Sidebar + Entries Feed) ── */}
      <div className="mav-workspace">

        {/* LEFT COLUMN: SIGNATORY & DECLARATION */}
        <aside className="mav-workspace__aside">
          <div className="do-panel">
            <div className="do-panel__head">
              <h3><UserCheck size={15} /> Signatory Profile</h3>
              <span className={`do-status ${isAuthorizedSignatory ? 'do-t-ok' : 'do-t-crit'}`}>
                {isAuthorizedSignatory ? 'Assigned Mentor' : 'View-Only'}
              </span>
            </div>
            <div className="do-panel__body" style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
              <div className="do-reg-learner">
                <span className="do-reg-avatar">{initials(tokenData?.mentorName || 'M')}</span>
                <div className="do-reg-learner__meta">
                  <strong>{tokenData?.mentorName}</strong>
                  <span>{tokenData?.company || 'Host Company'}</span>
                </div>
              </div>

              {tokenData?.mentorEmail && (
                <div className="do-modal__subject">
                  <span>Assigned Mentor Email</span>
                  <strong style={{ fontSize: '0.8rem', wordBreak: 'break-all' }}>{tokenData.mentorEmail}</strong>
                </div>
              )}

              <div style={{ display: 'grid', gridTemplateColumns: 'repeat(3, 1fr)', gap: 6 }}>
                <div className="do-modal__subject" style={{ padding: '0.45rem 0.6rem', borderLeftColor: 'var(--do-ink)' }}>
                  <span>Total</span>
                  <strong>{totalLogsCount}</strong>
                </div>
                <div className="do-modal__subject" style={{ padding: '0.45rem 0.6rem', borderLeftColor: 'var(--do-accent-deep)' }}>
                  <span>Approved</span>
                  <strong style={{ color: 'var(--do-accent-deep)' }}>{approvedCount}</strong>
                </div>
                <div className="do-modal__subject" style={{ padding: '0.45rem 0.6rem', borderLeftColor: '#dc2626' }}>
                  <span>Rejected</span>
                  <strong style={{ color: '#dc2626' }}>{rejectedCount}</strong>
                </div>
              </div>
            </div>
          </div>

          <div className="do-panel" style={{ borderTopColor: 'var(--do-accent-deep)' }}>
            <div className="do-panel__head">
              <h3><ShieldCheck size={15} /> Declaration of Authenticity</h3>
            </div>
            <div className="do-panel__body" style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
              <p style={{ margin: 0, fontSize: '0.76rem', color: 'var(--do-muted)', lineHeight: 1.5 }}>
                By signing below, the assigned workplace mentor digitally declares that the approved work activities in the logbook are a true reflection of the learner's practical exposure.
              </p>

              <div style={{ background: 'var(--do-canvas)', border: '1px solid var(--do-line)', padding: 12, display: 'flex', flexDirection: 'column', alignItems: 'center', gap: 10 }}>
                {pendingSignatureBase64 || existingSignatureUrl ? (
                  <>
                    <div style={{ background: 'var(--do-surface)', width: '100%', border: '1px dashed var(--do-line)', padding: 10, display: 'flex', justifyContent: 'center', alignItems: 'center', minHeight: 76 }}>
                      <img src={`${pendingSignatureBase64 || existingSignatureUrl}`} alt="Signature Preview" crossOrigin="anonymous" style={{ maxHeight: 68, maxWidth: '100%', objectFit: 'contain' }} />
                    </div>
                    {!isReadOnly && (
                      <button
                        type="button"
                        className="do-btn do-btn--outline do-btn--xs"
                        style={{ width: '100%', justifyContent: 'center' }}
                        onClick={() => setShowSignatureModal(true)}
                      >
                        <Edit2 size={12} /> Edit Signature
                      </button>
                    )}
                  </>
                ) : (
                  <>
                    <div style={{ height: 76, width: '100%', background: 'var(--do-surface)', border: '1px dashed var(--do-line)', display: 'flex', alignItems: 'center', justifyContent: 'center', color: 'var(--do-muted)', fontSize: '0.76rem', fontStyle: 'italic', textAlign: 'center', padding: '0 10px' }}>
                      {isReadOnly ? 'No signature on file yet.' : 'No signature attached. Required for submission.'}
                    </div>
                    {!isReadOnly && (
                      <button
                        type="button"
                        className="do-btn do-btn--ink"
                        style={{ width: '100%', justifyContent: 'center' }}
                        onClick={() => setShowSignatureModal(true)}
                      >
                        <PenTool size={13} /> Add Digital Signature
                      </button>
                    )}
                  </>
                )}
              </div>

              {selectedIds.size > 0 && selectedReasonsHtml && (
                <div className="do-modal__subject" style={{ borderLeftColor: 'var(--do-ink)' }}>
                  <span>Applied Supervisor Note ({selectedIds.size} Selected)</span>
                  <div
                    className="quill-content-display"
                    dangerouslySetInnerHTML={{ __html: selectedReasonsHtml }}
                    style={{ maxHeight: showFullReason ? 'none' : 84, overflow: 'hidden', fontSize: '0.76rem' }}
                  />
                  {isReasonLong && (
                    <button
                      type="button"
                      onClick={() => setShowFullReason(!showFullReason)}
                      style={{ background: 'none', border: 'none', color: 'var(--do-ink)', fontWeight: 700, fontSize: '0.7rem', cursor: 'pointer', padding: 0, textAlign: 'left', textDecoration: 'underline' }}
                    >
                      {showFullReason ? 'See Less' : 'See More'}
                    </button>
                  )}
                </div>
              )}

              <div style={{ paddingTop: 6, borderTop: '1px solid var(--do-line)' }}>
                {isReadOnly ? (
                  <button type="button" className="do-btn do-btn--outline" disabled style={{ width: '100%', justifyContent: 'center', opacity: 0.75, cursor: 'not-allowed' }}>
                    <Lock size={14} /> {!isAuthorizedSignatory ? 'View-Only (Assigned Mentor Only)' : 'Finalized Record (Read-Only)'}
                  </button>
                ) : (
                  <button
                    type="button"
                    className="do-btn do-btn--accent"
                    style={{ width: '100%', justifyContent: 'center', height: 40 }}
                    onClick={handleSubmitReview}
                    disabled={isSaving || pendingCount > 0}
                  >
                    {isSaving ? <><Loader2 size={15} className="spin" /> Securing Signatures…</> : <><Check size={15} /> Submit Final Review</>}
                  </button>
                )}

                {!isReadOnly && (approvedCount > 0 || rejectedCount > 0) && (
                  <div style={{ fontSize: '0.73rem', textAlign: 'center', color: pendingCount > 0 ? '#b45309' : rejectedCount > 0 ? '#b91c1c' : 'var(--do-accent-deep)', fontWeight: 700, marginTop: 8 }}>
                    {pendingCount > 0
                      ? `${pendingCount} remaining log${pendingCount > 1 ? 's' : ''} awaiting decision.`
                      : rejectedCount === 0
                        ? `All ${approvedCount} log${approvedCount > 1 ? 's' : ''} marked for Approval`
                        : approvedCount === 0
                          ? `All ${rejectedCount} log${rejectedCount > 1 ? 's' : ''} marked for Rejection`
                          : `Review complete: ${approvedCount} Approved, ${rejectedCount} Rejected`}
                  </div>
                )}
              </div>
            </div>
          </div>
        </aside>

        {/* RIGHT COLUMN: LOGBOOK ENTRIES FEED */}
        <section className="mav-workspace__main">
          <div className="do-panel">
            <div className="do-panel__head">
              <h3><CalendarRange size={16} /> {isReadOnly ? 'Verification Record Detail' : 'Pending Logbook Entries'}</h3>
              <span className="do-chip">{allEntries.length} Submission{allEntries.length !== 1 ? 's' : ''}</span>
            </div>

            {!isReadOnly && (
              <div className="do-toolbar" style={{ borderTop: 'none' }}>
                <div
                  className="do-toolbar__left"
                  onClick={toggleSelectAll}
                  style={{ cursor: 'pointer', userSelect: 'none', fontWeight: 700, fontSize: '0.78rem', color: 'var(--do-ink)' }}
                >
                  {isAllSelected ? <CheckSquare size={16} color="var(--do-ink)" /> : <Square size={16} color="var(--do-muted)" />}
                  <span>Select All ({allEntries.length})</span>
                </div>

                {selectedIds.size > 0 && (
                  <div className="do-toolbar__right">
                    <span className="do-chip">{selectedIds.size} Selected</span>
                    <button
                      type="button"
                      className="do-btn do-btn--crit do-btn--xs"
                      onClick={() => setShowBulkModal('reject')}
                    >
                      <XCircle size={12} /> Reject Selected
                    </button>
                    <button
                      type="button"
                      className="do-btn do-btn--xs"
                      onClick={() => setShowBulkModal('approve')}
                      style={{
                        background: '#f1f8e3',
                        borderColor: 'rgba(148, 199, 61, 0.55)',
                        color: 'var(--do-accent-deep)'
                      }}
                    >
                      <CheckCircle size={12} /> Approve Selected
                    </button>
                  </div>
                )}
              </div>
            )}

            <div className="do-panel__body" style={{ display: 'flex', flexDirection: 'column', gap: '1.25rem' }}>
              {logs.map((learner, li) => (
                <div key={li} className="do-panel" style={{ borderTop: '3px solid var(--do-ink)' }}>
                  <div className="do-panel__head" style={{ background: 'var(--do-canvas)' }}>
                    <div className="do-reg-learner">
                      <span className="do-reg-avatar">{initials(learner.learnerName)}</span>
                      <div className="do-reg-learner__meta">
                        <strong>{learner.learnerName}</strong>
                        <span>{learner.entries.length} Logbook Entr{learner.entries.length !== 1 ? 'ies' : 'y'}</span>
                      </div>
                    </div>
                    <span className="do-chip">{learner.totalHours} hrs logged</span>
                  </div>

                  <div className="do-panel__body" style={{ display: 'flex', flexDirection: 'column', gap: '1rem' }}>
                    {learner.entries.map((entry) => {
                      const entryFramework = resolveLogFramework(entry);
                      const waCodes = entry.selectedMilestones?.filter((m: string) => m.startsWith('WA')) || [];
                      const cwkCodes = entry.selectedMilestones?.filter((m: string) => m.startsWith('CWK')) || [];
                      const currentDecision = decisions[entry.id]?.status;
                      const resolvedModule = getEntryModuleDetails(entry);

                      const plainTasksText = (entry.tasksPerformed || '').replace(/(<([^>]+)>)/gi, '').trim();
                      const isTasksLong = plainTasksText.length > 320;
                      const isTasksExpanded = expandedTasksIds.has(entry.id);

                      const entryBorderColor = currentDecision === 'approved'
                        ? 'var(--do-accent-deep)'
                        : currentDecision === 'rejected'
                          ? '#dc2626'
                          : 'var(--do-ink)';

                      return (
                        <div
                          key={entry.id}
                          style={{
                            border: '1px solid var(--do-line)',
                            borderLeft: `4px solid ${entryBorderColor}`,
                            background: currentDecision === 'rejected' ? '#fef2f2' : 'var(--do-surface)',
                            padding: '1rem 1.15rem',
                            display: 'flex',
                            gap: 12
                          }}
                        >
                          {!isReadOnly && (
                            <div
                              onClick={() => toggleSelection(entry.id)}
                              style={{ cursor: 'pointer', paddingTop: 2, color: selectedIds.has(entry.id) ? 'var(--do-ink)' : 'var(--do-muted)' }}
                            >
                              {selectedIds.has(entry.id) ? <CheckSquare size={18} /> : <Square size={18} />}
                            </div>
                          )}

                          <div style={{ flex: 1, minWidth: 0, display: 'flex', flexDirection: 'column', gap: 10 }}>
                            {/* Entry Top Metadata */}
                            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: 8 }}>
                              <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
                                <strong style={{ fontFamily: 'var(--font-heading)', fontSize: '0.88rem', color: 'var(--do-ink)', textTransform: 'uppercase', letterSpacing: '0.04em' }}>
                                  {moment(entry.dateString).format('dddd, DD MMMM YYYY')}
                                </strong>

                                {(entry.evidenceUrl || (entry.customEvidenceTracking && entry.customEvidenceTracking.length > 0)) && (
                                  <span className="do-chip" title="Supporting evidence attached">
                                    <Paperclip size={11} style={{ marginRight: 3 }} /> Evidence
                                  </span>
                                )}

                                {entry.rejectionReason && !decisions[entry.id]?.status && (
                                  <span className="do-status do-t-info">Resubmitted (v2)</span>
                                )}

                                {currentDecision === 'approved' && (
                                  <span className="do-status do-t-ok">✓ Approved</span>
                                )}
                                {currentDecision === 'rejected' && (
                                  <span className="do-status do-t-crit">✕ Rejected</span>
                                )}
                              </div>

                              <span className="do-chip">
                                <Clock size={11} style={{ marginRight: 4 }} /> {entry.startTime} – {entry.endTime} ({entry.totalHours}h)
                              </span>
                            </div>

                            {/* SFIA 9 Alignment Summary */}
                            {entryFramework === 'sfia' && entry.sfiaAlignment && (
                              <div className="do-modal__subject" style={{ borderLeftColor: 'var(--do-accent-deep)', background: 'var(--do-accent-bg)' }}>
                                <span style={{ color: 'var(--do-accent-deep)', display: 'flex', alignItems: 'center', gap: 5 }}>
                                  <Award size={12} /> {entry.sfiaAlignment.frameworkVersion || 'SFIA 9'} Skills & WIL Record
                                </span>
                                <div style={{ display: 'flex', flexDirection: 'column', gap: 6, marginTop: 4 }}>
                                  {(entry.sfiaAlignment.skills || []).map((sk: SfiaSkillSelection) => {
                                    const lvl = (Number(sk.level) || 1) as SfiaLevel;
                                    const def = getSfiaSkillByCode(sk.code);
                                    return (
                                      <div key={sk.code} style={{ background: 'var(--do-surface)', border: '1px solid var(--do-line)', padding: '6px 8px' }}>
                                        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: 6 }}>
                                          <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                                            <span className="do-status do-t-info" style={{ fontFamily: 'monospace' }}>{sk.code}</span>
                                            <strong style={{ fontSize: '0.8rem' }}>{sk.name}</strong>
                                          </div>
                                          <span className="do-status do-t-ok">Level {lvl}: {SFIA_LEVEL_META[lvl]?.label}</span>
                                        </div>
                                        {def?.levelDescriptors?.[lvl] && (
                                          <div style={{ fontSize: '0.74rem', color: 'var(--do-muted)', marginTop: 3 }}>
                                            {def.levelDescriptors[lvl]}
                                          </div>
                                        )}
                                      </div>
                                    );
                                  })}
                                </div>
                                {(entry.sfiaAlignment.deliverableProduced || entry.sfiaAlignment.toolsUsed) && (
                                  <div style={{ display: 'flex', gap: 12, flexWrap: 'wrap', marginTop: 6, fontSize: '0.76rem', color: 'var(--do-ink)' }}>
                                    {entry.sfiaAlignment.deliverableProduced && (
                                      <span><PackageCheck size={11} style={{ display: 'inline', marginRight: 4 }} /><strong>Deliverable:</strong> {entry.sfiaAlignment.deliverableProduced}</span>
                                    )}
                                    {entry.sfiaAlignment.toolsUsed && (
                                      <span><Wrench size={11} style={{ display: 'inline', marginRight: 4 }} /><strong>Tools:</strong> {entry.sfiaAlignment.toolsUsed}</span>
                                    )}
                                  </div>
                                )}
                              </div>
                            )}

                            {/* QCTO Alignment Banner */}
                            {entryFramework === 'qcto' && (
                              <div className="do-modal__subject" style={{ borderLeftColor: '#f59e0b', background: '#fffbeb' }}>
                                <span style={{ color: '#b45309' }}>Official QCTO / SETA Alignment</span>
                                <div style={{ fontSize: '0.82rem', color: 'var(--do-ink)', marginTop: 3 }}>
                                  <strong>Module:</strong>{' '}
                                  {resolvedModule.code ? (
                                    <>
                                      <span style={{ fontFamily: 'monospace', fontWeight: 800 }}>{resolvedModule.code}</span>
                                      {' — '}
                                      <span style={{ fontWeight: 700 }}>{resolvedModule.title}</span>
                                    </>
                                  ) : (
                                    <span style={{ fontWeight: 700 }}>{resolvedModule.title}</span>
                                  )}
                                </div>
                                {(resolvedModule.topicCode || resolvedModule.topicTitle) && (
                                  <div style={{ fontSize: '0.78rem', color: 'var(--do-ink)', marginTop: 2 }}>
                                    <strong>Topic:</strong>{' '}
                                    {resolvedModule.topicCode ? (
                                      <>
                                        <span style={{ fontFamily: 'monospace', fontWeight: 800 }}>{resolvedModule.topicCode}</span>
                                        {resolvedModule.topicTitle ? ` — ${resolvedModule.topicTitle}` : ''}
                                      </>
                                    ) : (
                                      resolvedModule.topicTitle
                                    )}
                                  </div>
                                )}
                                {entry.workActivityCode && entry.workActivityCode !== resolvedModule.code && (
                                  <div style={{ fontSize: '0.76rem', color: 'var(--do-muted)', marginTop: 2 }}>
                                    <strong>Unit Standard / Activity:</strong> {entry.workActivityCode}{entry.workActivityLabel ? ` — ${entry.workActivityLabel}` : ''}
                                  </div>
                                )}
                              </div>
                            )}

                            {/* Work Activities (WA) */}
                            {entryFramework === 'qcto' && waCodes.length > 0 && (
                              <div className="do-modal__subject" style={{ borderLeftColor: 'var(--do-accent-deep)', background: 'var(--do-accent-bg)' }}>
                                <span style={{ color: 'var(--do-accent-deep)', display: 'flex', alignItems: 'center', gap: 5 }}>
                                  <ListChecks size={12} /> Targeted Milestones Up For Sign-Off
                                </span>
                                <div style={{ display: 'flex', flexDirection: 'column', gap: 5, marginTop: 4 }}>
                                  {waCodes.map((milestoneId: string) => (
                                    <div key={milestoneId} style={{ display: 'flex', alignItems: 'flex-start', gap: 8, fontSize: '0.78rem', color: 'var(--do-ink)' }}>
                                      <span className="do-status do-t-ok" style={{ fontFamily: 'monospace' }}>{milestoneId}</span>
                                      <span>{milestoneDescriptionsLookup[milestoneId] || entry.workActivityLabel || 'Curriculum Specification Metric Framework Requirement'}</span>
                                    </div>
                                  ))}
                                </div>
                              </div>
                            )}

                            {/* Contextualized Workplace Knowledge (CWK) */}
                            {entryFramework === 'qcto' && cwkCodes.length > 0 && (
                              <div className="do-modal__subject" style={{ borderLeftColor: 'var(--do-ink)', background: 'var(--do-tint)' }}>
                                <span style={{ color: 'var(--do-ink)', display: 'flex', alignItems: 'center', gap: 5 }}>
                                  <Info size={12} /> Contextual Knowledge Validations
                                </span>
                                <div style={{ display: 'flex', flexDirection: 'column', gap: 8, marginTop: 4 }}>
                                  {cwkCodes.map((milestoneId: string) => {
                                    const cwkFileUrl = entry.cwkEvidence?.[milestoneId];
                                    const isPreviewOpen = previewCwkId === `${entry.id}_${milestoneId}`;

                                    return (
                                      <div key={milestoneId} style={{ background: 'var(--do-surface)', border: '1px solid var(--do-line)', padding: 8, display: 'flex', flexDirection: 'column', gap: 6 }}>
                                        <div style={{ display: 'flex', alignItems: 'flex-start', gap: 8, fontSize: '0.78rem', color: 'var(--do-ink)' }}>
                                          <span className="do-status do-t-info" style={{ fontFamily: 'monospace' }}>{milestoneId}</span>
                                          <span>{milestoneDescriptionsLookup[milestoneId] || 'Contextual Framework Concept'}</span>
                                        </div>

                                        {cwkFileUrl ? (
                                          <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
                                            <button
                                              type="button"
                                              className="do-btn do-btn--outline do-btn--xs"
                                              onClick={() => setPreviewCwkId(isPreviewOpen ? null : `${entry.id}_${milestoneId}`)}
                                            >
                                              {isPreviewOpen ? <EyeOff size={11} /> : <Eye size={11} />}
                                              Preview Proof
                                            </button>
                                            <a href={cwkFileUrl} target="_blank" rel="noopener noreferrer" className="do-reg-proof">
                                              <ExternalLink size={11} /> Open File
                                            </a>
                                          </div>
                                        ) : (
                                          <span className="do-status do-t-crit" style={{ alignSelf: 'flex-start' }}>
                                            Missing Expected Knowledge Proof Documentation
                                          </span>
                                        )}

                                        {isPreviewOpen && cwkFileUrl && (
                                          <div style={{ padding: 6, border: '1px solid var(--do-line)', background: 'var(--do-canvas)', display: 'flex', justifyContent: 'center' }}>
                                            {isImageFile(cwkFileUrl) ? (
                                              <img src={cwkFileUrl} alt="CWK Artifact inline" crossOrigin="anonymous" style={{ maxWidth: '100%', maxHeight: 200, objectFit: 'contain' }} />
                                            ) : (
                                              <iframe src={cwkFileUrl} title="CWK Preview Frame" style={{ width: '100%', height: 200, border: 'none', background: 'white' }} />
                                            )}
                                          </div>
                                        )}
                                      </div>
                                    );
                                  })}
                                </div>
                              </div>
                            )}

                            {/* Supporting Evidence Portfolio Artifacts */}
                            {entry.customEvidenceTracking && entry.customEvidenceTracking.length > 0 && (
                              <div className="do-modal__subject" style={{ borderLeftColor: '#6d28d9' }}>
                                <span style={{ color: '#6d28d9', display: 'flex', alignItems: 'center', gap: 5 }}>
                                  <FileCode size={12} /> Bound Supporting Evidence Portfolio Artifacts ({entry.customEvidenceTracking.length})
                                </span>
                                <div style={{ display: 'flex', flexDirection: 'column', gap: 8, marginTop: 4 }}>
                                  {entry.customEvidenceTracking.map((seItem: any, sIdx: number) => {
                                    const customSeUniqueKey = `${entry.id}_${seItem.code}`;
                                    const isCustomPreviewOpen = previewCustomSeId === customSeUniqueKey;

                                    return (
                                      <div key={sIdx} style={{ background: 'var(--do-surface)', border: '1px solid var(--do-line)', padding: 10, display: 'flex', flexDirection: 'column', gap: 6 }}>
                                        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: 8 }}>
                                          <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
                                            <span className="do-status do-t-violet" style={{ fontFamily: 'monospace' }}>{seItem.code}</span>
                                            <strong style={{ fontSize: '0.8rem', color: 'var(--do-ink)' }}>{seItem.description}</strong>
                                            <span className="do-chip">
                                              {seItem.type === 'link' ? <Link2 size={10} style={{ marginRight: 3 }} /> : <FileText size={10} style={{ marginRight: 3 }} />}
                                              {seItem.type || 'file'}
                                            </span>
                                          </div>

                                          <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                                            {seItem.type !== 'link' && seItem.fileUrl && (
                                              <button
                                                type="button"
                                                className="do-btn do-btn--outline do-btn--xs"
                                                onClick={() => setPreviewCustomSeId(isCustomPreviewOpen ? null : customSeUniqueKey)}
                                              >
                                                {isCustomPreviewOpen ? <EyeOff size={11} /> : <Eye size={11} />}
                                                Preview
                                              </button>
                                            )}
                                            {seItem.fileUrl && (
                                              <a href={seItem.fileUrl} target="_blank" rel="noopener noreferrer" className="do-reg-proof">
                                                <ExternalLink size={11} /> {seItem.type === 'link' ? 'Open URL Link' : 'Open Document'}
                                              </a>
                                            )}
                                          </div>
                                        </div>

                                        {seItem.linkedWorkActivities && seItem.linkedWorkActivities.length > 0 && (
                                          <div style={{ display: 'flex', alignItems: 'center', gap: 4, flexWrap: 'wrap' }}>
                                            <span style={{ fontSize: '0.68rem', color: 'var(--do-muted)', fontWeight: 600 }}>Validates Objectives:</span>
                                            {seItem.linkedWorkActivities.map((waCode: string) => {
                                              const sfiaDef = getSfiaSkillByCode(waCode);
                                              const boundWaDescriptionText = sfiaDef
                                                ? `${sfiaDef.code}: ${sfiaDef.name}`
                                                : (entry.milestoneLabels?.[waCode] || milestoneDescriptionsLookup[waCode] || 'Work Activity Objective');
                                              return (
                                                <span key={waCode} title={boundWaDescriptionText} className="do-status do-t-info" style={{ padding: '1px 5px', fontSize: '0.6rem' }}>
                                                  {waCode}
                                                </span>
                                              );
                                            })}
                                          </div>
                                        )}

                                        {isCustomPreviewOpen && seItem.type !== 'link' && seItem.fileUrl && (
                                          <div style={{ padding: 6, border: '1px solid var(--do-line)', background: 'var(--do-canvas)', display: 'flex', justifyContent: 'center' }}>
                                            {isImageFile(seItem.fileUrl) ? (
                                              <img src={seItem.fileUrl} alt="Artifact Frame inline" crossOrigin="anonymous" style={{ maxWidth: '100%', maxHeight: 240, objectFit: 'contain' }} />
                                            ) : (
                                              <iframe src={seItem.fileUrl} title="Artifact Preview Frame" style={{ width: '100%', height: 240, border: 'none', background: 'white' }} />
                                            )}
                                          </div>
                                        )}
                                      </div>
                                    );
                                  })}
                                </div>
                              </div>
                            )}

                            {/* Version History */}
                            {entry.history && entry.history.length > 0 && (
                              <div>
                                <button
                                  type="button"
                                  className="do-btn do-btn--outline do-btn--xs"
                                  onClick={() => toggleHistoryAccordion(entry.id)}
                                >
                                  <History size={12} />
                                  {expandedHistoryIds.has(entry.id) ? 'Hide Past Versions' : `View Full Audit History Trail (${entry.history.length})`}
                                </button>

                                {expandedHistoryIds.has(entry.id) && (
                                  <div style={{ padding: 12, borderLeft: '2px dashed var(--do-line)', background: 'var(--do-canvas)', marginTop: 8, display: 'flex', flexDirection: 'column', gap: 12 }}>
                                    {entry.history.map((hist: any, hIdx: number) => (
                                      <div key={hIdx} style={{ fontSize: '0.82rem' }}>
                                        <div style={{ fontWeight: 700, color: 'var(--do-ink)', marginBottom: 4 }}>
                                          Revision stage v{hIdx + 1} ({moment(hist.updatedAt).format('DD MMM YYYY')})
                                        </div>
                                        <div className="quill-content-display" dangerouslySetInnerHTML={{ __html: hist.tasksPerformed }} style={{ background: 'var(--do-surface)', padding: 8, border: '1px solid var(--do-line)' }} />

                                        {hist.rejectionReason && (
                                          <div style={{ color: '#991b1b', marginTop: 6 }}>
                                            <strong>Supervisor Note:</strong>
                                            <div className="quill-content-display" style={{ background: '#fff1f2', border: '1px solid #fecaca', padding: 8, marginTop: 4 }} dangerouslySetInnerHTML={{ __html: hist.rejectionReason }} />
                                          </div>
                                        )}
                                      </div>
                                    ))}
                                  </div>
                                )}
                              </div>
                            )}

                            {entry.rejectionReason && !expandedHistoryIds.has(entry.id) && (
                              <div className="do-modal__subject" style={{ borderLeftColor: 'var(--do-muted)' }}>
                                <span>Previous Modification Target Note</span>
                                <div className="quill-content-display" style={{ fontSize: '0.82rem' }} dangerouslySetInnerHTML={{ __html: entry.rejectionReason }} />
                              </div>
                            )}

                            {/* Tasks Performed with Read More / Read Less */}
                            <div style={{ background: 'var(--do-canvas)', border: '1px solid var(--do-line)', padding: '0.85rem 1rem' }}>
                              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 6 }}>
                                <span style={{ fontFamily: 'var(--font-heading)', fontSize: '0.64rem', fontWeight: 700, letterSpacing: '0.1em', textTransform: 'uppercase', color: 'var(--do-muted)' }}>
                                  Tasks Performed
                                </span>
                                {isTasksLong && (
                                  <button
                                    type="button"
                                    className="do-btn do-btn--outline do-btn--xs"
                                    style={{ height: 22, padding: '0 7px', fontSize: '0.6rem' }}
                                    onClick={() => toggleTasksExpanded(entry.id)}
                                  >
                                    {isTasksExpanded ? <><ChevronUp size={11} /> Read Less</> : <><ChevronDown size={11} /> Read More</>}
                                  </button>
                                )}
                              </div>

                              <div
                                className={`quill-content-display ${isTasksLong && !isTasksExpanded ? 'mav-tasks-clamped' : ''}`}
                                style={{ fontSize: '0.84rem' }}
                                dangerouslySetInnerHTML={{ __html: entry.tasksPerformed || '<span style="font-style:italic; color:#94a3b8">No description text provided…</span>' }}
                              />

                              {isTasksLong && (
                                <button
                                  type="button"
                                  onClick={() => toggleTasksExpanded(entry.id)}
                                  style={{
                                    marginTop: 8,
                                    background: 'none',
                                    border: 'none',
                                    padding: 0,
                                    display: 'inline-flex',
                                    alignItems: 'center',
                                    gap: 4,
                                    fontFamily: 'var(--font-heading)',
                                    fontSize: '0.68rem',
                                    fontWeight: 700,
                                    letterSpacing: '0.08em',
                                    textTransform: 'uppercase',
                                    color: 'var(--do-ink)',
                                    textDecoration: 'underline',
                                    cursor: 'pointer'
                                  }}
                                >
                                  {isTasksExpanded ? <><ChevronUp size={12} /> Show Less</> : <><ChevronDown size={12} /> Read More</>}
                                </button>
                              )}
                            </div>

                            {/* Global Evidence Attachment */}
                            {entry.evidenceUrl && (
                              <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
                                <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
                                  <button
                                    type="button"
                                    className="do-btn do-btn--outline do-btn--xs"
                                    onClick={() => setPreviewEvidenceId(previewEvidenceId === entry.id ? null : entry.id)}
                                  >
                                    {previewEvidenceId === entry.id ? <EyeOff size={12} /> : <Eye size={12} />}
                                    {previewEvidenceId === entry.id ? 'Close Summary Preview' : 'Preview Global Evidence'}
                                  </button>
                                  <a href={entry.evidenceUrl} target="_blank" rel="noopener noreferrer" className="do-reg-proof">
                                    <ExternalLink size={12} /> Open Full View
                                  </a>
                                </div>

                                {previewEvidenceId === entry.id && (
                                  <div style={{ padding: 8, border: '1px solid var(--do-line)', background: 'var(--do-canvas)', display: 'flex', justifyContent: 'center' }}>
                                    {isImageFile(entry.evidenceUrl) ? (
                                      <img src={entry.evidenceUrl} alt="Evidence Render inline" crossOrigin="anonymous" style={{ maxWidth: '100%', maxHeight: 350, objectFit: 'contain' }} />
                                    ) : (
                                      <iframe src={entry.evidenceUrl} title="Evidence Preview Frame" style={{ width: '100%', height: 350, border: 'none', background: 'white' }} />
                                    )}
                                  </div>
                                )}
                              </div>
                            )}

                            {/* Approve / Reject Controls (Hidden in Read-Only) */}
                            {!isReadOnly && (
                              <div className="do-act-row" style={{ justifyContent: 'flex-start', paddingTop: 4, gap: 8 }}>
                                <button
                                  type="button"
                                  className="do-btn"
                                  onClick={() => handleDecisionChange(entry.id, 'approved')}
                                  style={{
                                    background: currentDecision === 'approved' ? '#dcfce7' : '#f1f8e3',
                                    borderColor: currentDecision === 'approved' ? '#16a34a' : 'rgba(148, 199, 61, 0.55)',
                                    color: currentDecision === 'approved' ? '#15803d' : 'var(--do-accent-deep)',
                                    boxShadow: currentDecision === 'approved' ? 'inset 0 0 0 1px #16a34a' : 'none'
                                  }}
                                >
                                  <CheckCircle size={13} /> {currentDecision === 'approved' ? 'Approved' : 'Approve'}
                                </button>
                                <button
                                  type="button"
                                  className="do-btn"
                                  onClick={() => handleDecisionChange(entry.id, 'rejected')}
                                  style={{
                                    background: currentDecision === 'rejected' ? '#fee2e2' : '#fef2f2',
                                    borderColor: currentDecision === 'rejected' ? '#dc2626' : '#fca5a5',
                                    color: '#b91c1c',
                                    boxShadow: currentDecision === 'rejected' ? 'inset 0 0 0 1px #dc2626' : 'none'
                                  }}
                                >
                                  <XCircle size={13} /> {currentDecision === 'rejected' ? 'Rejected' : 'Reject'}
                                </button>
                              </div>
                            )}

                            {/* Supervisor Comment / Rejection Reason Editor */}
                            {(!isReadOnly || decisions[entry.id]?.reason) && (
                              <div className="do-modal__field" style={{ marginTop: 4 }}>
                                <label style={{ display: 'flex', alignItems: 'center', gap: 6, color: currentDecision === 'rejected' ? '#b91c1c' : 'var(--do-accent-deep)' }}>
                                  <MessageSquare size={12} />
                                  {currentDecision === 'rejected' ? 'Required: Reason for Rejection' : 'Supervisor Comments'}
                                </label>
                                <div style={{ background: 'var(--do-surface)', border: `1px solid ${currentDecision === 'rejected' ? '#fca5a5' : 'var(--do-line)'}`, overflow: 'hidden' }}>
                                  <ReactQuill
                                    theme="snow"
                                    readOnly={isReadOnly}
                                    value={decisions[entry.id]?.reason || ''}
                                    onChange={(val) => handleReasonChange(entry.id, val)}
                                    modules={quillModules}
                                    placeholder={currentDecision === 'rejected' ? 'Explain explicitly what structural elements are missing…' : 'Add commendation or notes regarding today\'s progress…'}
                                    style={{ height: isReadOnly ? 'auto' : '95px', marginBottom: isReadOnly ? '0px' : '42px' }}
                                  />
                                </div>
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
        </section>
      </div>
    </div>
  );
};
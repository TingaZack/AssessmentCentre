// src/pages/AdminDashboard/AccessManager/AccessManager.tsx

import React, { useState, useEffect, useMemo, useRef } from 'react';
import { createPortal } from 'react-dom';
import {
    UserPlus, Search, Shield, ShieldCheck, User,
    Loader2, X, Layers, PenTool, GraduationCap, AlertTriangle, Briefcase, Eye, Award, CheckSquare,
    ChevronDown, ChevronUp, Check, Mail, Clock, RotateCcw, Link2, Send, Copy, Inbox, CheckCircle2,
    XCircle, Users, ArrowUpRight
} from 'lucide-react';
import { getFunctions, httpsCallable } from 'firebase/functions';
import {
    collection, query, where, getDocs, doc, updateDoc, serverTimestamp,
    onSnapshot, writeBatch, arrayUnion, deleteField
} from 'firebase/firestore';
import { db } from '../../../lib/firebase';
import { useToast } from '../../../components/common/Toast/Toast';
import { useStore } from '../../../store/useStore';
import '../../../components/views/DashboardOverview/DashboardOverview.css';
import '../../../components/views/StaffView/StaffView.css';
import './AccessManager.css';

const PRIVILEGE_OPTIONS = [
    { key: 'directory', title: 'Master Directory', desc: 'View and manage the global directory of all platform users.' },
    { key: 'learners', title: 'Course Enrollments', desc: 'Manage learner applications, enrollments, and academic records.' },
    { key: 'staff', title: 'Staff Management', desc: 'Provision and manage facilitators, assessors, and moderators.' },
    { key: 'attendance', title: 'Attendance Hub', desc: 'Monitor campus check-ins and workplace logbook entries.' },
    { key: 'workplaces', title: 'Workplaces & Employers', desc: 'Manage employer profiles, host SMEs, and logbook governance.' },
    { key: 'qualifications', title: 'Qualifications Builder', desc: 'Create and modify qualification templates and modules.' },
    { key: 'content', title: 'Content Studio', desc: 'Author learning units, video lessons, and interactive checks.' },
    { key: 'assessments', title: 'Assessment Engine', desc: 'Manage rubrics, moderation queues, and grading rules.' },
    { key: 'cohorts', title: 'Cohort Management', desc: 'Manage classes, assign educators, and oversee tracking.' },
    { key: 'community', title: 'Cohort Community', desc: 'Access and moderate cohort community discussion channels.' },
    { key: 'ecosystem', title: 'Ecosystem & Events', desc: 'Manage external ecosystem events, sponsors, and campaigns.' },
    { key: 'studio', title: 'Certificate Studio', desc: 'Design templates and issue official certificates.' },
    { key: 'settings', title: 'System Settings', desc: 'Modify global platform configurations and API integrations.' }
] as const;

type AccountRoleType =
    | 'admin'
    | 'assistant_admin'
    | 'seta_verifier'
    | 'qcto_auditor'
    | 'facilitator'
    | 'assistant_facilitator'
    | 'support_facilitator'
    | 'assessor'
    | 'moderator'
    | 'mentor';

const EDUCATOR_ROLES = new Set([
    'facilitator',
    'assistant_facilitator',
    'support_facilitator',
    'assessor',
    'moderator',
    'mentor'
]);

const EDUCATOR_ROLE_LABELS: Record<string, string> = {
    facilitator: 'Facilitator',
    assistant_facilitator: 'Assistant Facilitator',
    support_facilitator: 'Support Facilitator',
    assessor: 'Assessor',
    moderator: 'Moderator',
    mentor: 'Mentor'
};

export interface PermissionRequestItem {
    id: string;
    type: 'module_access_and_share' | 'module_access';
    requestedModule: string;
    targetUserId?: string;
    targetUserUid?: string;
    targetUserName: string;
    targetUserEmail?: string;
    targetUserRole?: string;
    resourceType?: 'content_container';
    resourceId?: string;
    containerId?: string;
    resourceTitle?: string;
    containerTitle?: string;
    requestedAccessRole?: 'co_author' | 'editor' | 'viewer';
    requestedRole?: 'co_author' | 'editor' | 'viewer';
    requestedBy?: string;
    requestedByUid?: string;
    requestedByName: string;
    requestedByEmail?: string;
    status: 'pending' | 'approved' | 'declined' | 'rejected';
    reviewedBy?: string;
    reviewedByName?: string;
    rejectionReason?: string;
    createdAt?: any;
    reviewedAt?: any;
}

const SEGMENTS = 24;

const pctOf = (value: number, total: number) =>
    total > 0 ? Math.min(100, Math.round((value / total) * 100)) : 0;

const SegmentedMeter: React.FC<{ pct: number; value: number; loading?: boolean }> = ({ pct, value, loading }) => {
    const filled = loading ? 0 : value > 0 ? Math.max(1, Math.round((pct / 100) * SEGMENTS)) : 0;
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

let adminCache: any[] | null = null;

export const AccessManager: React.FC = () => {
    const toast = useToast();
    const { cohorts: storeCohorts, fetchCohorts, user: currentUser, fetchStaff } = useStore() as any;

    const [activeSubTab, setActiveSubTab] = useState<'accounts' | 'requests'>('accounts');
    const [showEducators, setShowEducators] = useState(false);

    const [permissionRequests, setPermissionRequests] = useState<PermissionRequestItem[]>([]);
    const [loadingRequests, setLoadingRequests] = useState(true);
    const [requestFilter, setRequestFilter] = useState<'pending' | 'processed'>('pending');
    const [processingRequestId, setProcessingRequestId] = useState<string | null>(null);

    const [admins, setAdmins] = useState<any[]>(adminCache || []);
    const [grantsMap, setGrantsMap] = useState<Record<string, any[]>>({});
    const [searchTerm, setSearchTerm] = useState('');
    const [showModal, setShowModal] = useState(false);
    const [fetching, setFetching] = useState(!adminCache);
    const [isResending, setIsResending] = useState<string | null>(null);

    // DUAL-MODE EXTEND ACCESS MODAL STATE
    const [extendingAuditor, setExtendingAuditor] = useState<any | null>(null);
    const [extendMode, setExtendMode] = useState<'same_link' | 'new_link'>('same_link');
    const [extendDurationMinutes, setExtendDurationMinutes] = useState<number>(120);
    const [isExtending, setIsExtending] = useState(false);

    const [editingAdminId, setEditingAdminId] = useState<string | null>(null);
    const [fullName, setFullName] = useState('');
    const [email, setEmail] = useState('');
    const [adminType, setAdminType] = useState<AccountRoleType>('admin');
    const [isSuperAdmin, setIsSuperAdmin] = useState(false);

    // Practitioner Capabilities
    const [grantAssessorRights, setGrantAssessorRights] = useState(false);
    const [grantFacilitatorRights, setGrantFacilitatorRights] = useState(false);
    const [grantMentorRights, setGrantMentorRights] = useState(false);

    // AUDITOR SCOPED COHORTS STATE & SEARCH DROPDOWN CONTROL
    const [allowedCohortIds, setAllowedCohortIds] = useState<string[]>([]);
    const [cohortSearchQuery, setCohortSearchQuery] = useState('');
    const [isCohortDropdownOpen, setIsCohortDropdownOpen] = useState(false);
    const cohortDropdownRef = useRef<HTMLDivElement>(null);

    // Explicit Marking Suspension
    const [isMarkingSuspended, setIsMarkingSuspended] = useState(false);

    const [privileges, setPrivileges] = useState({
        directory: false, learners: false, staff: false, attendance: false,
        workplaces: false, qualifications: false, content: false, assessments: false,
        cohorts: false, community: false, ecosystem: false, studio: false, settings: false
    });

    const [loading, setLoading] = useState(false);

    useEffect(() => {
        if (!storeCohorts || storeCohorts.length === 0) {
            fetchCohorts();
        }
    }, []);

    // Live listener for Permission Requests
    useEffect(() => {
        setLoadingRequests(true);
        const unsub = onSnapshot(collection(db, 'permission_requests'), (snap) => {
            const items = snap.docs.map(d => ({ id: d.id, ...d.data() } as PermissionRequestItem));
            items.sort((a, b) => {
                const tA = a.createdAt?.toMillis ? a.createdAt.toMillis() : new Date(a.createdAt || 0).getTime();
                const tB = b.createdAt?.toMillis ? b.createdAt.toMillis() : new Date(b.createdAt || 0).getTime();
                return tB - tA;
            });
            setPermissionRequests(items);
            setLoadingRequests(false);
        }, (err) => {
            console.error('Failed to listen to permission_requests:', err);
            setLoadingRequests(false);
        });

        return () => unsub();
    }, []);

    useEffect(() => {
        const handleClickOutside = (event: MouseEvent) => {
            if (cohortDropdownRef.current && !cohortDropdownRef.current.contains(event.target as Node)) {
                setIsCohortDropdownOpen(false);
            }
        };
        document.addEventListener('mousedown', handleClickOutside);
        return () => document.removeEventListener('mousedown', handleClickOutside);
    }, []);

    const fetchAdmins = async (forceRefetch = false) => {
        if (adminCache && !forceRefetch) return;

        setFetching(true);
        try {
            const q = query(
                collection(db, 'users'),
                where('role', 'in', [
                    'admin', 'assistant_admin', 'seta_verifier', 'qcto_auditor',
                    'facilitator', 'assistant_facilitator', 'support_facilitator',
                    'assessor', 'moderator', 'mentor'
                ])
            );
            const snapshot = await getDocs(q);
            const adminList = snapshot.docs.map(d => ({ id: d.id, ...d.data() }));

            const grantsQuery = query(collection(db, 'auditor_access_grants'));
            const grantsSnap = await getDocs(grantsQuery);
            const gMap: Record<string, any[]> = {};
            grantsSnap.docs.forEach(gDoc => {
                const gData: any = { id: gDoc.id, ...gDoc.data() };
                const gEmail = (gData.email || '').toLowerCase().trim();
                if (gEmail) {
                    if (!gMap[gEmail]) gMap[gEmail] = [];
                    gMap[gEmail].push(gData);
                }
            });

            adminCache = adminList;
            setAdmins(adminList);
            setGrantsMap(gMap);
        } catch (err) {
            console.error('Failed to fetch accounts', err);
            toast.error('Failed to fetch administrator and auditor list.');
        } finally {
            setFetching(false);
        }
    };

    useEffect(() => {
        fetchAdmins();
    }, []);

    const educatorCount = useMemo(
        () => admins.filter(a => EDUCATOR_ROLES.has(String(a.role || '').toLowerCase()) && !a.isSuperAdmin).length,
        [admins]
    );

    const pendingRequestsCount = useMemo(
        () => permissionRequests.filter(r => r.status === 'pending').length,
        [permissionRequests]
    );

    const getAuditorGrantStatus = (auditorEmail: string) => {
        const clean = (auditorEmail || '').toLowerCase().trim();
        const grantsList = grantsMap[clean] || [];
        if (grantsList.length === 0) {
            return { status: 'none', label: 'Link Pending', isExtended: false, grantCount: 0, latestGrant: null };
        }

        const sorted = [...grantsList].sort((a, b) => {
            const timeA = new Date(a.expiresAt || a.createdAt || 0).getTime();
            const timeB = new Date(b.expiresAt || b.createdAt || 0).getTime();
            return timeB - timeA;
        });

        const latest = sorted[0];
        const now = Date.now();
        const expiryMs = new Date(latest.expiresAt).getTime();
        const isValid = latest.isActive !== false && now < expiryMs;
        const isExtended = sorted.length > 1;

        let timeRemainingLabel = '';
        if (isValid) {
            const diffMin = Math.ceil((expiryMs - now) / (1000 * 60));
            if (diffMin > 60) {
                const hrs = Math.floor(diffMin / 60);
                const mins = diffMin % 60;
                timeRemainingLabel = `${hrs}h ${mins}m left`;
            } else {
                timeRemainingLabel = `${diffMin}m left`;
            }
        }

        return {
            status: isValid ? 'active' : 'expired',
            label: isValid ? `Active (${timeRemainingLabel})` : 'Link Expired',
            isExtended,
            grantCount: sorted.length,
            latestGrant: latest
        };
    };

    // KPI Metrics for Layer 2 overlapping action cards
    const kpiMetrics = useMemo(() => {
        let internalAdmins = 0;
        let superAdmins = 0;
        let auditorsTotal = 0;
        let activeAuditorGrants = 0;

        admins.forEach(a => {
            const roleLower = String(a.role || '').toLowerCase();
            if (a.isSuperAdmin) superAdmins++;
            if (roleLower === 'admin' || roleLower === 'assistant_admin') {
                internalAdmins++;
            } else if (roleLower === 'seta_verifier' || roleLower === 'qcto_auditor') {
                auditorsTotal++;
                if (getAuditorGrantStatus(a.email).status === 'active') {
                    activeAuditorGrants++;
                }
            }
        });

        return {
            internalAdmins,
            superAdmins,
            auditorsTotal,
            activeAuditorGrants,
            totalGoverned: internalAdmins + auditorsTotal
        };
    }, [admins, grantsMap]);

    const displayedRequests = useMemo(() => {
        return permissionRequests.filter(r => {
            const matchesStatus = requestFilter === 'pending'
                ? r.status === 'pending'
                : r.status !== 'pending';
            if (!matchesStatus) return false;
            if (!searchTerm.trim()) return true;
            const q = searchTerm.toLowerCase();
            return (
                r.targetUserName?.toLowerCase().includes(q) ||
                r.targetUserEmail?.toLowerCase().includes(q) ||
                r.requestedByName?.toLowerCase().includes(q) ||
                (r.resourceTitle || r.containerTitle)?.toLowerCase().includes(q)
            );
        });
    }, [permissionRequests, requestFilter, searchTerm]);

    const handleApproveRequest = async (req: PermissionRequestItem) => {
        const targetUid = req.targetUserId || req.targetUserUid;
        if (!targetUid) {
            toast.error('Invalid request: missing target user ID.');
            return;
        }
        const targetContainerId = req.resourceId || req.containerId;
        const targetContainerTitle = req.resourceTitle || req.containerTitle;
        const requesterUid = req.requestedBy || req.requestedByUid;

        setProcessingRequestId(req.id);
        try {
            const batch = writeBatch(db);
            const reviewerUid = currentUser?.uid || 'admin';
            const reviewerName = currentUser?.fullName || currentUser?.email || 'Administrator';

            const userRef = doc(db, 'users', targetUid);
            const roleLower = String(req.targetUserRole || '').toLowerCase();
            const needsSecondaryFacilitator =
                req.requestedModule === 'content' &&
                !['admin', 'super_admin', 'assistant_admin', 'facilitator', 'assistant_facilitator', 'support_facilitator'].includes(roleLower);

            batch.update(userRef, {
                [`privileges.${req.requestedModule}`]: true,
                ...(needsSecondaryFacilitator ? { secondaryRoles: arrayUnion('facilitator') } : {}),
                updatedAt: serverTimestamp()
            });

            if (req.resourceType === 'content_container' && targetContainerId) {
                const containerRef = doc(db, 'content_containers', targetContainerId);
                batch.update(containerRef, {
                    collaboratorIds: arrayUnion(targetUid),
                    [`collaborators.${targetUid}.status`]: 'active',
                    [`collaborators.${targetUid}.approvedAt`]: new Date().toISOString(),
                    lastSharedSource: 'permission_approval',
                    visibility: 'shared',
                    updatedAt: serverTimestamp()
                });
            }

            batch.update(doc(db, 'permission_requests', req.id), {
                status: 'approved',
                reviewedBy: reviewerUid,
                reviewedByName: reviewerName,
                reviewedAt: serverTimestamp()
            });

            const notifRecipientRef = doc(collection(db, 'notifications'));
            batch.set(notifRecipientRef, {
                recipientId: targetUid,
                userId: targetUid,
                senderId: reviewerUid,
                type: 'approval',
                title: 'Content Studio Access Approved',
                message: targetContainerTitle
                    ? `You now have Content Studio access and can view "${targetContainerTitle}" shared by ${req.requestedByName}.`
                    : `Your Content Studio module access has been approved by ${reviewerName}.`,
                link: targetContainerId
                    ? `/facilitator?tab=content&scope=shared&containerId=${targetContainerId}`
                    : '/facilitator?tab=content',
                read: false,
                createdAt: serverTimestamp()
            });

            if (requesterUid && requesterUid !== targetUid) {
                const notifSharerRef = doc(collection(db, 'notifications'));
                batch.set(notifSharerRef, {
                    recipientId: requesterUid,
                    userId: requesterUid,
                    senderId: reviewerUid,
                    type: 'approval',
                    title: 'Share Request Approved',
                    message: `${req.targetUserName} was granted Content Studio access and can now view "${targetContainerTitle || 'your package'}".`,
                    link: '/facilitator?tab=content',
                    read: false,
                    createdAt: serverTimestamp()
                });
            }

            await batch.commit();
            adminCache = null;
            await fetchAdmins(true);
            if (fetchStaff) await fetchStaff(true);
            toast.success(`Approved Content Studio access & activated share for ${req.targetUserName}.`);
        } catch (err) {
            console.error('Failed to approve permission request:', err);
            toast.error('Failed to approve permission request.');
        } finally {
            setProcessingRequestId(null);
        }
    };

    const handleDeclineRequest = async (req: PermissionRequestItem) => {
        const targetUid = req.targetUserId || req.targetUserUid;
        const targetContainerId = req.resourceId || req.containerId;
        const targetContainerTitle = req.resourceTitle || req.containerTitle;
        const requesterUid = req.requestedBy || req.requestedByUid;

        setProcessingRequestId(req.id);
        try {
            const batch = writeBatch(db);
            const reviewerUid = currentUser?.uid || 'admin';
            const reviewerName = currentUser?.fullName || currentUser?.email || 'Administrator';

            batch.update(doc(db, 'permission_requests', req.id), {
                status: 'rejected',
                reviewedBy: reviewerUid,
                reviewedByName: reviewerName,
                reviewedAt: serverTimestamp()
            });

            if (req.resourceType === 'content_container' && targetContainerId && targetUid) {
                batch.update(doc(db, 'content_containers', targetContainerId), {
                    [`collaborators.${targetUid}`]: deleteField(),
                    updatedAt: serverTimestamp()
                });
            }

            if (requesterUid) {
                const notifRef = doc(collection(db, 'notifications'));
                batch.set(notifRef, {
                    recipientId: requesterUid,
                    userId: requesterUid,
                    senderId: reviewerUid,
                    type: 'rejection',
                    title: 'Content Share Request Declined',
                    message: `Admin declined granting Content Studio access to ${req.targetUserName} for "${targetContainerTitle || 'your package'}".`,
                    link: '/facilitator?tab=content',
                    read: false,
                    createdAt: serverTimestamp()
                });
            }

            await batch.commit();
            toast.info(`Declined request for ${req.targetUserName}.`);
        } catch (err) {
            console.error('Failed to decline permission request:', err);
            toast.error('Failed to decline permission request.');
        } finally {
            setProcessingRequestId(null);
        }
    };

    const filteredAdmins = useMemo(() => {
        return admins.filter(a => {
            const roleLower = String(a.role || '').toLowerCase();
            const isEducator = EDUCATOR_ROLES.has(roleLower) && !a.isSuperAdmin;
            if (!showEducators && isEducator) return false;

            if (!searchTerm) return true;
            const q = searchTerm.toLowerCase();
            return (
                a.fullName?.toLowerCase().includes(q) ||
                a.email?.toLowerCase().includes(q) ||
                roleLower.includes(q)
            );
        });
    }, [admins, showEducators, searchTerm]);

    const searchedCohorts = useMemo(() => {
        if (!storeCohorts) return [];
        if (!cohortSearchQuery.trim()) return storeCohorts;
        const q = cohortSearchQuery.toLowerCase();
        return storeCohorts.filter((c: any) => c.name?.toLowerCase().includes(q));
    }, [storeCohorts, cohortSearchQuery]);

    const handleCopyLink = async (adminUser: any) => {
        const auditorEmail = (adminUser.email || '').toLowerCase().trim();
        const grantInfo = getAuditorGrantStatus(auditorEmail);

        if (grantInfo.latestGrant?.id) {
            const magicUrl = `${window.location.origin}/audit-access/${grantInfo.latestGrant.id}`;
            try {
                await navigator.clipboard.writeText(magicUrl);
                if (grantInfo.status === 'expired') {
                    toast.error(`Link copied to clipboard, but note: this session is currently EXPIRED. Click 'Extend' to reactivate.`);
                } else {
                    toast.success(`Magic Link copied to clipboard for ${adminUser.fullName}!`);
                }
            } catch {
                toast.error('Failed to copy link. Please copy manually.');
            }
        } else {
            toast.error("No active access link found. Click 'Resend' to issue a new Magic Link.");
        }
    };

    const togglePrivilege = (key: keyof typeof privileges) => {
        setPrivileges(prev => ({ ...prev, [key]: !prev[key] }));
    };

    const toggleCohortScope = (cohortId: string) => {
        setAllowedCohortIds(prev =>
            prev.includes(cohortId)
                ? prev.filter(id => id !== cohortId)
                : [...prev, cohortId]
        );
    };

    const removeCohortScope = (cohortId: string, e: React.MouseEvent) => {
        e.stopPropagation();
        setAllowedCohortIds(prev => prev.filter(id => id !== cohortId));
    };

    const handleOpenCreate = () => {
        setEditingAdminId(null);
        setFullName('');
        setEmail('');
        setAdminType('admin');
        setIsSuperAdmin(false);
        setGrantAssessorRights(false);
        setGrantFacilitatorRights(false);
        setGrantMentorRights(false);
        setIsMarkingSuspended(false);
        setAllowedCohortIds([]);
        setCohortSearchQuery('');
        setIsCohortDropdownOpen(false);
        setPrivileges({
            directory: false, learners: false, staff: false, attendance: false,
            workplaces: false, qualifications: false, content: false, assessments: false,
            cohorts: false, community: false, ecosystem: false, studio: false, settings: false
        });
        setShowModal(true);
    };

    const handleOpenEdit = (admin: any) => {
        const adminCohorts = Array.isArray(admin.allowedCohortIds) ? admin.allowedCohortIds : [];

        setEditingAdminId(admin.id);
        setFullName(admin.fullName || '');
        setEmail(admin.email || '');
        setAdminType(admin.role || 'admin');
        setIsSuperAdmin(admin.isSuperAdmin || false);
        setAllowedCohortIds(adminCohorts);
        setCohortSearchQuery('');
        setIsCohortDropdownOpen(false);

        const secondary = Array.isArray(admin.secondaryRoles) ? admin.secondaryRoles : [];
        setGrantAssessorRights(admin.canMarkAssessments === true || secondary.includes('assessor'));
        setGrantFacilitatorRights(admin.canFacilitateCohorts === true || secondary.includes('facilitator'));
        setGrantMentorRights(admin.isMentor === true || admin.canVerifyLogbooks === true || secondary.includes('mentor'));
        setIsMarkingSuspended(admin.isMarkingSuspended === true);

        setPrivileges({
            directory: admin.privileges?.directory || false,
            learners: admin.privileges?.learners || false,
            staff: admin.privileges?.staff || false,
            attendance: admin.privileges?.attendance || false,
            workplaces: admin.privileges?.workplaces || false,
            qualifications: admin.privileges?.qualifications || false,
            content: admin.privileges?.content || false,
            assessments: admin.privileges?.assessments || false,
            cohorts: admin.privileges?.cohorts || false,
            community: admin.privileges?.community || false,
            ecosystem: admin.privileges?.ecosystem || false,
            studio: admin.privileges?.studio || false,
            settings: admin.privileges?.settings || false
        });
        setShowModal(true);
    };

    const handleResendEmail = async (adminUser: any) => {
        setIsResending(adminUser.id);
        try {
            const functions = getFunctions();
            const createStaffAccount = httpsCallable(functions, 'createStaffAccount');

            await createStaffAccount({
                email: adminUser.email,
                fullName: adminUser.fullName,
                role: adminUser.role,
                isSuperAdmin: adminUser.isSuperAdmin || false,
                privileges: adminUser.privileges || null,
                allowedCohortIds: adminUser.allowedCohortIds || [],
                durationMinutes: 360,
                secondaryRoles: adminUser.secondaryRoles || [],
                canMarkAssessments: adminUser.canMarkAssessments || false,
                canFacilitateCohorts: adminUser.canFacilitateCohorts || false,
                isMentor: adminUser.isMentor || false,
                canVerifyLogbooks: adminUser.canVerifyLogbooks || false,
                isMarkingSuspended: adminUser.isMarkingSuspended || false
            });

            toast.success(`Access email successfully resent to ${adminUser.email}`);
            await fetchAdmins(true);
        } catch (error: any) {
            console.error('Resend Error:', error);
            toast.error(error.message || 'Failed to resend access email.');
        } finally {
            setIsResending(null);
        }
    };

    const handleConfirmExtendSession = async () => {
        if (!extendingAuditor) return;
        setIsExtending(true);

        try {
            const auditorEmail = extendingAuditor.email.toLowerCase().trim();
            const grantsList = grantsMap[auditorEmail] || [];
            const grantInfo = getAuditorGrantStatus(auditorEmail);

            if (extendMode === 'same_link' && grantInfo.latestGrant?.id) {
                const currentExpiryMs = new Date(grantInfo.latestGrant.expiresAt).getTime();
                const baseTime = currentExpiryMs > Date.now() ? currentExpiryMs : Date.now();
                const newExpiryIso = new Date(baseTime + extendDurationMinutes * 60 * 1000).toISOString();

                await Promise.all(grantsList.map(g =>
                    updateDoc(doc(db, 'auditor_access_grants', g.id), {
                        expiresAt: newExpiryIso,
                        isActive: true,
                        durationMinutes: (grantInfo.latestGrant.durationMinutes || 0) + extendDurationMinutes,
                        allowedCohortIds: extendingAuditor.allowedCohortIds || [],
                        extendedAt: serverTimestamp()
                    })
                ));

                toast.success(`Access window extended for ${extendingAuditor.fullName}! They can keep using the same link.`);
            } else {
                const functions = getFunctions();
                const createStaffAccount = httpsCallable(functions, 'createStaffAccount');

                await createStaffAccount({
                    email: extendingAuditor.email,
                    fullName: extendingAuditor.fullName,
                    role: extendingAuditor.role,
                    allowedCohortIds: extendingAuditor.allowedCohortIds || [],
                    durationMinutes: extendDurationMinutes
                });

                toast.success(`New Magic Link dispatched to ${extendingAuditor.email}!`);
            }

            setExtendingAuditor(null);
            await fetchAdmins(true);
        } catch (err: any) {
            console.error('Failed to extend auditor duration:', err);
            toast.error('Failed to update access window.');
        } finally {
            setIsExtending(false);
        }
    };

    const handleSaveAdmin = async (e: React.FormEvent) => {
        e.preventDefault();
        setLoading(true);

        const officialDomain = '@mlab.co.za';
        const isAuditorRole = adminType === 'seta_verifier' || adminType === 'qcto_auditor';
        const isEducatorAccount = EDUCATOR_ROLES.has(adminType);
        const cleanEmail = email.toLowerCase().trim();
        const isTestEmail = cleanEmail === 'moq66065@laoia.com' || cleanEmail === 'adlab@gmail.com';

        if (!isAuditorRole && !isEducatorAccount && !cleanEmail.endsWith(officialDomain) && !isTestEmail) {
            toast.error(`Security Policy: Internal administrator accounts must use an official ${officialDomain} email address.`);
            setLoading(false);
            return;
        }

        try {
            const payloadIsSuper = adminType === 'admin' ? isSuperAdmin : false;
            const payloadPrivs = payloadIsSuper ? null : privileges;

            const secondaryRolesList: string[] = [];
            if (grantAssessorRights) secondaryRolesList.push('assessor');
            if (grantFacilitatorRights) secondaryRolesList.push('facilitator');
            if (grantMentorRights) secondaryRolesList.push('mentor');

            const capabilitiesPayload = {
                secondaryRoles: secondaryRolesList,
                canMarkAssessments: grantAssessorRights && !isMarkingSuspended,
                canFacilitateCohorts: grantFacilitatorRights,
                isMentor: grantMentorRights,
                canVerifyLogbooks: grantMentorRights,
                isMarkingSuspended: isMarkingSuspended,
                allowedCohortIds: isAuditorRole ? allowedCohortIds : []
            };

            if (editingAdminId) {
                const updatedData = {
                    fullName,
                    role: adminType,
                    isSuperAdmin: payloadIsSuper,
                    privileges: payloadPrivs ? {
                        ...payloadPrivs,
                        compliance: payloadPrivs.settings
                    } : null,
                    ...capabilitiesPayload
                };

                await updateDoc(doc(db, 'users', editingAdminId), updatedData);

                if (isAuditorRole) {
                    const grantsList = grantsMap[cleanEmail] || [];
                    await Promise.all(grantsList.map(g =>
                        updateDoc(doc(db, 'auditor_access_grants', g.id), {
                            allowedCohortIds: allowedCohortIds
                        })
                    ));
                }

                toast.success(`Access rights & scope updated for ${fullName}.`);
            } else {
                const functions = getFunctions();
                const createStaffAccount = httpsCallable(functions, 'createStaffAccount');

                await createStaffAccount({
                    email: cleanEmail,
                    fullName,
                    role: adminType,
                    isSuperAdmin: payloadIsSuper,
                    privileges: payloadPrivs ? {
                        ...payloadPrivs,
                        compliance: payloadPrivs.settings
                    } : null,
                    ...capabilitiesPayload
                });
                toast.success(`Success! An invitation email has been sent to ${cleanEmail}.`);
            }

            adminCache = null;
            await fetchAdmins(true);
            if (fetchStaff) await fetchStaff(true);
            setShowModal(false);

        } catch (err: any) {
            console.error('Error saving account:', err);
            toast.error(err.message || 'Failed to save account.');
        } finally {
            setLoading(false);
        }
    };

    const formatPrivileges = (admin: any) => {
        if (admin.isSuperAdmin) return 'All Access (Super Admin)';
        if (admin.role === 'seta_verifier' || admin.role === 'qcto_auditor') {
            const count = Array.isArray(admin.allowedCohortIds) ? admin.allowedCohortIds.length : 0;
            return count > 0
                ? `Scoped Auditor Access (${count} Assigned Cohort${count === 1 ? '' : 's'})`
                : 'Auditor Access (All Cohorts View)';
        }
        if (!admin.privileges) {
            return EDUCATOR_ROLES.has(String(admin.role || '').toLowerCase()) ? 'Default Role Access' : 'None';
        }

        const active = Object.entries(admin.privileges)
            .filter(([_, value]) => value === true)
            .map(([key]) => key.charAt(0).toUpperCase() + key.slice(1));

        if (active.length > 0) return active.join(', ');
        return EDUCATOR_ROLES.has(String(admin.role || '').toLowerCase()) ? 'Default Role Access' : 'None';
    };

    const isEditingOrCreatingEducator = EDUCATOR_ROLES.has(adminType);

    const dateLabel = new Date().toLocaleDateString('en-ZA', {
        weekday: 'long',
        day: 'numeric',
        month: 'long',
        year: 'numeric'
    });

    const superAdminPct = pctOf(kpiMetrics.superAdmins, kpiMetrics.internalAdmins);
    const activeAuditorPct = pctOf(kpiMetrics.activeAuditorGrants, kpiMetrics.auditorsTotal);
    const pendingReqPct = pctOf(pendingRequestsCount, permissionRequests.length);

    return (
        <div className="do-page am-page">

            {/* ── LAYER 1 · HERO ── */}
            <header className="do-hero">
                <div className="do-hero__left">
                    <div className="do-hero__icon"><ShieldCheck size={28} /></div>
                    <div>
                        <span className="do-hero__eyebrow">Security · Governance & RBAC</span>
                        <h1 className="do-hero__title">Platform Access Control</h1>
                        <p className="do-hero__sub">
                            Provision internal administrators, govern scoped SETA/QCTO audit sessions and review module access escalations.
                        </p>
                    </div>
                </div>

                <div className="do-hero__right">
                    <span className="do-hero__date">{dateLabel}</span>
                    <div className="am-hero-actions">
                        <div className="am-hero-tabs" role="tablist" aria-label="Access Manager views">
                            <button
                                type="button"
                                role="tab"
                                aria-selected={activeSubTab === 'accounts'}
                                className={`am-hero-tab ${activeSubTab === 'accounts' ? 'is-active' : ''}`}
                                onClick={() => setActiveSubTab('accounts')}
                            >
                                <Shield size={14} /> Accounts ({filteredAdmins.length})
                            </button>
                            <button
                                type="button"
                                role="tab"
                                aria-selected={activeSubTab === 'requests'}
                                className={`am-hero-tab ${activeSubTab === 'requests' ? 'is-active' : ''}`}
                                onClick={() => setActiveSubTab('requests')}
                            >
                                <Inbox size={14} /> Requests
                                {pendingRequestsCount > 0 && (
                                    <span className="am-hero-count">{pendingRequestsCount}</span>
                                )}
                            </button>
                        </div>

                        {activeSubTab === 'accounts' && (
                            <button
                                type="button"
                                className="am-btn am-btn--accent"
                                onClick={handleOpenCreate}
                            >
                                <UserPlus size={14} /> Provision User
                            </button>
                        )}
                    </div>
                </div>
            </header>

            {/* ── LAYER 2 · OVERLAPPING KPI ACTION CARDS ── */}
            <section className="do-actions" aria-label="Access control summary">
                <button
                    type="button"
                    onClick={() => setActiveSubTab('accounts')}
                    className="do-card do-t-info is-link"
                    style={{ ['--i' as any]: 0 }}
                >
                    <span className="do-card__top">
                        <span className="do-card__icon"><Shield size={18} /></span>
                        <span className="do-card__label">Internal Administrators</span>
                        <span className="do-status">{kpiMetrics.superAdmins} Super</span>
                    </span>
                    <span className="do-card__figure">
                        {fetching ? (
                            <span className="do-skel" style={{ width: 72, height: 38 }} />
                        ) : (
                            <>
                                <span className="do-card__value">{kpiMetrics.internalAdmins.toLocaleString()}</span>
                                <span className="do-card__of">of {admins.length.toLocaleString()} total staff</span>
                            </>
                        )}
                    </span>
                    <SegmentedMeter pct={superAdminPct || (kpiMetrics.internalAdmins > 0 ? 100 : 0)} value={kpiMetrics.internalAdmins} loading={fetching} />
                    <span className="do-card__foot">
                        <span>{educatorCount.toLocaleString()} educator accounts in directory</span>
                        <span className="do-card__go">Directory <ArrowUpRight size={13} /></span>
                    </span>
                </button>

                <button
                    type="button"
                    onClick={() => {
                        setActiveSubTab('accounts');
                        setShowEducators(false);
                    }}
                    className={`do-card ${kpiMetrics.activeAuditorGrants > 0 ? 'do-t-ok' : 'do-t-violet'} is-link`}
                    style={{ ['--i' as any]: 1 }}
                >
                    <span className="do-card__top">
                        <span className="do-card__icon"><Award size={18} /></span>
                        <span className="do-card__label">External Audit Sessions</span>
                        <span className="do-status">
                            {kpiMetrics.activeAuditorGrants > 0 && <i className="do-dot" />}
                            {kpiMetrics.activeAuditorGrants > 0 ? 'Live now' : 'Standby'}
                        </span>
                    </span>
                    <span className="do-card__figure">
                        {fetching ? (
                            <span className="do-skel" style={{ width: 72, height: 38 }} />
                        ) : (
                            <>
                                <span className="do-card__value">{kpiMetrics.activeAuditorGrants.toLocaleString()}</span>
                                <span className="do-card__of">of {kpiMetrics.auditorsTotal.toLocaleString()} SETA / QCTO auditors</span>
                            </>
                        )}
                    </span>
                    <SegmentedMeter pct={activeAuditorPct} value={kpiMetrics.activeAuditorGrants} loading={fetching} />
                    <span className="do-card__foot">
                        <span>Scoped magic-link inspection windows</span>
                        <span className="do-card__go">Inspect <ArrowUpRight size={13} /></span>
                    </span>
                </button>

                <button
                    type="button"
                    onClick={() => {
                        setActiveSubTab('requests');
                        setRequestFilter('pending');
                    }}
                    className={`do-card ${pendingRequestsCount > 0 ? 'do-t-warn' : 'do-t-ok'} is-link`}
                    style={{ ['--i' as any]: 2 }}
                >
                    <span className="do-card__top">
                        <span className="do-card__icon"><Inbox size={18} /></span>
                        <span className="do-card__label">Permission Requests</span>
                        <span className="do-status">
                            {pendingRequestsCount > 0 ? 'Needs review' : 'All clear'}
                        </span>
                    </span>
                    <span className="do-card__figure">
                        {loadingRequests ? (
                            <span className="do-skel" style={{ width: 72, height: 38 }} />
                        ) : (
                            <>
                                <span className="do-card__value">{pendingRequestsCount.toLocaleString()}</span>
                                <span className="do-card__of">of {permissionRequests.length.toLocaleString()} total requests</span>
                            </>
                        )}
                    </span>
                    <SegmentedMeter pct={pendingReqPct} value={pendingRequestsCount} loading={loadingRequests} />
                    <span className="do-card__foot">
                        <span>{pendingRequestsCount > 0 ? 'Pending Content Studio & share escalations' : 'Zero pending access escalations'}</span>
                        <span className="do-card__go">Queue <ArrowUpRight size={13} /></span>
                    </span>
                </button>
            </section>

            {/* ── LAYER 3 · STICKY CONTROL DOCK ── */}
            <div className="do-sticky-dock am-dock">
                <div className="am-dock__inner">
                    <div className="am-search-box">
                        <Search size={15} />
                        <input
                            type="text"
                            placeholder={
                                activeSubTab === 'accounts'
                                    ? (showEducators
                                        ? 'Search admins, auditors, facilitators, assessors, or moderators...'
                                        : 'Search administrators or auditors by name or email...')
                                    : 'Search permission requests by staff name, requester, or package...'
                            }
                            value={searchTerm}
                            onChange={e => setSearchTerm(e.target.value)}
                        />
                        {searchTerm && (
                            <button
                                type="button"
                                className="am-clear-inline"
                                onClick={() => setSearchTerm('')}
                                aria-label="Clear search"
                            >
                                <X size={13} />
                            </button>
                        )}
                    </div>

                    <div className="am-dock__right">
                        {activeSubTab === 'accounts' ? (
                            <label className={`am-toggle-pill ${showEducators ? 'is-active' : ''}`}>
                                <input
                                    type="checkbox"
                                    checked={showEducators}
                                    onChange={(e) => setShowEducators(e.target.checked)}
                                />
                                <Users size={14} />
                                <span>Show Facilitators, Assessors & Moderators ({educatorCount})</span>
                            </label>
                        ) : (
                            <div className="am-seg-switch" role="group" aria-label="Filter request status">
                                <button
                                    type="button"
                                    className={`am-seg-btn ${requestFilter === 'pending' ? 'is-active' : ''}`}
                                    onClick={() => setRequestFilter('pending')}
                                >
                                    Pending ({pendingRequestsCount})
                                </button>
                                <button
                                    type="button"
                                    className={`am-seg-btn ${requestFilter === 'processed' ? 'is-active' : ''}`}
                                    onClick={() => setRequestFilter('processed')}
                                >
                                    History ({permissionRequests.length - pendingRequestsCount})
                                </button>
                            </div>
                        )}
                    </div>
                </div>
            </div>

            {/* ── LAYER 3 · MAIN DATA PANEL ── */}
            {activeSubTab === 'requests' ? (
                <section className="do-section">
                    <div className="do-panel do-panel--sticky-table">
                        <div className="do-panel__head">
                            <h3>
                                <Inbox size={16} />
                                {requestFilter === 'pending' ? 'Pending Access Escalations' : 'Processed Access History'}
                            </h3>
                            <span className="do-chip">
                                {displayedRequests.length} {requestFilter === 'pending' ? 'Pending' : 'Processed'}
                            </span>
                        </div>

                        <div className="do-table-scroll">
                            <table className="mlab-table do-table--fixed">
                                <colgroup>
                                    <col style={{ width: '23%' }} />
                                    <col style={{ width: '18%' }} />
                                    <col style={{ width: '21%' }} />
                                    <col style={{ width: '13%' }} />
                                    <col style={{ width: '12%' }} />
                                    <col style={{ width: '13%' }} />
                                </colgroup>
                                <thead>
                                    <tr>
                                        <th>Target Staff Member</th>
                                        <th>Requested Module</th>
                                        <th>Shared Resource Context</th>
                                        <th>Requested By</th>
                                        <th>Status</th>
                                        <th style={{ textAlign: 'right' }}>Actions</th>
                                    </tr>
                                </thead>
                                <tbody>
                                    {loadingRequests ? (
                                        <tr>
                                            <td colSpan={6}>
                                                <div className="do-empty am-loading-cell">
                                                    <div className="ap-spinner" />
                                                    <span>Loading Permission Requests…</span>
                                                </div>
                                            </td>
                                        </tr>
                                    ) : displayedRequests.length === 0 ? (
                                        <tr>
                                            <td colSpan={6}>
                                                <div className="do-empty am-empty-cell">
                                                    <Inbox size={32} color="var(--do-accent-deep)" style={{ opacity: 0.6 }} />
                                                    <strong>
                                                        {requestFilter === 'pending' ? 'No Pending Permission Requests' : 'No Processed Requests Yet'}
                                                    </strong>
                                                </div>
                                            </td>
                                        </tr>
                                    ) : (
                                        displayedRequests.map((req) => {
                                            const isBusy = processingRequestId === req.id;
                                            const pkgTitle = req.resourceTitle || req.containerTitle;
                                            const pkgRole = req.requestedAccessRole || req.requestedRole;
                                            const isDeclined = req.status === 'declined' || req.status === 'rejected';
                                            const rowTone = req.status === 'pending' ? 'do-t-warn' : req.status === 'approved' ? 'do-t-ok' : 'do-t-crit';
                                            const initial = (req.targetUserName || 'U').charAt(0).toUpperCase();

                                            return (
                                                <tr key={req.id} className={`do-reg-row ${rowTone}`}>
                                                    <td>
                                                        <div className="do-reg-learner">
                                                            <span className="do-reg-avatar">{initial}</span>
                                                            <div className="do-reg-learner__meta">
                                                                <strong>{req.targetUserName}</strong>
                                                                <span>
                                                                    {req.targetUserEmail || (req.targetUserRole ? `Role: ${req.targetUserRole.replace('_', ' ')}` : 'Staff Member')}
                                                                </span>
                                                            </div>
                                                        </div>
                                                    </td>

                                                    <td>
                                                        <div className="do-cell-stack">
                                                            <span className="do-status do-t-info" style={{ width: 'fit-content' }}>
                                                                <Shield size={11} />
                                                                {req.requestedModule === 'content' ? 'Content Studio' : req.requestedModule}
                                                            </span>
                                                            {pkgRole && (
                                                                <span className="do-cell-stack__sub">
                                                                    Role: <strong style={{ textTransform: 'uppercase', color: 'var(--do-ink)' }}>{pkgRole.replace('_', ' ')}</strong>
                                                                </span>
                                                            )}
                                                        </div>
                                                    </td>

                                                    <td>
                                                        {pkgTitle ? (
                                                            <div className="do-cell-stack">
                                                                <span className="do-cell-stack__main" style={{ overflow: 'hidden', textOverflow: 'ellipsis' }}>
                                                                    {pkgTitle}
                                                                </span>
                                                                <span className="do-cell-stack__sub">Content Package Share</span>
                                                            </div>
                                                        ) : (
                                                            <span className="do-cell-stack__sub">Direct Module Request</span>
                                                        )}
                                                    </td>

                                                    <td>
                                                        <span className="do-cell-stack__main">{req.requestedByName || 'Facilitator'}</span>
                                                    </td>

                                                    <td>
                                                        {req.status === 'pending' && (
                                                            <span className="do-status do-t-warn">
                                                                <Clock size={11} /> Pending
                                                            </span>
                                                        )}
                                                        {req.status === 'approved' && (
                                                            <div className="do-cell-stack">
                                                                <span className="do-status do-t-ok" style={{ width: 'fit-content' }}>
                                                                    <CheckCircle2 size={11} /> Approved
                                                                </span>
                                                                {req.reviewedByName && <span className="do-cell-stack__sub">by {req.reviewedByName}</span>}
                                                            </div>
                                                        )}
                                                        {isDeclined && (
                                                            <div className="do-cell-stack">
                                                                <span className="do-status do-t-crit" style={{ width: 'fit-content' }}>
                                                                    <XCircle size={11} /> Declined
                                                                </span>
                                                                {req.reviewedByName && <span className="do-cell-stack__sub">by {req.reviewedByName}</span>}
                                                            </div>
                                                        )}
                                                    </td>

                                                    <td style={{ textAlign: 'right' }}>
                                                        {req.status === 'pending' ? (
                                                            <div className="do-act-row">
                                                                <button
                                                                    type="button"
                                                                    disabled={isBusy}
                                                                    onClick={() => handleApproveRequest(req)}
                                                                    className="am-icon-btn am-icon-btn--ok"
                                                                    title="Approve & Grant Access"
                                                                >
                                                                    {isBusy ? <Loader2 size={12} className="am-spin" /> : <Check size={12} />} Approve
                                                                </button>
                                                                <button
                                                                    type="button"
                                                                    disabled={isBusy}
                                                                    onClick={() => handleDeclineRequest(req)}
                                                                    className="am-icon-btn am-icon-btn--crit"
                                                                    title="Decline Request"
                                                                >
                                                                    <X size={12} /> Decline
                                                                </button>
                                                            </div>
                                                        ) : (
                                                            <span className="do-chip">Processed</span>
                                                        )}
                                                    </td>
                                                </tr>
                                            );
                                        })
                                    )}
                                </tbody>
                            </table>
                        </div>
                    </div>
                </section>
            ) : (
                <section className="do-section">
                    <div className="do-panel do-panel--sticky-table">
                        <div className="do-panel__head">
                            <h3>
                                <ShieldCheck size={16} />
                                {showEducators ? 'Administrators, Auditors & Educators' : 'Administrators & Compliance Auditors'}
                            </h3>
                            <span className="do-chip">{filteredAdmins.length} Account{filteredAdmins.length !== 1 ? 's' : ''}</span>
                        </div>

                        <div className="do-table-scroll">
                            <table className="mlab-table do-table--fixed" style={{ minHeight: '600px' }}>
                                <colgroup>
                                    <col style={{ width: '23%' }} />
                                    <col style={{ width: '17%' }} />
                                    <col style={{ width: '17%' }} />
                                    <col style={{ width: '23%' }} />
                                    <col style={{ width: '20%' }} />
                                </colgroup>
                                <thead>
                                    <tr>
                                        <th>User & Contact</th>
                                        <th>Security Level / Status</th>
                                        <th>Practitioner Rights</th>
                                        <th>Granular Privileges / Scope</th>
                                        <th style={{ textAlign: 'right' }}>Actions</th>
                                    </tr>
                                </thead>
                                <tbody>
                                    {fetching ? (
                                        <tr>
                                            <td colSpan={5}>
                                                <div className="do-empty am-loading-cell">
                                                    <div className="ap-spinner" />
                                                    <span>Loading Accounts…</span>
                                                </div>
                                            </td>
                                        </tr>
                                    ) : filteredAdmins.length === 0 ? (
                                        <tr>
                                            <td colSpan={5}>
                                                <div className="do-empty am-empty-cell">
                                                    <Shield size={32} color="var(--do-accent-deep)" style={{ opacity: 0.6 }} />
                                                    <strong>No Accounts Found</strong>
                                                </div>
                                            </td>
                                        </tr>
                                    ) : (
                                        filteredAdmins.map(admin => {
                                            const roleLower = String(admin.role || '').toLowerCase();
                                            const isSuspended = admin.isMarkingSuspended === true;
                                            const hasAssessor = (admin.canMarkAssessments || admin.secondaryRoles?.includes('assessor') || roleLower === 'assessor') && !isSuspended;
                                            const hasFacilitator = admin.canFacilitateCohorts || admin.secondaryRoles?.includes('facilitator') || ['facilitator', 'assistant_facilitator', 'support_facilitator'].includes(roleLower);
                                            const hasMentor = admin.isMentor || admin.canVerifyLogbooks || admin.secondaryRoles?.includes('mentor') || roleLower === 'mentor';
                                            const isAuditor = roleLower === 'seta_verifier' || roleLower === 'qcto_auditor';
                                            const isEducator = EDUCATOR_ROLES.has(roleLower) && !admin.isSuperAdmin;

                                            const rowTone = admin.isSuperAdmin
                                                ? 'do-t-crit'
                                                : roleLower === 'qcto_auditor'
                                                    ? 'do-t-ok'
                                                    : isEducator
                                                        ? 'do-t-violet'
                                                        : 'do-t-info';

                                            const initial = (admin.fullName || 'U').charAt(0).toUpperCase();
                                            const grantInfo = isAuditor ? getAuditorGrantStatus(admin.email) : null;

                                            return (
                                                <tr key={admin.id} className={`do-reg-row ${rowTone}`}>
                                                    <td>
                                                        <div className="do-reg-learner">
                                                            <span className="do-reg-avatar">{initial}</span>
                                                            <div className="do-reg-learner__meta">
                                                                <strong>{admin.fullName}</strong>
                                                                <span>{admin.email}</span>
                                                            </div>
                                                        </div>
                                                    </td>

                                                    <td>
                                                        <div className="am-badge-stack">
                                                            {admin.isSuperAdmin ? (
                                                                <span className="do-status do-t-crit">
                                                                    <Shield size={11} /> Super Admin
                                                                </span>
                                                            ) : roleLower === 'seta_verifier' ? (
                                                                <span className="do-status do-t-info">
                                                                    <Eye size={11} /> SETA Verifier
                                                                </span>
                                                            ) : roleLower === 'qcto_auditor' ? (
                                                                <span className="do-status do-t-ok">
                                                                    <Award size={11} /> QCTO Assurer
                                                                </span>
                                                            ) : isEducator ? (
                                                                <span className="do-status do-t-violet">
                                                                    <GraduationCap size={11} /> {EDUCATOR_ROLE_LABELS[roleLower] || admin.role}
                                                                </span>
                                                            ) : (
                                                                <span className="do-status do-t-info">
                                                                    <ShieldCheck size={11} /> {roleLower === 'assistant_admin' ? 'Assistant Admin' : 'Primary Admin'}
                                                                </span>
                                                            )}

                                                            {grantInfo && (
                                                                <div className="am-badge-row">
                                                                    {grantInfo.status === 'active' && (
                                                                        <span className="do-status do-t-ok">
                                                                            <i className="do-dot" /> {grantInfo.label}
                                                                        </span>
                                                                    )}
                                                                    {grantInfo.status === 'expired' && (
                                                                        <span className="do-status do-t-crit">
                                                                            <AlertTriangle size={10} /> Expired
                                                                        </span>
                                                                    )}
                                                                    {grantInfo.status === 'none' && (
                                                                        <span className="do-status do-t-neutral">
                                                                            <Clock size={10} /> Link Pending
                                                                        </span>
                                                                    )}
                                                                    {grantInfo.isExtended && (
                                                                        <span className="do-status do-t-warn">
                                                                            <RotateCcw size={10} /> Extended ({grantInfo.grantCount - 1}x)
                                                                        </span>
                                                                    )}
                                                                </div>
                                                            )}
                                                        </div>
                                                    </td>

                                                    <td>
                                                        <div className="am-badge-stack">
                                                            {isSuspended && (
                                                                <span className="do-status do-t-crit">
                                                                    <AlertTriangle size={10} /> Marking Suspended
                                                                </span>
                                                            )}
                                                            {hasAssessor && (
                                                                <span className="do-status do-t-info">
                                                                    <PenTool size={10} /> Marking Rights
                                                                </span>
                                                            )}
                                                            {hasFacilitator && (
                                                                <span className="do-status do-t-ok">
                                                                    <GraduationCap size={10} /> Facilitator Rights
                                                                </span>
                                                            )}
                                                            {hasMentor && (
                                                                <span className="do-status do-t-violet">
                                                                    <Briefcase size={10} /> Mentor Rights
                                                                </span>
                                                            )}
                                                            {!isSuspended && !hasAssessor && !hasFacilitator && !hasMentor && (
                                                                <span className="do-cell-stack__sub">
                                                                    {isAuditor ? 'External Auditor' : 'Admin Only'}
                                                                </span>
                                                            )}
                                                        </div>
                                                    </td>

                                                    <td>
                                                        <div className="am-priv-text" title={formatPrivileges(admin)}>
                                                            {formatPrivileges(admin)}
                                                        </div>
                                                    </td>

                                                    <td style={{ textAlign: 'right' }}>
                                                        <div className={isAuditor ? 'do-act-grid' : 'do-act-row'}>
                                                            <button
                                                                type="button"
                                                                onClick={() => handleOpenEdit(admin)}
                                                                className="am-icon-btn am-icon-btn--info"
                                                            >
                                                                <PenTool size={11} /> Edit
                                                            </button>

                                                            {isAuditor && (
                                                                <button
                                                                    type="button"
                                                                    onClick={() => handleCopyLink(admin)}
                                                                    className="am-icon-btn am-icon-btn--violet"
                                                                    title="Copy Magic Link to Clipboard"
                                                                >
                                                                    <Copy size={11} /> Copy Link
                                                                </button>
                                                            )}

                                                            {isAuditor && (
                                                                <button
                                                                    type="button"
                                                                    onClick={() => {
                                                                        setExtendingAuditor(admin);
                                                                        setExtendMode('same_link');
                                                                        setExtendDurationMinutes(120);
                                                                    }}
                                                                    className="am-icon-btn am-icon-btn--warn"
                                                                >
                                                                    <Clock size={11} /> Extend
                                                                </button>
                                                            )}

                                                            {!isEducator && (
                                                                <button
                                                                    type="button"
                                                                    onClick={() => handleResendEmail(admin)}
                                                                    disabled={isResending === admin.id}
                                                                    className="am-icon-btn am-icon-btn--ok"
                                                                >
                                                                    {isResending === admin.id
                                                                        ? <Loader2 size={11} className="am-spin" />
                                                                        : <Mail size={11} />}
                                                                    Resend
                                                                </button>
                                                            )}
                                                        </div>
                                                    </td>
                                                </tr>
                                            );
                                        })
                                    )}
                                </tbody>
                            </table>
                        </div>
                    </div>
                </section>
            )}

            {/* ── DUAL-MODE MODAL: EXTEND ACCESS DURATION FOR AUDITOR (FROSTED DO-MODAL) ── */}
            {extendingAuditor && createPortal(
                <div className="do-page do-modal-overlay" onClick={() => setExtendingAuditor(null)}>
                    <div className="do-modal do-t-warn am-modal--md" onClick={e => e.stopPropagation()}>
                        <div className="do-modal__head">
                            <span className="do-card__icon do-t-warn"><Clock size={18} /></span>
                            <div className="do-modal__titles">
                                <h2>Extend Inspection Access Window</h2>
                                <p>Push the active audit token forward or issue a fresh magic link email.</p>
                            </div>
                            <button
                                type="button"
                                className="do-modal__close"
                                onClick={() => setExtendingAuditor(null)}
                                aria-label="Close modal"
                            >
                                <X size={16} />
                            </button>
                        </div>

                        <div className="do-modal__body">
                            <div className="do-modal__subject">
                                <span>Target Auditor</span>
                                <strong>{extendingAuditor.fullName}</strong>
                                <div className="do-modal__hint">{extendingAuditor.email}</div>
                            </div>

                            <div className="do-modal__field">
                                <label>Extension Method <em>*</em></label>
                                <div className="am-radio-stack">
                                    <label className={`am-radio-card ${extendMode === 'same_link' ? 'is-selected do-t-warn' : ''}`}>
                                        <input
                                            type="radio"
                                            name="extendMode"
                                            value="same_link"
                                            checked={extendMode === 'same_link'}
                                            onChange={() => setExtendMode('same_link')}
                                        />
                                        <div>
                                            <strong>
                                                <Link2 size={14} color="#b45309" /> Extend Existing Link (Instant — No New Email)
                                            </strong>
                                            <span>
                                                Pushes expiry time forward on the active token. Auditor simply hits refresh on their current screen.
                                            </span>
                                        </div>
                                    </label>

                                    <label className={`am-radio-card ${extendMode === 'new_link' ? 'is-selected do-t-ok' : ''}`}>
                                        <input
                                            type="radio"
                                            name="extendMode"
                                            value="new_link"
                                            checked={extendMode === 'new_link'}
                                            onChange={() => setExtendMode('new_link')}
                                        />
                                        <div>
                                            <strong>
                                                <Send size={14} color="var(--do-accent-deep)" /> Issue & Email New Magic Link
                                            </strong>
                                            <span>
                                                Generates a brand-new access token grant and dispatches a fresh Mailgun email.
                                            </span>
                                        </div>
                                    </label>
                                </div>
                            </div>

                            <div className="do-modal__field">
                                <label>Additional / Refreshed Time Window <em>*</em></label>
                                <select
                                    value={extendDurationMinutes}
                                    onChange={e => setExtendDurationMinutes(Number(e.target.value))}
                                >
                                    <option value={30}>+ 30 Minutes (Quick Spot-Check Extension)</option>
                                    <option value={60}>+ 1 Hour Extension</option>
                                    <option value={120}>+ 2 Hours Extension</option>
                                    <option value={180}>+ 3 Hours Extension</option>
                                    <option value={240}>+ 4 Hours (Half-Day Audit)</option>
                                    <option value={360}>+ 6 Hours (Full-Day Verification Visit)</option>
                                </select>
                            </div>
                        </div>

                        <div className="do-modal__foot" style={{ justifyContent: 'space-between' }}>
                            <button
                                type="button"
                                className="am-btn am-btn--ghost"
                                onClick={() => setExtendingAuditor(null)}
                            >
                                Cancel
                            </button>
                            <button
                                type="button"
                                className={`am-btn ${extendMode === 'same_link' ? 'am-btn--warn' : 'am-btn--primary'}`}
                                onClick={handleConfirmExtendSession}
                                disabled={isExtending}
                            >
                                {isExtending ? (
                                    <><Loader2 size={14} className="am-spin" /> Updating Access…</>
                                ) : extendMode === 'same_link' ? (
                                    <><Clock size={14} /> Extend Current Session Instantly</>
                                ) : (
                                    <><Send size={14} /> Issue & Dispatch New Link</>
                                )}
                            </button>
                        </div>
                    </div>
                </div>,
                document.body
            )}

            {/* ── PROVISION / EDIT MODAL (FROSTED DO-MODAL) ── */}
            {showModal && createPortal(
                <div className="do-page do-modal-overlay" onClick={() => setShowModal(false)}>
                    <div className="do-modal am-modal--lg" onClick={(e) => e.stopPropagation()}>
                        <div className="do-modal__head">
                            <span className="do-card__icon do-t-info"><UserPlus size={18} /></span>
                            <div className="do-modal__titles">
                                <h2>{editingAdminId ? 'Edit Access Rights' : 'Provision Platform Account'}</h2>
                                <p>Configure role tier, scoped cohort access, practitioner capabilities and module privileges.</p>
                            </div>
                            <button
                                className="do-modal__close"
                                type="button"
                                onClick={() => setShowModal(false)}
                                disabled={loading}
                                aria-label="Close modal"
                            >
                                <X size={16} />
                            </button>
                        </div>

                        <form onSubmit={handleSaveAdmin} className="am-modal-form">
                            <div className="do-modal__body am-modal-scroll">

                                {/* Section 1: Account Details */}
                                <div className="am-form-section">
                                    <div className="am-form-section__head">
                                        <User size={13} /> Account Details
                                    </div>
                                    <div className="am-form-grid">
                                        <div className="do-modal__field">
                                            <label>Full Legal Name <em>*</em></label>
                                            <input
                                                className="am-input"
                                                type="text"
                                                required
                                                value={fullName}
                                                onChange={(e) => setFullName(e.target.value)}
                                                placeholder="e.g. Jane Doe"
                                            />
                                        </div>

                                        <div className="do-modal__field">
                                            <label>Email Address <em>*</em></label>
                                            <input
                                                className="am-input"
                                                type="email"
                                                required
                                                value={email}
                                                onChange={(e) => setEmail(e.target.value)}
                                                placeholder={
                                                    adminType === 'seta_verifier' || adminType === 'qcto_auditor'
                                                        ? 'e.g. inspector@qcto.org.za or auditor@gmail.com'
                                                        : 'e.g. name@mlab.co.za'
                                                }
                                                disabled={!!editingAdminId}
                                            />
                                            {adminType !== 'seta_verifier' && adminType !== 'qcto_auditor' && !isEditingOrCreatingEducator && (
                                                <span className="do-modal__hint">
                                                    Internal admin accounts require an official @mlab.co.za email domain.
                                                </span>
                                            )}
                                        </div>
                                    </div>
                                </div>

                                {/* Section 2: Role & Permission Tier */}
                                <div className="am-form-section">
                                    <div className="am-form-section__head">
                                        <Shield size={13} /> Role & Permission Tier
                                    </div>
                                    <div className="do-modal__field">
                                        <label>Account Role Level</label>
                                        <select
                                            value={adminType}
                                            onChange={(e) => setAdminType(e.target.value as AccountRoleType)}
                                            disabled={Boolean(editingAdminId && isEditingOrCreatingEducator)}
                                        >
                                            <option value="admin">Primary Administrator (@mlab.co.za strictly required)</option>
                                            <option value="assistant_admin">Assistant Admin (@mlab.co.za strictly required)</option>
                                            <option value="seta_verifier">SETA Verifier (External - Any Domain Allowed)</option>
                                            <option value="qcto_auditor">QCTO Quality Assurer (External - Any Domain Allowed)</option>
                                            {isEditingOrCreatingEducator && (
                                                <>
                                                    <option value="facilitator">Primary Facilitator (Educator)</option>
                                                    <option value="assistant_facilitator">Assistant Facilitator (Educator)</option>
                                                    <option value="support_facilitator">Support Facilitator (Educator)</option>
                                                    <option value="assessor">Assessor (Educator)</option>
                                                    <option value="moderator">Moderator (Educator)</option>
                                                    <option value="mentor">Mentor (Workplace)</option>
                                                </>
                                            )}
                                        </select>
                                    </div>
                                </div>

                                {/* Section 3: Scoped Cohort Access (Auditors) */}
                                {(adminType === 'seta_verifier' || adminType === 'qcto_auditor') && (
                                    <div className="am-form-section">
                                        <div className="am-form-section__head">
                                            <CheckSquare size={13} /> Scoped Cohort Access
                                        </div>
                                        <div className="am-subbox am-subbox--info">
                                            <p className="am-subbox__desc">
                                                Select the specific cohort(s) this auditor is authorized to inspect. Leaving all unselected grants access to all cohorts.
                                            </p>

                                            {allowedCohortIds.length > 0 && (
                                                <div className="am-tag-row">
                                                    {allowedCohortIds.map(cId => {
                                                        const cohortObj = storeCohorts?.find((c: any) => c.id === cId);
                                                        return (
                                                            <span key={cId} className="do-chip am-tag-chip">
                                                                {cohortObj?.name || cId}
                                                                <button
                                                                    type="button"
                                                                    className="am-tag-chip__x"
                                                                    onClick={(e) => removeCohortScope(cId, e)}
                                                                    aria-label={`Remove ${cohortObj?.name || cId}`}
                                                                >
                                                                    <X size={12} />
                                                                </button>
                                                            </span>
                                                        );
                                                    })}
                                                </div>
                                            )}

                                            <div ref={cohortDropdownRef} className="am-cohort-picker">
                                                <button
                                                    type="button"
                                                    onClick={() => setIsCohortDropdownOpen(!isCohortDropdownOpen)}
                                                    className="am-input am-select-trigger"
                                                >
                                                    <span>
                                                        {allowedCohortIds.length === 0
                                                            ? 'Click to select / search cohorts...'
                                                            : `${allowedCohortIds.length} Cohort${allowedCohortIds.length === 1 ? '' : 's'} Selected`}
                                                    </span>
                                                    {isCohortDropdownOpen ? <ChevronUp size={15} /> : <ChevronDown size={15} />}
                                                </button>

                                                {isCohortDropdownOpen && (
                                                    <div className="do-map-dropdown__menu am-dropdown-menu">
                                                        <div className="do-map-dropdown__search">
                                                            <Search size={14} />
                                                            <input
                                                                type="text"
                                                                placeholder="Search cohorts by name..."
                                                                value={cohortSearchQuery}
                                                                onChange={(e) => setCohortSearchQuery(e.target.value)}
                                                                onClick={(e) => e.stopPropagation()}
                                                            />
                                                            {cohortSearchQuery && (
                                                                <button
                                                                    type="button"
                                                                    className="am-clear-inline"
                                                                    onClick={(e) => { e.stopPropagation(); setCohortSearchQuery(''); }}
                                                                >
                                                                    <X size={12} />
                                                                </button>
                                                            )}
                                                        </div>

                                                        <div className="do-map-dropdown__list">
                                                            {searchedCohorts.length === 0 ? (
                                                                <div className="do-map-dropdown__empty">
                                                                    No cohorts match “{cohortSearchQuery}”
                                                                </div>
                                                            ) : (
                                                                searchedCohorts.map((c: any) => {
                                                                    const isSelected = allowedCohortIds.includes(c.id);
                                                                    return (
                                                                        <div
                                                                            key={c.id}
                                                                            onClick={(e) => { e.stopPropagation(); toggleCohortScope(c.id); }}
                                                                            className={`do-map-dropdown__item am-cohort-opt ${isSelected ? 'is-selected' : ''}`}
                                                                        >
                                                                            <span>{c.name}</span>
                                                                            {isSelected && <Check size={14} />}
                                                                        </div>
                                                                    );
                                                                })
                                                            )}
                                                        </div>
                                                    </div>
                                                )}
                                            </div>
                                        </div>
                                    </div>
                                )}

                                {/* Section 4: Super Admin Level */}
                                {adminType === 'admin' && (
                                    <div className="am-form-section">
                                        <div className="am-form-section__head">
                                            <Shield size={13} /> Security Level
                                        </div>
                                        <label className={`am-subbox am-check-row ${isSuperAdmin ? 'am-subbox--crit' : 'am-subbox--info'}`}>
                                            <input
                                                type="checkbox"
                                                checked={isSuperAdmin}
                                                onChange={(e) => setIsSuperAdmin(e.target.checked)}
                                            />
                                            <div>
                                                <strong style={{ color: isSuperAdmin ? '#b91c1c' : 'var(--do-ink)' }}>
                                                    Grant Super Admin Access
                                                </strong>
                                                <span>
                                                    Unrestricted access to all platform modules, security policies and audit logs.
                                                </span>
                                            </div>
                                        </label>
                                    </div>
                                )}

                                {/* Section 5: Practitioner Capabilities */}
                                {(adminType === 'admin' || adminType === 'assistant_admin' || isEditingOrCreatingEducator) && (
                                    <div className="am-form-section">
                                        <div className="am-form-section__head">
                                            <PenTool size={13} /> Practitioner Capabilities
                                        </div>
                                        <div className="am-check-grid">
                                            <label className={`am-check-tile ${grantAssessorRights ? 'is-checked do-t-info' : ''} ${isMarkingSuspended ? 'is-disabled' : ''}`}>
                                                <input
                                                    type="checkbox"
                                                    checked={grantAssessorRights}
                                                    disabled={isMarkingSuspended}
                                                    onChange={(e) => setGrantAssessorRights(e.target.checked)}
                                                />
                                                <div>
                                                    <strong>Grant Assessor & Marking Rights</strong>
                                                    <span>{isMarkingSuspended ? 'Marking rights currently suspended' : 'Grade learner submissions & competency rubrics'}</span>
                                                </div>
                                            </label>

                                            <label className={`am-check-tile ${grantFacilitatorRights ? 'is-checked do-t-ok' : ''}`}>
                                                <input
                                                    type="checkbox"
                                                    checked={grantFacilitatorRights}
                                                    onChange={(e) => setGrantFacilitatorRights(e.target.checked)}
                                                />
                                                <div>
                                                    <strong>Grant Facilitator & Educator Rights</strong>
                                                    <span>Deliver classes, manage attendance & author content</span>
                                                </div>
                                            </label>

                                            <label className={`am-check-tile ${grantMentorRights ? 'is-checked do-t-violet' : ''}`}>
                                                <input
                                                    type="checkbox"
                                                    checked={grantMentorRights}
                                                    onChange={(e) => setGrantMentorRights(e.target.checked)}
                                                />
                                                <div>
                                                    <strong>Grant Mentor & Logbook Rights</strong>
                                                    <span>Verify workplace logbooks & host-employer records</span>
                                                </div>
                                            </label>
                                        </div>
                                    </div>
                                )}

                                {/* Section 6: Granular Privileges */}
                                {(adminType === 'admin' || adminType === 'assistant_admin' || isEditingOrCreatingEducator) && (
                                    <div
                                        className={`am-form-section ${isSuperAdmin && adminType === 'admin' ? 'is-muted' : ''}`}
                                    >
                                        <div className="am-form-section__head">
                                            <Layers size={13} /> Granular Module Privileges
                                        </div>
                                        <div className="am-check-grid">
                                            {PRIVILEGE_OPTIONS.map(priv => {
                                                const checked = privileges[priv.key as keyof typeof privileges];
                                                return (
                                                    <label
                                                        key={priv.key}
                                                        className={`am-check-tile ${checked ? 'is-checked do-t-ok' : ''}`}
                                                    >
                                                        <input
                                                            type="checkbox"
                                                            checked={checked}
                                                            onChange={() => togglePrivilege(priv.key as keyof typeof privileges)}
                                                        />
                                                        <div>
                                                            <strong>{priv.title}</strong>
                                                            <span>{priv.desc}</span>
                                                        </div>
                                                    </label>
                                                );
                                            })}
                                        </div>
                                    </div>
                                )}
                            </div>

                            <div className="do-modal__foot" style={{ justifyContent: 'space-between' }}>
                                <button
                                    type="button"
                                    className="am-btn am-btn--ghost"
                                    onClick={() => setShowModal(false)}
                                    disabled={loading}
                                >
                                    Cancel
                                </button>
                                <button
                                    type="submit"
                                    className="am-btn am-btn--primary"
                                    disabled={loading || !email.trim() || !fullName.trim()}
                                >
                                    {loading ? (
                                        <><Loader2 size={14} className="am-spin" /> Saving…</>
                                    ) : (
                                        <><ShieldCheck size={14} /> {editingAdminId ? 'Save Changes' : 'Authorize Account'}</>
                                    )}
                                </button>
                            </div>
                        </form>
                    </div>
                </div>,
                document.body
            )}
        </div>
    );
};



// // src/pages/AdminDashboard/AccessManager/AccessManager.tsx

// import React, { useState, useEffect, useMemo, useRef } from 'react';
// import { createPortal } from 'react-dom';
// import {
//     UserPlus, Search, Shield, ShieldCheck, User,
//     Loader2, X, Layers, PenTool, GraduationCap, AlertTriangle, Briefcase, Eye, Award, CheckSquare,
//     ChevronDown, ChevronUp, Check, Mail, Clock, RotateCcw, Link2, Send, Copy, Inbox, CheckCircle2, XCircle, Users
// } from 'lucide-react';
// import { getFunctions, httpsCallable } from 'firebase/functions';
// import {
//     collection, query, where, getDocs, doc, updateDoc, serverTimestamp,
//     onSnapshot, writeBatch, arrayUnion, deleteField
// } from 'firebase/firestore';
// import { db } from '../../../lib/firebase';
// import { useToast } from '../../../components/common/Toast/Toast';
// import { useStore } from '../../../store/useStore';
// import '../../../components/views/StaffView/StaffView.css';
// import '../../../components/admin/LearnerFormModal/LearnerFormModal.css';

// const PRIVILEGE_OPTIONS = [
//     { key: 'directory', title: 'Master Directory', desc: 'View and manage the global directory of all platform users.' },
//     { key: 'learners', title: 'Course Enrollments', desc: 'Manage learner applications, enrollments, and academic records.' },
//     { key: 'staff', title: 'Staff Management', desc: 'Provision and manage facilitators, assessors, and moderators.' },
//     { key: 'attendance', title: 'Attendance Hub', desc: 'Monitor campus check-ins and workplace logbook entries.' },
//     { key: 'workplaces', title: 'Workplaces & Employers', desc: 'Manage employer profiles, host SMEs, and logbook governance.' },
//     { key: 'qualifications', title: 'Qualifications Builder', desc: 'Create and modify qualification templates and modules.' },
//     { key: 'content', title: 'Content Studio', desc: 'Author learning units, video lessons, and interactive checks.' },
//     { key: 'assessments', title: 'Assessment Engine', desc: 'Manage rubrics, moderation queues, and grading rules.' },
//     { key: 'cohorts', title: 'Cohort Management', desc: 'Manage classes, assign educators, and oversee tracking.' },
//     { key: 'community', title: 'Cohort Community', desc: 'Access and moderate cohort community discussion channels.' },
//     { key: 'ecosystem', title: 'Ecosystem & Events', desc: 'Manage external ecosystem events, sponsors, and campaigns.' },
//     { key: 'studio', title: 'Certificate Studio', desc: 'Design templates and issue official certificates.' },
//     { key: 'settings', title: 'System Settings', desc: 'Modify global platform configurations and API integrations.' }
// ] as const;

// type AccountRoleType =
//     | 'admin'
//     | 'assistant_admin'
//     | 'seta_verifier'
//     | 'qcto_auditor'
//     | 'facilitator'
//     | 'assistant_facilitator'
//     | 'support_facilitator'
//     | 'assessor'
//     | 'moderator'
//     | 'mentor';

// const EDUCATOR_ROLES = new Set([
//     'facilitator',
//     'assistant_facilitator',
//     'support_facilitator',
//     'assessor',
//     'moderator',
//     'mentor'
// ]);

// const EDUCATOR_ROLE_LABELS: Record<string, string> = {
//     facilitator: 'Facilitator',
//     assistant_facilitator: 'Assistant Facilitator',
//     support_facilitator: 'Support Facilitator',
//     assessor: 'Assessor',
//     moderator: 'Moderator',
//     mentor: 'Mentor'
// };

// export interface PermissionRequestItem {
//     id: string;
//     type: 'module_access_and_share' | 'module_access';
//     requestedModule: string;
//     targetUserId?: string;
//     targetUserUid?: string;
//     targetUserName: string;
//     targetUserEmail?: string;
//     targetUserRole?: string;
//     resourceType?: 'content_container';
//     resourceId?: string;
//     containerId?: string;
//     resourceTitle?: string;
//     containerTitle?: string;
//     requestedAccessRole?: 'co_author' | 'editor' | 'viewer';
//     requestedRole?: 'co_author' | 'editor' | 'viewer';
//     requestedBy?: string;
//     requestedByUid?: string;
//     requestedByName: string;
//     requestedByEmail?: string;
//     status: 'pending' | 'approved' | 'declined' | 'rejected';
//     reviewedBy?: string;
//     reviewedByName?: string;
//     rejectionReason?: string;
//     createdAt?: any;
//     reviewedAt?: any;
// }

// let adminCache: any[] | null = null;

// export const AccessManager: React.FC = () => {
//     const toast = useToast();
//     const { cohorts: storeCohorts, fetchCohorts, user: currentUser, fetchStaff } = useStore() as any;

//     const [activeSubTab, setActiveSubTab] = useState<'accounts' | 'requests'>('accounts');
//     const [showEducators, setShowEducators] = useState(false);

//     const [permissionRequests, setPermissionRequests] = useState<PermissionRequestItem[]>([]);
//     const [loadingRequests, setLoadingRequests] = useState(true);
//     const [requestFilter, setRequestFilter] = useState<'pending' | 'processed'>('pending');
//     const [processingRequestId, setProcessingRequestId] = useState<string | null>(null);

//     const [admins, setAdmins] = useState<any[]>(adminCache || []);
//     const [grantsMap, setGrantsMap] = useState<Record<string, any[]>>({});
//     const [searchTerm, setSearchTerm] = useState('');
//     const [showModal, setShowModal] = useState(false);
//     const [fetching, setFetching] = useState(!adminCache);
//     const [isResending, setIsResending] = useState<string | null>(null);

//     // DUAL-MODE EXTEND ACCESS MODAL STATE
//     const [extendingAuditor, setExtendingAuditor] = useState<any | null>(null);
//     const [extendMode, setExtendMode] = useState<'same_link' | 'new_link'>('same_link');
//     const [extendDurationMinutes, setExtendDurationMinutes] = useState<number>(120);
//     const [isExtending, setIsExtending] = useState(false);

//     const [editingAdminId, setEditingAdminId] = useState<string | null>(null);
//     const [fullName, setFullName] = useState('');
//     const [email, setEmail] = useState('');
//     const [adminType, setAdminType] = useState<AccountRoleType>('admin');
//     const [isSuperAdmin, setIsSuperAdmin] = useState(false);

//     // Practitioner Capabilities
//     const [grantAssessorRights, setGrantAssessorRights] = useState(false);
//     const [grantFacilitatorRights, setGrantFacilitatorRights] = useState(false);
//     const [grantMentorRights, setGrantMentorRights] = useState(false);

//     // AUDITOR SCOPED COHORTS STATE & SEARCH DROPDOWN CONTROL
//     const [allowedCohortIds, setAllowedCohortIds] = useState<string[]>([]);
//     const [cohortSearchQuery, setCohortSearchQuery] = useState('');
//     const [isCohortDropdownOpen, setIsCohortDropdownOpen] = useState(false);
//     const cohortDropdownRef = useRef<HTMLDivElement>(null);

//     // Explicit Marking Suspension
//     const [isMarkingSuspended, setIsMarkingSuspended] = useState(false);

//     const [privileges, setPrivileges] = useState({
//         directory: false, learners: false, staff: false, attendance: false,
//         workplaces: false, qualifications: false, content: false, assessments: false,
//         cohorts: false, community: false, ecosystem: false, studio: false, settings: false
//     });

//     const [loading, setLoading] = useState(false);

//     useEffect(() => {
//         if (!storeCohorts || storeCohorts.length === 0) {
//             fetchCohorts();
//         }
//     }, []);

//     // Live listener for Permission Requests
//     useEffect(() => {
//         setLoadingRequests(true);
//         const unsub = onSnapshot(collection(db, 'permission_requests'), (snap) => {
//             const items = snap.docs.map(d => ({ id: d.id, ...d.data() } as PermissionRequestItem));
//             items.sort((a, b) => {
//                 const tA = a.createdAt?.toMillis ? a.createdAt.toMillis() : new Date(a.createdAt || 0).getTime();
//                 const tB = b.createdAt?.toMillis ? b.createdAt.toMillis() : new Date(b.createdAt || 0).getTime();
//                 return tB - tA;
//             });
//             setPermissionRequests(items);
//             setLoadingRequests(false);
//         }, (err) => {
//             console.error('Failed to listen to permission_requests:', err);
//             setLoadingRequests(false);
//         });

//         return () => unsub();
//     }, []);

//     useEffect(() => {
//         const handleClickOutside = (event: MouseEvent) => {
//             if (cohortDropdownRef.current && !cohortDropdownRef.current.contains(event.target as Node)) {
//                 setIsCohortDropdownOpen(false);
//             }
//         };
//         document.addEventListener('mousedown', handleClickOutside);
//         return () => document.removeEventListener('mousedown', handleClickOutside);
//     }, []);

//     const fetchAdmins = async (forceRefetch = false) => {
//         if (adminCache && !forceRefetch) return;

//         setFetching(true);
//         try {
//             const q = query(
//                 collection(db, 'users'),
//                 where('role', 'in', [
//                     'admin', 'assistant_admin', 'seta_verifier', 'qcto_auditor',
//                     'facilitator', 'assistant_facilitator', 'support_facilitator',
//                     'assessor', 'moderator', 'mentor'
//                 ])
//             );
//             const snapshot = await getDocs(q);
//             const adminList = snapshot.docs.map(doc => ({ id: doc.id, ...doc.data() }));

//             const grantsQuery = query(collection(db, 'auditor_access_grants'));
//             const grantsSnap = await getDocs(grantsQuery);
//             const gMap: Record<string, any[]> = {};
//             grantsSnap.docs.forEach(gDoc => {
//                 const gData: any = { id: gDoc.id, ...gDoc.data() };
//                 const gEmail = (gData.email || '').toLowerCase().trim();
//                 if (gEmail) {
//                     if (!gMap[gEmail]) gMap[gEmail] = [];
//                     gMap[gEmail].push(gData);
//                 }
//             });

//             adminCache = adminList;
//             setAdmins(adminList);
//             setGrantsMap(gMap);
//         } catch (err) {
//             console.error("Failed to fetch accounts", err);
//             toast.error("Failed to fetch administrator and auditor list.");
//         } finally {
//             setFetching(false);
//         }
//     };

//     useEffect(() => {
//         fetchAdmins();
//     }, []);

//     const educatorCount = useMemo(
//         () => admins.filter(a => EDUCATOR_ROLES.has(String(a.role || '').toLowerCase()) && !a.isSuperAdmin).length,
//         [admins]
//     );

//     const pendingRequestsCount = useMemo(
//         () => permissionRequests.filter(r => r.status === 'pending').length,
//         [permissionRequests]
//     );

//     const displayedRequests = useMemo(() => {
//         return permissionRequests.filter(r => {
//             const matchesStatus = requestFilter === 'pending'
//                 ? r.status === 'pending'
//                 : r.status !== 'pending';
//             if (!matchesStatus) return false;
//             if (!searchTerm.trim()) return true;
//             const q = searchTerm.toLowerCase();
//             return (
//                 r.targetUserName?.toLowerCase().includes(q) ||
//                 r.targetUserEmail?.toLowerCase().includes(q) ||
//                 r.requestedByName?.toLowerCase().includes(q) ||
//                 (r.resourceTitle || r.containerTitle)?.toLowerCase().includes(q)
//             );
//         });
//     }, [permissionRequests, requestFilter, searchTerm]);

//     const handleApproveRequest = async (req: PermissionRequestItem) => {
//         const targetUid = req.targetUserId || req.targetUserUid;
//         if (!targetUid) {
//             toast.error('Invalid request: missing target user ID.');
//             return;
//         }
//         const targetContainerId = req.resourceId || req.containerId;
//         const targetContainerTitle = req.resourceTitle || req.containerTitle;
//         const requesterUid = req.requestedBy || req.requestedByUid;

//         setProcessingRequestId(req.id);
//         try {
//             const batch = writeBatch(db);
//             const reviewerUid = currentUser?.uid || 'admin';
//             const reviewerName = currentUser?.fullName || currentUser?.email || 'Administrator';

//             const userRef = doc(db, 'users', targetUid);
//             const roleLower = String(req.targetUserRole || '').toLowerCase();
//             const needsSecondaryFacilitator =
//                 req.requestedModule === 'content' &&
//                 !['admin', 'super_admin', 'assistant_admin', 'facilitator', 'assistant_facilitator', 'support_facilitator'].includes(roleLower);

//             batch.update(userRef, {
//                 [`privileges.${req.requestedModule}`]: true,
//                 ...(needsSecondaryFacilitator ? { secondaryRoles: arrayUnion('facilitator') } : {}),
//                 updatedAt: serverTimestamp()
//             });

//             if (req.resourceType === 'content_container' && targetContainerId) {
//                 const containerRef = doc(db, 'content_containers', targetContainerId);
//                 batch.update(containerRef, {
//                     collaboratorIds: arrayUnion(targetUid),
//                     [`collaborators.${targetUid}.status`]: 'active',
//                     [`collaborators.${targetUid}.approvedAt`]: new Date().toISOString(),
//                     lastSharedSource: 'permission_approval',
//                     visibility: 'shared',
//                     updatedAt: serverTimestamp()
//                 });
//             }

//             batch.update(doc(db, 'permission_requests', req.id), {
//                 status: 'approved',
//                 reviewedBy: reviewerUid,
//                 reviewedByName: reviewerName,
//                 reviewedAt: serverTimestamp()
//             });

//             const notifRecipientRef = doc(collection(db, 'notifications'));
//             batch.set(notifRecipientRef, {
//                 recipientId: targetUid,
//                 userId: targetUid,
//                 senderId: reviewerUid,
//                 type: 'approval',
//                 title: 'Content Studio Access Approved',
//                 message: targetContainerTitle
//                     ? `You now have Content Studio access and can view "${targetContainerTitle}" shared by ${req.requestedByName}.`
//                     : `Your Content Studio module access has been approved by ${reviewerName}.`,
//                 link: targetContainerId
//                     ? `/facilitator?tab=content&scope=shared&containerId=${targetContainerId}`
//                     : '/facilitator?tab=content',
//                 read: false,
//                 createdAt: serverTimestamp()
//             });

//             if (requesterUid && requesterUid !== targetUid) {
//                 const notifSharerRef = doc(collection(db, 'notifications'));
//                 batch.set(notifSharerRef, {
//                     recipientId: requesterUid,
//                     userId: requesterUid,
//                     senderId: reviewerUid,
//                     type: 'approval',
//                     title: 'Share Request Approved',
//                     message: `${req.targetUserName} was granted Content Studio access and can now view "${targetContainerTitle || 'your package'}".`,
//                     link: '/facilitator?tab=content',
//                     read: false,
//                     createdAt: serverTimestamp()
//                 });
//             }

//             await batch.commit();
//             adminCache = null;
//             await fetchAdmins(true);
//             if (fetchStaff) await fetchStaff(true);
//             toast.success(`Approved Content Studio access & activated share for ${req.targetUserName}.`);
//         } catch (err) {
//             console.error('Failed to approve permission request:', err);
//             toast.error('Failed to approve permission request.');
//         } finally {
//             setProcessingRequestId(null);
//         }
//     };

//     const handleDeclineRequest = async (req: PermissionRequestItem) => {
//         const targetUid = req.targetUserId || req.targetUserUid;
//         const targetContainerId = req.resourceId || req.containerId;
//         const targetContainerTitle = req.resourceTitle || req.containerTitle;
//         const requesterUid = req.requestedBy || req.requestedByUid;

//         setProcessingRequestId(req.id);
//         try {
//             const batch = writeBatch(db);
//             const reviewerUid = currentUser?.uid || 'admin';
//             const reviewerName = currentUser?.fullName || currentUser?.email || 'Administrator';

//             batch.update(doc(db, 'permission_requests', req.id), {
//                 status: 'rejected',
//                 reviewedBy: reviewerUid,
//                 reviewedByName: reviewerName,
//                 reviewedAt: serverTimestamp()
//             });

//             if (req.resourceType === 'content_container' && targetContainerId && targetUid) {
//                 batch.update(doc(db, 'content_containers', targetContainerId), {
//                     [`collaborators.${targetUid}`]: deleteField(),
//                     updatedAt: serverTimestamp()
//                 });
//             }

//             if (requesterUid) {
//                 const notifRef = doc(collection(db, 'notifications'));
//                 batch.set(notifRef, {
//                     recipientId: requesterUid,
//                     userId: requesterUid,
//                     senderId: reviewerUid,
//                     type: 'rejection',
//                     title: 'Content Share Request Declined',
//                     message: `Admin declined granting Content Studio access to ${req.targetUserName} for "${targetContainerTitle || 'your package'}".`,
//                     link: '/facilitator?tab=content',
//                     read: false,
//                     createdAt: serverTimestamp()
//                 });
//             }

//             await batch.commit();
//             toast.info(`Declined request for ${req.targetUserName}.`);
//         } catch (err) {
//             console.error('Failed to decline permission request:', err);
//             toast.error('Failed to decline permission request.');
//         } finally {
//             setProcessingRequestId(null);
//         }
//     };

//     const filteredAdmins = useMemo(() => {
//         return admins.filter(a => {
//             const roleLower = String(a.role || '').toLowerCase();
//             const isEducator = EDUCATOR_ROLES.has(roleLower) && !a.isSuperAdmin;
//             if (!showEducators && isEducator) return false;

//             if (!searchTerm) return true;
//             const q = searchTerm.toLowerCase();
//             return (
//                 a.fullName?.toLowerCase().includes(q) ||
//                 a.email?.toLowerCase().includes(q) ||
//                 roleLower.includes(q)
//             );
//         });
//     }, [admins, showEducators, searchTerm]);

//     const searchedCohorts = useMemo(() => {
//         if (!storeCohorts) return [];
//         if (!cohortSearchQuery.trim()) return storeCohorts;
//         const q = cohortSearchQuery.toLowerCase();
//         return storeCohorts.filter((c: any) => c.name?.toLowerCase().includes(q));
//     }, [storeCohorts, cohortSearchQuery]);

//     const getAuditorGrantStatus = (auditorEmail: string) => {
//         const clean = (auditorEmail || '').toLowerCase().trim();
//         const grantsList = grantsMap[clean] || [];
//         if (grantsList.length === 0) {
//             return { status: 'none', label: 'Link Pending', isExtended: false, grantCount: 0, latestGrant: null };
//         }

//         const sorted = [...grantsList].sort((a, b) => {
//             const timeA = new Date(a.expiresAt || a.createdAt || 0).getTime();
//             const timeB = new Date(b.expiresAt || b.createdAt || 0).getTime();
//             return timeB - timeA;
//         });

//         const latest = sorted[0];
//         const now = Date.now();
//         const expiryMs = new Date(latest.expiresAt).getTime();
//         const isValid = latest.isActive !== false && now < expiryMs;
//         const isExtended = sorted.length > 1;

//         let timeRemainingLabel = '';
//         if (isValid) {
//             const diffMin = Math.ceil((expiryMs - now) / (1000 * 60));
//             if (diffMin > 60) {
//                 const hrs = Math.floor(diffMin / 60);
//                 const mins = diffMin % 60;
//                 timeRemainingLabel = `${hrs}h ${mins}m left`;
//             } else {
//                 timeRemainingLabel = `${diffMin}m left`;
//             }
//         }

//         return {
//             status: isValid ? 'active' : 'expired',
//             label: isValid ? `Active (${timeRemainingLabel})` : 'Link Expired',
//             isExtended,
//             grantCount: sorted.length,
//             latestGrant: latest
//         };
//     };

//     const handleCopyLink = async (adminUser: any) => {
//         const auditorEmail = (adminUser.email || '').toLowerCase().trim();
//         const grantInfo = getAuditorGrantStatus(auditorEmail);

//         if (grantInfo.latestGrant?.id) {
//             const magicUrl = `${window.location.origin}/audit-access/${grantInfo.latestGrant.id}`;
//             try {
//                 await navigator.clipboard.writeText(magicUrl);
//                 if (grantInfo.status === 'expired') {
//                     toast.error(`Link copied to clipboard, but note: this session is currently EXPIRED. Click 'Extend' to reactivate.`);
//                 } else {
//                     toast.success(`Magic Link copied to clipboard for ${adminUser.fullName}!`);
//                 }
//             } catch (err) {
//                 toast.error("Failed to copy link. Please copy manually.");
//             }
//         } else {
//             toast.error("No active access link found. Click 'Resend' to issue a new Magic Link.");
//         }
//     };

//     const togglePrivilege = (key: keyof typeof privileges) => {
//         setPrivileges(prev => ({ ...prev, [key]: !prev[key] }));
//     };

//     const toggleCohortScope = (cohortId: string) => {
//         setAllowedCohortIds(prev =>
//             prev.includes(cohortId)
//                 ? prev.filter(id => id !== cohortId)
//                 : [...prev, cohortId]
//         );
//     };

//     const removeCohortScope = (cohortId: string, e: React.MouseEvent) => {
//         e.stopPropagation();
//         setAllowedCohortIds(prev => prev.filter(id => id !== cohortId));
//     };

//     const handleOpenCreate = () => {
//         setEditingAdminId(null);
//         setFullName('');
//         setEmail('');
//         setAdminType('admin');
//         setIsSuperAdmin(false);
//         setGrantAssessorRights(false);
//         setGrantFacilitatorRights(false);
//         setGrantMentorRights(false);
//         setIsMarkingSuspended(false);
//         setAllowedCohortIds([]);
//         setCohortSearchQuery('');
//         setIsCohortDropdownOpen(false);
//         setPrivileges({
//             directory: false, learners: false, staff: false, attendance: false,
//             workplaces: false, qualifications: false, content: false, assessments: false,
//             cohorts: false, community: false, ecosystem: false, studio: false, settings: false
//         });
//         setShowModal(true);
//     };

//     const handleOpenEdit = (admin: any) => {
//         const adminCohorts = Array.isArray(admin.allowedCohortIds) ? admin.allowedCohortIds : [];

//         setEditingAdminId(admin.id);
//         setFullName(admin.fullName || '');
//         setEmail(admin.email || '');
//         setAdminType(admin.role || 'admin');
//         setIsSuperAdmin(admin.isSuperAdmin || false);
//         setAllowedCohortIds(adminCohorts);
//         setCohortSearchQuery('');
//         setIsCohortDropdownOpen(false);

//         const secondary = Array.isArray(admin.secondaryRoles) ? admin.secondaryRoles : [];
//         setGrantAssessorRights(admin.canMarkAssessments === true || secondary.includes('assessor'));
//         setGrantFacilitatorRights(admin.canFacilitateCohorts === true || secondary.includes('facilitator'));
//         setGrantMentorRights(admin.isMentor === true || admin.canVerifyLogbooks === true || secondary.includes('mentor'));
//         setIsMarkingSuspended(admin.isMarkingSuspended === true);

//         setPrivileges({
//             directory: admin.privileges?.directory || false,
//             learners: admin.privileges?.learners || false,
//             staff: admin.privileges?.staff || false,
//             attendance: admin.privileges?.attendance || false,
//             workplaces: admin.privileges?.workplaces || false,
//             qualifications: admin.privileges?.qualifications || false,
//             content: admin.privileges?.content || false,
//             assessments: admin.privileges?.assessments || false,
//             cohorts: admin.privileges?.cohorts || false,
//             community: admin.privileges?.community || false,
//             ecosystem: admin.privileges?.ecosystem || false,
//             studio: admin.privileges?.studio || false,
//             settings: admin.privileges?.settings || false
//         });
//         setShowModal(true);
//     };

//     const handleResendEmail = async (adminUser: any) => {
//         setIsResending(adminUser.id);
//         try {
//             const functions = getFunctions();
//             const createStaffAccount = httpsCallable(functions, 'createStaffAccount');

//             await createStaffAccount({
//                 email: adminUser.email,
//                 fullName: adminUser.fullName,
//                 role: adminUser.role,
//                 isSuperAdmin: adminUser.isSuperAdmin || false,
//                 privileges: adminUser.privileges || null,
//                 allowedCohortIds: adminUser.allowedCohortIds || [],
//                 durationMinutes: 360,
//                 secondaryRoles: adminUser.secondaryRoles || [],
//                 canMarkAssessments: adminUser.canMarkAssessments || false,
//                 canFacilitateCohorts: adminUser.canFacilitateCohorts || false,
//                 isMentor: adminUser.isMentor || false,
//                 canVerifyLogbooks: adminUser.canVerifyLogbooks || false,
//                 isMarkingSuspended: adminUser.isMarkingSuspended || false
//             });

//             toast.success(`Access email successfully resent to ${adminUser.email}`);
//             await fetchAdmins(true);
//         } catch (error: any) {
//             console.error("Resend Error:", error);
//             toast.error(error.message || "Failed to resend access email.");
//         } finally {
//             setIsResending(null);
//         }
//     };

//     const handleConfirmExtendSession = async () => {
//         if (!extendingAuditor) return;
//         setIsExtending(true);

//         try {
//             const auditorEmail = extendingAuditor.email.toLowerCase().trim();
//             const grantsList = grantsMap[auditorEmail] || [];
//             const grantInfo = getAuditorGrantStatus(auditorEmail);

//             if (extendMode === 'same_link' && grantInfo.latestGrant?.id) {
//                 const currentExpiryMs = new Date(grantInfo.latestGrant.expiresAt).getTime();
//                 const baseTime = currentExpiryMs > Date.now() ? currentExpiryMs : Date.now();
//                 const newExpiryIso = new Date(baseTime + extendDurationMinutes * 60 * 1000).toISOString();

//                 await Promise.all(grantsList.map(g =>
//                     updateDoc(doc(db, 'auditor_access_grants', g.id), {
//                         expiresAt: newExpiryIso,
//                         isActive: true,
//                         durationMinutes: (grantInfo.latestGrant.durationMinutes || 0) + extendDurationMinutes,
//                         allowedCohortIds: extendingAuditor.allowedCohortIds || [],
//                         extendedAt: serverTimestamp()
//                     })
//                 ));

//                 toast.success(`Access window extended for ${extendingAuditor.fullName}! They can keep using the same link.`);
//             } else {
//                 const functions = getFunctions();
//                 const createStaffAccount = httpsCallable(functions, 'createStaffAccount');

//                 await createStaffAccount({
//                     email: extendingAuditor.email,
//                     fullName: extendingAuditor.fullName,
//                     role: extendingAuditor.role,
//                     allowedCohortIds: extendingAuditor.allowedCohortIds || [],
//                     durationMinutes: extendDurationMinutes
//                 });

//                 toast.success(`New Magic Link dispatched to ${extendingAuditor.email}!`);
//             }

//             setExtendingAuditor(null);
//             await fetchAdmins(true);
//         } catch (err: any) {
//             console.error("Failed to extend auditor duration:", err);
//             toast.error("Failed to update access window.");
//         } finally {
//             setIsExtending(false);
//         }
//     };

//     const handleSaveAdmin = async (e: React.FormEvent) => {
//         e.preventDefault();
//         setLoading(true);

//         const officialDomain = "@mlab.co.za";
//         const isAuditorRole = adminType === 'seta_verifier' || adminType === 'qcto_auditor';
//         const isEducatorAccount = EDUCATOR_ROLES.has(adminType);
//         const cleanEmail = email.toLowerCase().trim();
//         const isTestEmail = cleanEmail === "moq66065@laoia.com" || cleanEmail === "adlab@gmail.com";

//         if (!isAuditorRole && !isEducatorAccount && !cleanEmail.endsWith(officialDomain) && !isTestEmail) {
//             toast.error(`Security Policy: Internal administrator accounts must use an official ${officialDomain} email address.`);
//             setLoading(false);
//             return;
//         }

//         try {
//             const payloadIsSuper = adminType === 'admin' ? isSuperAdmin : false;
//             const payloadPrivs = payloadIsSuper ? null : privileges;

//             const secondaryRolesList: string[] = [];
//             if (grantAssessorRights) secondaryRolesList.push('assessor');
//             if (grantFacilitatorRights) secondaryRolesList.push('facilitator');
//             if (grantMentorRights) secondaryRolesList.push('mentor');

//             const capabilitiesPayload = {
//                 secondaryRoles: secondaryRolesList,
//                 canMarkAssessments: grantAssessorRights && !isMarkingSuspended,
//                 canFacilitateCohorts: grantFacilitatorRights,
//                 isMentor: grantMentorRights,
//                 canVerifyLogbooks: grantMentorRights,
//                 isMarkingSuspended: isMarkingSuspended,
//                 allowedCohortIds: isAuditorRole ? allowedCohortIds : []
//             };

//             if (editingAdminId) {
//                 const updatedData = {
//                     fullName,
//                     role: adminType,
//                     isSuperAdmin: payloadIsSuper,
//                     privileges: payloadPrivs ? {
//                         ...payloadPrivs,
//                         compliance: payloadPrivs.settings
//                     } : null,
//                     ...capabilitiesPayload
//                 };

//                 await updateDoc(doc(db, 'users', editingAdminId), updatedData);

//                 if (isAuditorRole) {
//                     const grantsList = grantsMap[cleanEmail] || [];
//                     await Promise.all(grantsList.map(g =>
//                         updateDoc(doc(db, 'auditor_access_grants', g.id), {
//                             allowedCohortIds: allowedCohortIds
//                         })
//                     ));
//                 }

//                 toast.success(`Access rights & scope updated for ${fullName}.`);
//             } else {
//                 const functions = getFunctions();
//                 const createStaffAccount = httpsCallable(functions, 'createStaffAccount');

//                 await createStaffAccount({
//                     email: cleanEmail,
//                     fullName,
//                     role: adminType,
//                     isSuperAdmin: payloadIsSuper,
//                     privileges: payloadPrivs ? {
//                         ...payloadPrivs,
//                         compliance: payloadPrivs.settings
//                     } : null,
//                     ...capabilitiesPayload
//                 });
//                 toast.success(`Success! An invitation email has been sent to ${cleanEmail}.`);
//             }

//             adminCache = null;
//             await fetchAdmins(true);
//             if (fetchStaff) await fetchStaff(true);
//             setShowModal(false);

//         } catch (err: any) {
//             console.error("Error saving account:", err);
//             toast.error(err.message || "Failed to save account.");
//         } finally {
//             setLoading(false);
//         }
//     };

//     const formatPrivileges = (admin: any) => {
//         if (admin.isSuperAdmin) return "All Access (Super Admin)";
//         if (admin.role === 'seta_verifier' || admin.role === 'qcto_auditor') {
//             const count = Array.isArray(admin.allowedCohortIds) ? admin.allowedCohortIds.length : 0;
//             return count > 0
//                 ? `Scoped Auditor Access (${count} Assigned Cohort${count === 1 ? '' : 's'})`
//                 : "Auditor Access (All Cohorts View)";
//         }
//         if (!admin.privileges) {
//             return EDUCATOR_ROLES.has(String(admin.role || '').toLowerCase()) ? "Default Role Access" : "None";
//         }

//         const active = Object.entries(admin.privileges)
//             .filter(([_, value]) => value === true)
//             .map(([key]) => key.charAt(0).toUpperCase() + key.slice(1));

//         if (active.length > 0) return active.join(', ');
//         return EDUCATOR_ROLES.has(String(admin.role || '').toLowerCase()) ? "Default Role Access" : "None";
//     };

//     const isEditingOrCreatingEducator = EDUCATOR_ROLES.has(adminType);

//     return (
//         <div className="mlab-staff animate-fade-in">
//             <div className="mlab-staff__header">
//                 <h2 className="mlab-staff__title" style={{ display: 'flex', alignItems: 'center', gap: '0.5rem' }}>
//                     <ShieldCheck size={24} color="var(--mlab-green)" />
//                     Platform Access Control
//                 </h2>
//                 {activeSubTab === 'accounts' && (
//                     <button className="mlab-btn mlab-btn--green" onClick={handleOpenCreate}>
//                         <UserPlus size={16} /> Provision User
//                     </button>
//                 )}
//             </div>

//             {/* SUB-NAVIGATION TABS: ACCOUNTS & PRIVILEGES vs PERMISSION REQUESTS */}
//             <div style={{ display: 'flex', gap: '1.5rem', borderBottom: '1px solid var(--mlab-border)', marginBottom: '1.25rem' }}>
//                 <button
//                     type="button"
//                     onClick={() => setActiveSubTab('accounts')}
//                     style={{
//                         padding: '10px 4px',
//                         border: 'none',
//                         background: 'none',
//                         cursor: 'pointer',
//                         display: 'flex',
//                         alignItems: 'center',
//                         gap: '8px',
//                         fontFamily: 'var(--font-heading)',
//                         fontSize: '0.82rem',
//                         fontWeight: 800,
//                         textTransform: 'uppercase',
//                         color: activeSubTab === 'accounts' ? 'var(--mlab-blue)' : 'var(--mlab-grey)',
//                         borderBottom: activeSubTab === 'accounts' ? '3px solid var(--mlab-blue)' : '3px solid transparent'
//                     }}
//                 >
//                     <Shield size={15} /> Accounts & Privileges ({filteredAdmins.length})
//                 </button>

//                 <button
//                     type="button"
//                     onClick={() => setActiveSubTab('requests')}
//                     style={{
//                         padding: '10px 4px',
//                         border: 'none',
//                         background: 'none',
//                         cursor: 'pointer',
//                         display: 'flex',
//                         alignItems: 'center',
//                         gap: '8px',
//                         fontFamily: 'var(--font-heading)',
//                         fontSize: '0.82rem',
//                         fontWeight: 800,
//                         textTransform: 'uppercase',
//                         color: activeSubTab === 'requests' ? 'var(--mlab-blue)' : 'var(--mlab-grey)',
//                         borderBottom: activeSubTab === 'requests' ? '3px solid var(--mlab-blue)' : '3px solid transparent'
//                     }}
//                 >
//                     <Inbox size={15} /> Permission Requests
//                     {pendingRequestsCount > 0 && (
//                         <span style={{
//                             background: '#ef4444',
//                             color: 'white',
//                             fontSize: '0.68rem',
//                             fontWeight: 800,
//                             padding: '2px 7px',
//                             borderRadius: '10px',
//                             lineHeight: 1.1
//                         }}>
//                             {pendingRequestsCount}
//                         </span>
//                     )}
//                 </button>
//             </div>

//             <div className="mlab-staff__toolbar" style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: '12px', flexWrap: 'wrap' }}>
//                 <div className="mlab-search" style={{ flex: 1, minWidth: '280px' }}>
//                     <Search size={17} color="var(--mlab-grey)" />
//                     <input
//                         type="text"
//                         placeholder={activeSubTab === 'accounts'
//                             ? (showEducators
//                                 ? "Search admins, auditors, facilitators, assessors, or moderators..."
//                                 : "Search administrators or auditors by name or email...")
//                             : "Search permission requests by staff name, requester, or package..."}
//                         value={searchTerm}
//                         onChange={e => setSearchTerm(e.target.value)}
//                     />
//                 </div>

//                 {activeSubTab === 'accounts' && (
//                     <label
//                         style={{
//                             display: 'inline-flex',
//                             alignItems: 'center',
//                             gap: '8px',
//                             padding: '8px 14px',
//                             background: showEducators ? '#f0f9ff' : '#ffffff',
//                             border: `1px solid ${showEducators ? '#0284c7' : 'var(--mlab-border)'}`,
//                             color: showEducators ? '#0369a1' : 'var(--mlab-midnight)',
//                             fontSize: '0.78rem',
//                             fontWeight: 700,
//                             cursor: 'pointer',
//                             userSelect: 'none'
//                         }}
//                     >
//                         <input
//                             type="checkbox"
//                             checked={showEducators}
//                             onChange={(e) => setShowEducators(e.target.checked)}
//                             style={{ accentColor: '#0284c7', width: '15px', height: '15px', cursor: 'pointer' }}
//                         />
//                         <Users size={15} color={showEducators ? '#0284c7' : '#64748b'} />
//                         <span>Show Facilitators, Assessors & Moderators ({educatorCount})</span>
//                     </label>
//                 )}

//                 {activeSubTab === 'requests' && (
//                     <div style={{ display: 'inline-flex', border: '1px solid var(--mlab-border)', background: 'white', padding: '2px' }}>
//                         <button
//                             type="button"
//                             onClick={() => setRequestFilter('pending')}
//                             style={{
//                                 padding: '6px 12px', border: 'none', cursor: 'pointer', fontSize: '0.72rem',
//                                 fontWeight: 800, fontFamily: 'var(--font-heading)', textTransform: 'uppercase',
//                                 background: requestFilter === 'pending' ? 'var(--mlab-blue)' : 'transparent',
//                                 color: requestFilter === 'pending' ? 'white' : 'var(--mlab-grey)'
//                             }}
//                         >
//                             Pending ({pendingRequestsCount})
//                         </button>
//                         <button
//                             type="button"
//                             onClick={() => setRequestFilter('processed')}
//                             style={{
//                                 padding: '6px 12px', border: 'none', cursor: 'pointer', fontSize: '0.72rem',
//                                 fontWeight: 800, fontFamily: 'var(--font-heading)', textTransform: 'uppercase',
//                                 background: requestFilter === 'processed' ? 'var(--mlab-blue)' : 'transparent',
//                                 color: requestFilter === 'processed' ? 'white' : 'var(--mlab-grey)'
//                             }}
//                         >
//                             History ({permissionRequests.length - pendingRequestsCount})
//                         </button>
//                     </div>
//                 )}
//             </div>

//             {activeSubTab === 'requests' ? (
//                 <>
//                     <p className="mlab-staff__count">
//                         Showing <strong>{displayedRequests.length}</strong> {requestFilter === 'pending' ? 'pending access escalation request(s)' : 'processed request(s)'}
//                     </p>

//                     <div className="mlab-table-wrap">
//                         <table className="mlab-table">
//                             <thead>
//                                 <tr>
//                                     <th>Target Staff Member</th>
//                                     <th>Requested Module / Access</th>
//                                     <th>Shared Resource Context</th>
//                                     <th>Requested By</th>
//                                     <th>Status</th>
//                                     <th style={{ textAlign: 'right', paddingRight: '20px' }}>Actions</th>
//                                 </tr>
//                             </thead>
//                             <tbody>
//                                 {loadingRequests ? (
//                                     <tr>
//                                         <td colSpan={6} className="mlab-table-empty">
//                                             <div style={{ textAlign: 'center', display: 'flex', flexDirection: 'column', alignItems: 'center', gap: '0.75rem', padding: '2rem 0' }}>
//                                                 <div className="ap-spinner" />
//                                                 <span style={{ fontFamily: 'var(--font-heading)', fontSize: '0.8rem', textTransform: 'uppercase', color: 'var(--mlab-grey)' }}>
//                                                     Loading Permission Requests...
//                                                 </span>
//                                             </div>
//                                         </td>
//                                     </tr>
//                                 ) : displayedRequests.length === 0 ? (
//                                     <tr>
//                                         <td colSpan={6} className="mlab-table-empty">
//                                             <Inbox size={36} color="var(--mlab-green)" style={{ opacity: 0.5 }} />
//                                             <span className="mlab-table-empty__title">
//                                                 {requestFilter === 'pending' ? 'No Pending Permission Requests' : 'No Processed Requests Yet'}
//                                             </span>
//                                         </td>
//                                     </tr>
//                                 ) : (
//                                     displayedRequests.map((req) => {
//                                         const isBusy = processingRequestId === req.id;
//                                         const pkgTitle = req.resourceTitle || req.containerTitle;
//                                         const pkgRole = req.requestedAccessRole || req.requestedRole;
//                                         const isDeclined = req.status === 'declined' || req.status === 'rejected';

//                                         return (
//                                             <tr key={req.id}>
//                                                 <td>
//                                                     <div style={{ display: 'flex', flexDirection: 'column', gap: '2px' }}>
//                                                         <span className="mlab-staff-name">{req.targetUserName}</span>
//                                                         {req.targetUserEmail && <span className="mlab-contact">{req.targetUserEmail}</span>}
//                                                         {req.targetUserRole && (
//                                                             <span style={{ fontSize: '0.68rem', fontWeight: 700, color: '#64748b', textTransform: 'uppercase' }}>
//                                                                 Current Role: {req.targetUserRole.replace('_', ' ')}
//                                                             </span>
//                                                         )}
//                                                     </div>
//                                                 </td>

//                                                 <td>
//                                                     <div style={{ display: 'flex', flexDirection: 'column', gap: '4px' }}>
//                                                         <span style={{ display: 'inline-flex', alignItems: 'center', gap: '5px', fontSize: '0.72rem', fontWeight: 800, color: '#0369a1', background: '#e0f2fe', border: '1px solid #bae6fd', padding: '3px 8px', width: 'fit-content', textTransform: 'uppercase' }}>
//                                                             <Shield size={12} /> {req.requestedModule === 'content' ? 'Content Studio' : req.requestedModule}
//                                                         </span>
//                                                         {pkgRole && (
//                                                             <span style={{ fontSize: '0.72rem', color: '#475569' }}>
//                                                                 Package Role: <strong style={{ textTransform: 'uppercase' }}>{pkgRole.replace('_', ' ')}</strong>
//                                                             </span>
//                                                         )}
//                                                     </div>
//                                                 </td>

//                                                 <td style={{ fontSize: '0.82rem', color: 'var(--mlab-midnight)' }}>
//                                                     {pkgTitle ? (
//                                                         <div>
//                                                             <strong>{pkgTitle}</strong>
//                                                             <div style={{ fontSize: '0.7rem', color: '#64748b' }}>Content Package Share</div>
//                                                         </div>
//                                                     ) : (
//                                                         <span style={{ color: '#64748b' }}>Direct Module Request</span>
//                                                     )}
//                                                 </td>

//                                                 <td style={{ fontSize: '0.82rem' }}>
//                                                     <strong>{req.requestedByName || 'Facilitator'}</strong>
//                                                 </td>

//                                                 <td>
//                                                     {req.status === 'pending' && (
//                                                         <span style={{ display: 'inline-flex', alignItems: 'center', gap: '4px', fontSize: '0.68rem', fontWeight: 800, color: '#b45309', background: '#fef3c7', border: '1px solid #fcd34d', padding: '2px 8px', textTransform: 'uppercase' }}>
//                                                             <Clock size={11} /> Pending Approval
//                                                         </span>
//                                                     )}
//                                                     {req.status === 'approved' && (
//                                                         <div style={{ display: 'flex', flexDirection: 'column', gap: '2px' }}>
//                                                             <span style={{ display: 'inline-flex', alignItems: 'center', gap: '4px', fontSize: '0.68rem', fontWeight: 800, color: '#15803d', background: '#dcfce7', border: '1px solid #bbf7d0', padding: '2px 8px', textTransform: 'uppercase', width: 'fit-content' }}>
//                                                                 <CheckCircle2 size={11} /> Approved
//                                                             </span>
//                                                             {req.reviewedByName && <span style={{ fontSize: '0.68rem', color: '#64748b' }}>by {req.reviewedByName}</span>}
//                                                         </div>
//                                                     )}
//                                                     {isDeclined && (
//                                                         <div style={{ display: 'flex', flexDirection: 'column', gap: '2px' }}>
//                                                             <span style={{ display: 'inline-flex', alignItems: 'center', gap: '4px', fontSize: '0.68rem', fontWeight: 800, color: '#b91c1c', background: '#fef2f2', border: '1px solid #fca5a5', padding: '2px 8px', textTransform: 'uppercase', width: 'fit-content' }}>
//                                                                 <XCircle size={11} /> Declined
//                                                             </span>
//                                                             {req.reviewedByName && <span style={{ fontSize: '0.68rem', color: '#64748b' }}>by {req.reviewedByName}</span>}
//                                                         </div>
//                                                     )}
//                                                 </td>

//                                                 <td style={{ textAlign: 'right', paddingRight: '20px' }}>
//                                                     {req.status === 'pending' ? (
//                                                         <div style={{ display: 'flex', gap: '6px', justifyContent: 'flex-end' }}>
//                                                             <button
//                                                                 type="button"
//                                                                 disabled={isBusy}
//                                                                 onClick={() => handleApproveRequest(req)}
//                                                                 style={{ background: '#f0fdf4', border: '1px solid #86efac', color: '#15803d', padding: '6px 10px', cursor: isBusy ? 'not-allowed' : 'pointer', display: 'inline-flex', alignItems: 'center', gap: '4px', fontSize: '0.7rem', fontWeight: 800, textTransform: 'uppercase', opacity: isBusy ? 0.6 : 1 }}
//                                                             >
//                                                                 {isBusy ? <Loader2 size={12} className="animate-spin" /> : <Check size={12} />} Approve & Grant
//                                                             </button>
//                                                             <button
//                                                                 type="button"
//                                                                 disabled={isBusy}
//                                                                 onClick={() => handleDeclineRequest(req)}
//                                                                 style={{ background: '#fef2f2', border: '1px solid #fca5a5', color: '#b91c1c', padding: '6px 10px', cursor: isBusy ? 'not-allowed' : 'pointer', display: 'inline-flex', alignItems: 'center', gap: '4px', fontSize: '0.7rem', fontWeight: 800, textTransform: 'uppercase', opacity: isBusy ? 0.6 : 1 }}
//                                                             >
//                                                                 <X size={12} /> Decline
//                                                             </button>
//                                                         </div>
//                                                     ) : (
//                                                         <span style={{ fontSize: '0.72rem', color: '#94a3b8' }}>Processed</span>
//                                                     )}
//                                                 </td>
//                                             </tr>
//                                         );
//                                     })
//                                 )}
//                             </tbody>
//                         </table>
//                     </div>
//                 </>
//             ) : (
//                 <>
//                     <p className="mlab-staff__count">
//                         Showing <strong>{filteredAdmins.length}</strong> {showEducators ? 'administrative, compliance, and educator accounts' : 'administrative and compliance accounts'}
//                     </p>

//                     <div className="mlab-table-wrap">
//                         <table className="mlab-table">
//                             <thead>
//                                 <tr>
//                                     <th>User Details</th>
//                                     <th>Contact Info</th>
//                                     <th>Security Level / Status</th>
//                                     <th>Practitioner Rights</th>
//                                     <th>Granular Privileges / Scope</th>
//                                     <th style={{ textAlign: 'right', paddingRight: '20px' }}>Actions</th>
//                                 </tr>
//                             </thead>
//                             <tbody>
//                                 {fetching ? (
//                                     <tr>
//                                         <td colSpan={6} className="mlab-table-empty">
//                                             <div className="ap-fullscreen" style={{ position: 'relative', height: '150px' }}>
//                                                 <div style={{ textAlign: 'center', display: 'flex', flexDirection: 'column', alignItems: 'center', gap: '1rem', paddingTop: '2rem' }}>
//                                                     <div className="ap-spinner" />
//                                                     <span style={{
//                                                         fontFamily: 'var(--font-heading)', fontSize: '0.8rem', letterSpacing: '0.14em',
//                                                         textTransform: 'uppercase', color: 'var(--mlab-grey)'
//                                                     }}>Loading Accounts...</span>
//                                                 </div>
//                                             </div>
//                                         </td>
//                                     </tr>
//                                 ) : filteredAdmins.map(admin => {
//                                     const roleLower = String(admin.role || '').toLowerCase();
//                                     const isSuspended = admin.isMarkingSuspended === true;
//                                     const hasAssessor = (admin.canMarkAssessments || admin.secondaryRoles?.includes('assessor') || roleLower === 'assessor') && !isSuspended;
//                                     const hasFacilitator = admin.canFacilitateCohorts || admin.secondaryRoles?.includes('facilitator') || ['facilitator', 'assistant_facilitator', 'support_facilitator'].includes(roleLower);
//                                     const hasMentor = admin.isMentor || admin.canVerifyLogbooks || admin.secondaryRoles?.includes('mentor') || roleLower === 'mentor';
//                                     const isAuditor = roleLower === 'seta_verifier' || roleLower === 'qcto_auditor';
//                                     const isEducator = EDUCATOR_ROLES.has(roleLower) && !admin.isSuperAdmin;

//                                     return (
//                                         <tr key={admin.id}>
//                                             <td>
//                                                 <span className="mlab-staff-name">{admin.fullName}</span>
//                                             </td>
//                                             <td>
//                                                 <span className="mlab-contact">{admin.email}</span>
//                                             </td>
//                                             <td>
//                                                 <div style={{ display: 'flex', flexDirection: 'column', gap: '6px' }}>
//                                                     {admin.isSuperAdmin ? (
//                                                         <span className="mlab-role-badge mlab-role-badge--assessor" style={{ borderColor: 'var(--mlab-red)', background: 'var(--mlab-red-light)', color: 'var(--mlab-red)' }}>
//                                                             <Shield size={12} /> Super Admin
//                                                         </span>
//                                                     ) : roleLower === 'seta_verifier' ? (
//                                                         <span className="mlab-role-badge" style={{ borderColor: '#0284c7', background: '#e0f2fe', color: '#0369a1' }}>
//                                                             <Eye size={12} /> SETA Verifier
//                                                         </span>
//                                                     ) : roleLower === 'qcto_auditor' ? (
//                                                         <span className="mlab-role-badge" style={{ borderColor: '#16a34a', background: '#dcfce7', color: '#15803d' }}>
//                                                             <Award size={12} /> QCTO Assurer
//                                                         </span>
//                                                     ) : isEducator ? (
//                                                         <span className="mlab-role-badge mlab-role-badge--facilitator">
//                                                             <GraduationCap size={12} /> {EDUCATOR_ROLE_LABELS[roleLower] || admin.role}
//                                                         </span>
//                                                     ) : (
//                                                         <span className="mlab-role-badge mlab-role-badge--moderator">
//                                                             <span className="mlab-role-badge__dot" /> {roleLower === 'assistant_admin' ? 'Assistant Admin' : 'Primary Admin'}
//                                                         </span>
//                                                     )}

//                                                     {isAuditor && (() => {
//                                                         const grantInfo = getAuditorGrantStatus(admin.email);
//                                                         return (
//                                                             <div style={{ display: 'flex', flexWrap: 'wrap', gap: '4px', marginTop: '2px' }}>
//                                                                 {grantInfo.status === 'active' && (
//                                                                     <span style={{ display: 'inline-flex', alignItems: 'center', gap: '4px', fontSize: '0.68rem', fontWeight: 800, color: '#15803d', background: '#dcfce7', padding: '2px 6px', borderRadius: '4px', border: '1px solid #bbf7d0' }}>
//                                                                         <Clock size={11} /> {grantInfo.label}
//                                                                     </span>
//                                                                 )}
//                                                                 {grantInfo.status === 'expired' && (
//                                                                     <span style={{ display: 'inline-flex', alignItems: 'center', gap: '4px', fontSize: '0.68rem', fontWeight: 800, color: '#b91c1c', background: '#fef2f2', padding: '2px 6px', borderRadius: '4px', border: '1px solid #fca5a5' }}>
//                                                                         <AlertTriangle size={11} /> Expired
//                                                                     </span>
//                                                                 )}
//                                                                 {grantInfo.status === 'none' && (
//                                                                     <span style={{ display: 'inline-flex', alignItems: 'center', gap: '4px', fontSize: '0.68rem', fontWeight: 800, color: '#64748b', background: '#f1f5f9', padding: '2px 6px', borderRadius: '4px', border: '1px solid #cbd5e1' }}>
//                                                                         <Clock size={11} /> Link Pending
//                                                                     </span>
//                                                                 )}
//                                                                 {grantInfo.isExtended && (
//                                                                     <span style={{ display: 'inline-flex', alignItems: 'center', gap: '4px', fontSize: '0.68rem', fontWeight: 800, color: '#b45309', background: '#fef3c7', padding: '2px 6px', borderRadius: '4px', border: '1px solid #fcd34d' }}>
//                                                                         <RotateCcw size={10} /> Extended ({grantInfo.grantCount - 1}x)
//                                                                     </span>
//                                                                 )}
//                                                             </div>
//                                                         );
//                                                     })()}
//                                                 </div>
//                                             </td>

//                                             <td>
//                                                 <div style={{ display: 'flex', flexDirection: 'column', gap: '4px' }}>
//                                                     {isSuspended && (
//                                                         <span style={{ display: 'inline-flex', alignItems: 'center', gap: '4px', fontSize: '0.7rem', fontWeight: 'bold', color: '#b91c1c', background: '#fef2f2', padding: '2px 8px', borderRadius: '4px', border: '1px solid #fca5a5', width: 'fit-content' }}>
//                                                             <AlertTriangle size={11} /> Marking Suspended
//                                                         </span>
//                                                     )}
//                                                     {hasAssessor && (
//                                                         <span style={{ display: 'inline-flex', alignItems: 'center', gap: '4px', fontSize: '0.7rem', fontWeight: 'bold', color: '#0284c7', background: '#e0f2fe', padding: '2px 8px', borderRadius: '4px', border: '1px solid #bae6fd', width: 'fit-content' }}>
//                                                             <PenTool size={11} /> Marking Rights
//                                                         </span>
//                                                     )}
//                                                     {hasFacilitator && (
//                                                         <span style={{ display: 'inline-flex', alignItems: 'center', gap: '4px', fontSize: '0.7rem', fontWeight: 'bold', color: '#15803d', background: '#dcfce7', padding: '2px 8px', borderRadius: '4px', border: '1px solid #bbf7d0', width: 'fit-content' }}>
//                                                             <GraduationCap size={11} /> Facilitator Rights
//                                                         </span>
//                                                     )}
//                                                     {hasMentor && (
//                                                         <span style={{ display: 'inline-flex', alignItems: 'center', gap: '4px', fontSize: '0.7rem', fontWeight: 'bold', color: '#7c3aed', background: '#f3e8ff', padding: '2px 8px', borderRadius: '4px', border: '1px solid #ddd6fe', width: 'fit-content' }}>
//                                                             <Briefcase size={11} /> Mentor Rights
//                                                         </span>
//                                                     )}
//                                                     {!isSuspended && !hasAssessor && !hasFacilitator && !hasMentor && (
//                                                         <span style={{ color: '#94a3b8', fontSize: '0.8rem' }}>
//                                                             {isAuditor ? 'External Auditor' : 'Admin Only'}
//                                                         </span>
//                                                     )}
//                                                 </div>
//                                             </td>

//                                             <td style={{ color: 'var(--mlab-grey)', fontSize: '0.85rem', lineHeight: '1.4', maxWidth: '260px' }}>
//                                                 {formatPrivileges(admin)}
//                                             </td>

//                                             <td style={{ textAlign: 'right', paddingRight: '20px' }}>
//                                                 <div style={{ display: 'flex', gap: '6px', justifyContent: 'flex-end' }}>
//                                                     <button
//                                                         onClick={() => handleOpenEdit(admin)}
//                                                         style={{ background: '#f0f9ff', border: '1px solid #bae6fd', color: '#0284c7', padding: '6px 10px', borderRadius: '4px', cursor: 'pointer', display: 'flex', alignItems: 'center', gap: '4px', fontSize: '0.7rem', fontWeight: 'bold', textTransform: 'uppercase' }}
//                                                     >
//                                                         <PenTool size={12} /> Edit
//                                                     </button>

//                                                     {isAuditor && (
//                                                         <button
//                                                             onClick={() => handleCopyLink(admin)}
//                                                             style={{ background: '#f3e8ff', border: '1px solid #ddd6fe', color: '#7c3aed', padding: '6px 10px', borderRadius: '4px', cursor: 'pointer', display: 'flex', alignItems: 'center', gap: '4px', fontSize: '0.7rem', fontWeight: 'bold', textTransform: 'uppercase' }}
//                                                             title="Copy Magic Link to Clipboard"
//                                                         >
//                                                             <Copy size={12} /> Copy Link
//                                                         </button>
//                                                     )}

//                                                     {isAuditor && (
//                                                         <button
//                                                             onClick={() => {
//                                                                 setExtendingAuditor(admin);
//                                                                 setExtendMode('same_link');
//                                                                 setExtendDurationMinutes(120);
//                                                             }}
//                                                             style={{ background: '#fef3c7', border: '1px solid #fcd34d', color: '#b45309', padding: '6px 10px', borderRadius: '4px', cursor: 'pointer', display: 'flex', alignItems: 'center', gap: '4px', fontSize: '0.7rem', fontWeight: 'bold', textTransform: 'uppercase' }}
//                                                         >
//                                                             <Clock size={12} /> Extend
//                                                         </button>
//                                                     )}

//                                                     {!isEducator && (
//                                                         <button
//                                                             onClick={() => handleResendEmail(admin)}
//                                                             disabled={isResending === admin.id}
//                                                             style={{ background: '#f0fdf4', border: '1px solid #bbf7d0', color: '#16a34a', padding: '6px 10px', borderRadius: '4px', cursor: isResending === admin.id ? 'not-allowed' : 'pointer', display: 'flex', alignItems: 'center', gap: '4px', fontSize: '0.7rem', fontWeight: 'bold', textTransform: 'uppercase', opacity: isResending === admin.id ? 0.6 : 1 }}
//                                                         >
//                                                             {isResending === admin.id ? <Loader2 size={12} className="animate-spin" /> : <Mail size={12} />} Resend
//                                                         </button>
//                                                     )}
//                                                 </div>
//                                             </td>
//                                         </tr>
//                                     );
//                                 })}

//                                 {!fetching && filteredAdmins.length === 0 && (
//                                     <tr>
//                                         <td colSpan={6} className="mlab-table-empty">
//                                             <Shield size={36} color="var(--mlab-green)" style={{ opacity: 0.5 }} />
//                                             <span className="mlab-table-empty__title">No Accounts Found</span>
//                                         </td>
//                                     </tr>
//                                 )}
//                             </tbody>
//                         </table>
//                     </div>
//                 </>
//             )}

//             {/* DUAL-MODE MODAL: EXTEND ACCESS DURATION FOR AUDITOR */}
//             {extendingAuditor && createPortal(
//                 <div className="lfm-overlay" onClick={() => setExtendingAuditor(null)} style={{ zIndex: 9999 }}>
//                     <div className="lfm-modal animate-fade-in" onClick={e => e.stopPropagation()} style={{ maxWidth: '540px' }}>
//                         <div className="lfm-header" style={{ background: '#0f172a', borderBottom: '3px solid #f59e0b' }}>
//                             <h2 className="lfm-header__title" style={{ color: 'white', display: 'flex', alignItems: 'center', gap: '8px' }}>
//                                 <Clock size={18} color="#f59e0b" /> Extend Inspection Access Window
//                             </h2>
//                             <button className="lfm-close-btn" onClick={() => setExtendingAuditor(null)} style={{ color: '#94a3b8' }}>
//                                 <X size={20} />
//                             </button>
//                         </div>

//                         <div className="lfm-body" style={{ gap: '16px' }}>
//                             <div style={{ background: '#f8fafc', padding: '12px 16px', borderRadius: '6px', border: '1px solid #cbd5e1', fontSize: '0.85rem' }}>
//                                 <div style={{ fontWeight: 'bold', color: '#0f172a' }}>Auditor: {extendingAuditor.fullName}</div>
//                                 <div style={{ color: '#64748b', fontSize: '0.8rem' }}>Email: {extendingAuditor.email}</div>
//                             </div>

//                             <div className="lfm-fg lfm-fg--full">
//                                 <label style={{ fontWeight: 'bold', display: 'block', marginBottom: '8px' }}>
//                                     Extension Method *
//                                 </label>
//                                 <div style={{ display: 'flex', flexDirection: 'column', gap: '10px' }}>
//                                     <label style={{
//                                         display: 'flex',
//                                         alignItems: 'flex-start',
//                                         gap: '10px',
//                                         padding: '12px 14px',
//                                         borderRadius: '6px',
//                                         border: `1px solid ${extendMode === 'same_link' ? '#f59e0b' : '#cbd5e1'}`,
//                                         background: extendMode === 'same_link' ? '#fffbeb' : '#ffffff',
//                                         cursor: 'pointer'
//                                     }}>
//                                         <input
//                                             type="radio"
//                                             name="extendMode"
//                                             value="same_link"
//                                             checked={extendMode === 'same_link'}
//                                             onChange={() => setExtendMode('same_link')}
//                                             style={{ marginTop: '3px', accentColor: '#d97706' }}
//                                         />
//                                         <div>
//                                             <div style={{ fontWeight: 'bold', color: '#0f172a', fontSize: '0.85rem', display: 'flex', alignItems: 'center', gap: '6px' }}>
//                                                 <Link2 size={14} color="#d97706" /> Extend Existing Link (Instant — No New Email)
//                                             </div>
//                                             <div style={{ fontSize: '0.75rem', color: '#64748b', marginTop: '2px' }}>
//                                                 Pushes expiry time forward on the active token. Auditor simply hits refresh on their current screen.
//                                             </div>
//                                         </div>
//                                     </label>

//                                     <label style={{
//                                         display: 'flex',
//                                         alignItems: 'flex-start',
//                                         gap: '10px',
//                                         padding: '12px 14px',
//                                         borderRadius: '6px',
//                                         border: `1px solid ${extendMode === 'new_link' ? '#16a34a' : '#cbd5e1'}`,
//                                         background: extendMode === 'new_link' ? '#f0fdf4' : '#ffffff',
//                                         cursor: 'pointer'
//                                     }}>
//                                         <input
//                                             type="radio"
//                                             name="extendMode"
//                                             value="new_link"
//                                             checked={extendMode === 'new_link'}
//                                             onChange={() => setExtendMode('new_link')}
//                                             style={{ marginTop: '3px', accentColor: '#16a34a' }}
//                                         />
//                                         <div>
//                                             <div style={{ fontWeight: 'bold', color: '#0f172a', fontSize: '0.85rem', display: 'flex', alignItems: 'center', gap: '6px' }}>
//                                                 <Send size={14} color="#16a34a" /> Issue & Email New Magic Link
//                                             </div>
//                                             <div style={{ fontSize: '0.75rem', color: '#64748b', marginTop: '2px' }}>
//                                                 Generates a brand-new access token grant and dispatches a fresh Mailgun email.
//                                             </div>
//                                         </div>
//                                     </label>
//                                 </div>
//                             </div>

//                             <div className="lfm-fg lfm-fg--full">
//                                 <label style={{ display: 'flex', alignItems: 'center', gap: '6px', fontWeight: 'bold' }}>
//                                     Additional / Refreshed Time Window *
//                                 </label>
//                                 <select
//                                     className="lfm-input"
//                                     value={extendDurationMinutes}
//                                     onChange={e => setExtendDurationMinutes(Number(e.target.value))}
//                                     style={{ fontWeight: 'bold', color: extendMode === 'same_link' ? '#b45309' : '#15803d' }}
//                                 >
//                                     <option value={30}>+ 30 Minutes (Quick Spot-Check Extension)</option>
//                                     <option value={60}>+ 1 Hour Extension</option>
//                                     <option value={120}>+ 2 Hours Extension</option>
//                                     <option value={180}>+ 3 Hours Extension</option>
//                                     <option value={240}>+ 4 Hours (Half-Day Audit)</option>
//                                     <option value={360}>+ 6 Hours (Full-Day Verification Visit)</option>
//                                 </select>
//                             </div>
//                         </div>

//                         <div className="lfm-footer">
//                             <button type="button" className="lfm-btn lfm-btn--ghost" onClick={() => setExtendingAuditor(null)}>
//                                 Cancel
//                             </button>
//                             <button
//                                 type="button"
//                                 className="lfm-btn lfm-btn--primary"
//                                 onClick={handleConfirmExtendSession}
//                                 disabled={isExtending}
//                                 style={{ background: extendMode === 'same_link' ? '#d97706' : '#16a34a', color: 'white', border: 'none' }}
//                             >
//                                 {isExtending ? (
//                                     <><Loader2 size={14} className="animate-spin" /> Updating Access...</>
//                                 ) : extendMode === 'same_link' ? (
//                                     <><Clock size={14} /> Extend Current Session Instantly</>
//                                 ) : (
//                                     <><Send size={14} /> Issue & Dispatch New Link</>
//                                 )}
//                             </button>
//                         </div>
//                     </div>
//                 </div>,
//                 document.body
//             )}

//             {/* PROVISION / EDIT MODAL */}
//             {showModal && createPortal(
//                 <div className="lfm-overlay" onClick={() => setShowModal(false)} style={{ zIndex: 9999 }}>
//                     <div className="lfm-modal animate-fade-in" onClick={(e) => e.stopPropagation()} style={{ maxWidth: '800px' }}>
//                         <div className="lfm-header">
//                             <h2 className="lfm-header__title"><UserPlus size={16} /> {editingAdminId ? 'Edit Access Rights' : 'Provision Platform Account'}</h2>
//                             <button className="lfm-close-btn" type="button" onClick={() => setShowModal(false)} disabled={loading}>
//                                 <X size={20} />
//                             </button>
//                         </div>

//                         <form onSubmit={handleSaveAdmin} style={{ display: "flex", flexDirection: "column", overflow: "hidden", flex: 1 }}>
//                             <div className="lfm-body">
//                                 <div>
//                                     <div className="lfm-section-hdr"><User size={13} /> Account Details</div>
//                                     <div className="lfm-grid">
//                                         <div className="lfm-fg lfm-fg--full">
//                                             <label>Full Legal Name *</label>
//                                             <input className="lfm-input" type="text" required value={fullName} onChange={(e) => setFullName(e.target.value)} placeholder="e.g. Jane Doe" />
//                                         </div>
//                                         <div className="lfm-fg lfm-fg--full">
//                                             <label>Email Address *</label>
//                                             <input
//                                                 className="lfm-input"
//                                                 type="email"
//                                                 required
//                                                 value={email}
//                                                 onChange={(e) => setEmail(e.target.value)}
//                                                 placeholder={adminType === 'seta_verifier' || adminType === 'qcto_auditor' ? "e.g. inspector@qcto.org.za or auditor@gmail.com" : "e.g. name@mlab.co.za"}
//                                                 disabled={!!editingAdminId}
//                                                 style={{ opacity: editingAdminId ? 0.6 : 1, cursor: editingAdminId ? 'not-allowed' : 'text' }}
//                                             />
//                                             {adminType !== 'seta_verifier' && adminType !== 'qcto_auditor' && !isEditingOrCreatingEducator && (
//                                                 <span style={{ fontSize: '0.72rem', color: '#64748b', marginTop: '2px', display: 'block' }}>
//                                                     Internal admin accounts require an official @mlab.co.za email domain.
//                                                 </span>
//                                             )}
//                                         </div>
//                                     </div>
//                                 </div>

//                                 <div>
//                                     <div className="lfm-section-hdr" style={{ marginTop: '1.5rem' }}><Shield size={13} /> Role & Permission Tier</div>
//                                     <div className="lfm-grid" style={{ marginBottom: '1rem' }}>
//                                         <div className="lfm-fg lfm-fg--full">
//                                             <label>Account Role Level</label>
//                                             <select
//                                                 className="lfm-input"
//                                                 value={adminType}
//                                                 onChange={(e) => setAdminType(e.target.value as any)}
//                                                 disabled={Boolean(editingAdminId && isEditingOrCreatingEducator)}
//                                             >
//                                                 <option value="admin">Primary Administrator (@mlab.co.za strictly required)</option>
//                                                 <option value="assistant_admin">Assistant Admin (@mlab.co.za strictly required)</option>
//                                                 <option value="seta_verifier">SETA Verifier (External - Any Domain Allowed)</option>
//                                                 <option value="qcto_auditor">QCTO Quality Assurer (External - Any Domain Allowed)</option>
//                                                 {isEditingOrCreatingEducator && (
//                                                     <>
//                                                         <option value="facilitator">Primary Facilitator (Educator)</option>
//                                                         <option value="assistant_facilitator">Assistant Facilitator (Educator)</option>
//                                                         <option value="support_facilitator">Support Facilitator (Educator)</option>
//                                                         <option value="assessor">Assessor (Educator)</option>
//                                                         <option value="moderator">Moderator (Educator)</option>
//                                                         <option value="mentor">Mentor (Workplace)</option>
//                                                     </>
//                                                 )}
//                                             </select>
//                                         </div>
//                                     </div>
//                                 </div>

//                                 {(adminType === 'seta_verifier' || adminType === 'qcto_auditor') && (
//                                     <div>
//                                         <div className="lfm-section-hdr" style={{ marginTop: '1.5rem', color: '#0284c7' }}>
//                                             <CheckSquare size={13} color="#0284c7" /> Scoped Cohort Access
//                                         </div>
//                                         <div className="lfm-flags-panel" style={{ marginTop: 0, background: '#f0f9ff', borderColor: '#bae6fd' }}>
//                                             <p style={{ margin: '0 0 10px 0', fontSize: '0.8rem', color: '#0369a1', fontWeight: 'bold' }}>
//                                                 Select the specific cohort(s) this auditor is authorized to inspect. Leaving all unselected grants access to all cohorts.
//                                             </p>

//                                             {allowedCohortIds.length > 0 && (
//                                                 <div style={{ display: 'flex', flexWrap: 'wrap', gap: '6px', marginBottom: '12px' }}>
//                                                     {allowedCohortIds.map(cId => {
//                                                         const cohortObj = storeCohorts?.find((c: any) => c.id === cId);
//                                                         return (
//                                                             <span
//                                                                 key={cId}
//                                                                 style={{
//                                                                     display: 'inline-flex',
//                                                                     alignItems: 'center',
//                                                                     gap: '6px',
//                                                                     background: '#0284c7',
//                                                                     color: 'white',
//                                                                     fontSize: '0.75rem',
//                                                                     fontWeight: 700,
//                                                                     padding: '4px 8px',
//                                                                     borderRadius: '4px',
//                                                                     boxShadow: '0 1px 2px rgba(0,0,0,0.05)'
//                                                                 }}
//                                                             >
//                                                                 {cohortObj?.name || cId}
//                                                                 <X
//                                                                     size={12}
//                                                                     style={{ cursor: 'pointer', opacity: 0.8 }}
//                                                                     onClick={(e) => removeCohortScope(cId, e)}
//                                                                 />
//                                                             </span>
//                                                         );
//                                                     })}
//                                                 </div>
//                                             )}

//                                             <div ref={cohortDropdownRef} style={{ position: 'relative' }}>
//                                                 <div
//                                                     onClick={() => setIsCohortDropdownOpen(!isCohortDropdownOpen)}
//                                                     style={{
//                                                         background: 'white',
//                                                         border: '1px solid #cbd5e1',
//                                                         borderRadius: '4px',
//                                                         padding: '10px 12px',
//                                                         cursor: 'pointer',
//                                                         display: 'flex',
//                                                         alignItems: 'center',
//                                                         justifyContent: 'space-between',
//                                                         fontSize: '0.85rem',
//                                                         color: allowedCohortIds.length > 0 ? '#0f172a' : '#64748b',
//                                                         fontWeight: allowedCohortIds.length > 0 ? 700 : 'normal'
//                                                     }}
//                                                 >
//                                                     <span>
//                                                         {allowedCohortIds.length === 0
//                                                             ? 'Click to select / search cohorts...'
//                                                             : `${allowedCohortIds.length} Cohort${allowedCohortIds.length === 1 ? '' : 's'} Selected`}
//                                                     </span>
//                                                     {isCohortDropdownOpen ? <ChevronUp size={16} color="#0284c7" /> : <ChevronDown size={16} color="#64748b" />}
//                                                 </div>

//                                                 {isCohortDropdownOpen && (
//                                                     <div style={{
//                                                         position: 'absolute',
//                                                         top: '100%',
//                                                         left: 0,
//                                                         right: 0,
//                                                         marginTop: '4px',
//                                                         background: 'white',
//                                                         border: '1px solid #0284c7',
//                                                         borderRadius: '4px',
//                                                         boxShadow: '0 10px 15px -3px rgba(0,0,0,0.1)',
//                                                         zIndex: 100,
//                                                         maxHeight: '220px',
//                                                         display: 'flex',
//                                                         flexDirection: 'column',
//                                                         overflow: 'hidden'
//                                                     }}>
//                                                         <div style={{ padding: '8px', borderBottom: '1px solid #e2e8f0', background: '#f8fafc', display: 'flex', alignItems: 'center', gap: '6px' }}>
//                                                             <Search size={14} color="#94a3b8" />
//                                                             <input
//                                                                 type="text"
//                                                                 placeholder="Search cohorts by name..."
//                                                                 value={cohortSearchQuery}
//                                                                 onChange={(e) => setCohortSearchQuery(e.target.value)}
//                                                                 onClick={(e) => e.stopPropagation()}
//                                                                 style={{
//                                                                     border: 'none',
//                                                                     outline: 'none',
//                                                                     background: 'transparent',
//                                                                     fontSize: '0.8rem',
//                                                                     width: '100%',
//                                                                     color: '#0f172a'
//                                                                 }}
//                                                             />
//                                                             {cohortSearchQuery && (
//                                                                 <X
//                                                                     size={12}
//                                                                     color="#94a3b8"
//                                                                     style={{ cursor: 'pointer' }}
//                                                                     onClick={(e) => { e.stopPropagation(); setCohortSearchQuery(''); }}
//                                                                 />
//                                                             )}
//                                                         </div>

//                                                         <div style={{ overflowY: 'auto', flex: 1, padding: '4px' }}>
//                                                             {searchedCohorts.length === 0 ? (
//                                                                 <div style={{ padding: '12px', fontSize: '0.78rem', color: '#64748b', textAlign: 'center' }}>
//                                                                     No cohorts match "{cohortSearchQuery}"
//                                                                 </div>
//                                                             ) : (
//                                                                 searchedCohorts.map((c: any) => {
//                                                                     const isSelected = allowedCohortIds.includes(c.id);
//                                                                     return (
//                                                                         <div
//                                                                             key={c.id}
//                                                                             onClick={(e) => { e.stopPropagation(); toggleCohortScope(c.id); }}
//                                                                             style={{
//                                                                                 display: 'flex',
//                                                                                 alignItems: 'center',
//                                                                                 justifyContent: 'space-between',
//                                                                                 padding: '8px 10px',
//                                                                                 fontSize: '0.8rem',
//                                                                                 cursor: 'pointer',
//                                                                                 borderRadius: '4px',
//                                                                                 background: isSelected ? '#f0f9ff' : 'transparent',
//                                                                                 color: isSelected ? '#0369a1' : '#334155',
//                                                                                 fontWeight: isSelected ? 700 : 500
//                                                                             }}
//                                                                         >
//                                                                             <span>{c.name}</span>
//                                                                             {isSelected && <Check size={14} color="#0284c7" />}
//                                                                         </div>
//                                                                     );
//                                                                 })
//                                                             )}
//                                                         </div>
//                                                     </div>
//                                                 )}
//                                             </div>
//                                         </div>
//                                     </div>
//                                 )}

//                                 {adminType === 'admin' && (
//                                     <div>
//                                         <div className="lfm-section-hdr"><Shield size={13} /> Security Level</div>
//                                         <div className="lfm-flags-panel" style={{ marginTop: 0, borderColor: isSuperAdmin ? 'var(--mlab-red)' : 'var(--mlab-border)', borderLeftColor: isSuperAdmin ? 'var(--mlab-red)' : 'var(--mlab-blue)', background: isSuperAdmin ? 'var(--mlab-red-light)' : 'var(--mlab-light-blue)' }}>
//                                             <label className="lfm-checkbox-row">
//                                                 <input type="checkbox" checked={isSuperAdmin} onChange={(e) => setIsSuperAdmin(e.target.checked)} />
//                                                 <span style={{ fontWeight: 'bold', color: isSuperAdmin ? 'var(--mlab-red)' : 'var(--mlab-blue)' }}>Grant Super Admin Access</span>
//                                             </label>
//                                         </div>
//                                     </div>
//                                 )}

//                                 {(adminType === 'admin' || adminType === 'assistant_admin' || isEditingOrCreatingEducator) && (
//                                     <div>
//                                         <div className="lfm-section-hdr" style={{ marginTop: '1.5rem' }}>
//                                             <PenTool size={13} /> Practitioner Capabilities
//                                         </div>
//                                         <div className="lfm-flags-panel" style={{ marginTop: 0, gap: '1rem', display: 'grid', gridTemplateColumns: '1fr 1fr' }}>
//                                             <label className="lfm-checkbox-row" style={{ alignItems: 'flex-start', padding: '0.5rem 0' }}>
//                                                 <input
//                                                     type="checkbox"
//                                                     style={{ marginTop: '2px' }}
//                                                     checked={grantAssessorRights}
//                                                     disabled={isMarkingSuspended}
//                                                     onChange={(e) => setGrantAssessorRights(e.target.checked)}
//                                                 />
//                                                 <div style={{ display: 'flex', flexDirection: 'column' }}>
//                                                     <span style={{ fontWeight: 'bold', color: isMarkingSuspended ? '#94a3b8' : '#0369a1' }}>Grant Assessor & Marking Rights</span>
//                                                 </div>
//                                             </label>

//                                             <label className="lfm-checkbox-row" style={{ alignItems: 'flex-start', padding: '0.5rem 0' }}>
//                                                 <input
//                                                     type="checkbox"
//                                                     style={{ marginTop: '2px' }}
//                                                     checked={grantFacilitatorRights}
//                                                     onChange={(e) => setGrantFacilitatorRights(e.target.checked)}
//                                                 />
//                                                 <div style={{ display: 'flex', flexDirection: 'column' }}>
//                                                     <span style={{ fontWeight: 'bold', color: '#15803d' }}>Grant Facilitator & Educator Rights</span>
//                                                 </div>
//                                             </label>

//                                             <label className="lfm-checkbox-row" style={{ alignItems: 'flex-start', padding: '0.5rem 0' }}>
//                                                 <input
//                                                     type="checkbox"
//                                                     style={{ marginTop: '2px' }}
//                                                     checked={grantMentorRights}
//                                                     onChange={(e) => setGrantMentorRights(e.target.checked)}
//                                                 />
//                                                 <div style={{ display: 'flex', flexDirection: 'column' }}>
//                                                     <span style={{ fontWeight: 'bold', color: '#7c3aed' }}>Grant Mentor & Logbook Rights</span>
//                                                 </div>
//                                             </label>
//                                         </div>
//                                     </div>
//                                 )}

//                                 {(adminType === 'admin' || adminType === 'assistant_admin' || isEditingOrCreatingEducator) && (
//                                     <div style={{ opacity: isSuperAdmin && adminType === 'admin' ? 0.4 : 1, pointerEvents: isSuperAdmin && adminType === 'admin' ? 'none' : 'auto', transition: '0.3s' }}>
//                                         <div className="lfm-section-hdr" style={{ marginTop: '1.5rem' }}><Layers size={13} /> Granular Privileges</div>
//                                         <div className="lfm-flags-panel" style={{ marginTop: 0, gap: '1rem', display: 'grid', gridTemplateColumns: '1fr 1fr' }}>
//                                             {PRIVILEGE_OPTIONS.map(priv => (
//                                                 <label key={priv.key} className="lfm-checkbox-row" style={{ alignItems: 'flex-start', padding: '0.5rem 0' }}>
//                                                     <input
//                                                         type="checkbox"
//                                                         style={{ marginTop: '2px' }}
//                                                         checked={privileges[priv.key as keyof typeof privileges]}
//                                                         onChange={() => togglePrivilege(priv.key as keyof typeof privileges)}
//                                                     />
//                                                     <div style={{ display: 'flex', flexDirection: 'column' }}>
//                                                         <span style={{ fontWeight: 'bold', color: 'var(--mlab-midnight)' }}>{priv.title}</span>
//                                                         <span style={{ fontSize: '0.75rem', color: 'var(--mlab-grey)', lineHeight: '1.4', marginTop: '2px' }}>{priv.desc}</span>
//                                                     </div>
//                                                 </label>
//                                             ))}
//                                         </div>
//                                     </div>
//                                 )}
//                             </div>

//                             <div className="lfm-footer">
//                                 <button type="button" className="lfm-btn lfm-btn--ghost" onClick={() => setShowModal(false)} disabled={loading}>
//                                     Cancel
//                                 </button>
//                                 <button type="submit" className="lfm-btn lfm-btn--primary" disabled={loading || !email.trim() || !fullName.trim()}>
//                                     {loading ? <><Loader2 size={13} className="lfm-spin" /> Saving...</> : <><ShieldCheck size={13} /> {editingAdminId ? 'Save Changes' : 'Authorize Account'}</>}
//                                 </button>
//                             </div>
//                         </form>
//                     </div>
//                 </div>,
//                 document.body
//             )}
//         </div>
//     );
// };
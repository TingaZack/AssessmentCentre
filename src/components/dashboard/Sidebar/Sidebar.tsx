import React, { useEffect, useState, useMemo } from 'react';
import { useNavigate, useLocation, useSearchParams } from 'react-router-dom';
import { collection, query, where, onSnapshot, limit } from 'firebase/firestore';
import {
    LayoutDashboard, Users, BookOpen, UserCheck,
    Settings, LogOut, Layers, ShieldCheck,
    GraduationCap, ClipboardList, CheckSquare, User, UserCircle, Building2,
    Award, Key, Calendar, Globe, CalendarCheck, MessageSquare, Bug, HelpCircle, PlayCircle, Shield,
    MonitorPlay, MessagesSquare, ChevronDown
} from 'lucide-react';
import type { UserRole } from '../../../types/auth.types';
import { useStore } from '../../../store/useStore';
import { db } from '../../../lib/firebase';
import './Sidebar.css';

import mLabLogo from '../../../assets/logo/mlab_logo_white.png';

interface SidebarProps {
    role?: UserRole;
    currentNav?: string;
    setCurrentNav?: (nav: any) => void;
    onLogout: () => void;
    alerts?: Record<string, number>;
}

interface NavItem {
    id: string;
    label: string;
    icon: any;
    path: string;
}

interface NavGroup {
    id: string;
    title?: string;
    collapsible?: boolean;
    defaultCollapsed?: boolean;
    items: NavItem[];
}

export const Sidebar: React.FC<SidebarProps> = ({ role, currentNav, setCurrentNav, onLogout, alerts }) => {
    const navigate = useNavigate();
    const location = useLocation();
    const [searchParams, setSearchParams] = useSearchParams();

    const { settings, staff = [], cohorts = [], learners = [], fetchStaff, fetchCohorts, fetchLearners } = useStore();
    const user = useStore((state) => state.user);

    const activeRole = (role || user?.role || '').toLowerCase();
    const isAssistant = ['assistant_facilitator', 'support_facilitator', 'supportfacilitator'].includes(activeRole);

    const currentStaffDoc = useMemo(() => {
        if (!user) return null;
        return staff.find(s =>
            s.authUid === user?.uid ||
            (s.email && user?.email && s.email.toLowerCase() === user.email.toLowerCase()) ||
            s.id === user?.uid
        );
    }, [staff, user]);

    // STRICT AUTHORIZED LOGBOOK EVALUATOR EVALUATION
    const isMentor = useMemo(() => {
        const userIsMentorExplicit = (user as any)?.isMentor;
        const userCanVerify = (user as any)?.canVerifyLogbooks === true;
        const roleFlag = activeRole === 'mentor';
        const secondaryFlag = Array.isArray((user as any)?.secondaryRoles) && (user as any).secondaryRoles.includes('mentor');

        if (typeof userIsMentorExplicit === 'boolean') {
            return userIsMentorExplicit || userCanVerify || roleFlag || secondaryFlag;
        }

        const staffFlag = (currentStaffDoc as any)?.isMentor === true || (currentStaffDoc as any)?.isMentor === 'true' || (currentStaffDoc as any)?.canVerifyLogbooks === true;

        return staffFlag || roleFlag || secondaryFlag;
    }, [user, currentStaffDoc, activeRole]);

    const urlTab = searchParams.get('tab');
    const activeTabId = urlTab || currentNav || 'dashboard';

    const [internalCoachingAlerts, setInternalCoachingAlerts] = useState(0);
    const [internalCommunityAlerts, setInternalCommunityAlerts] = useState(0);

    // Persisted collapsed group state per role
    const storageKey = `mlab_sidebar_groups_${activeRole || 'default'}`;
    const [collapsedGroups, setCollapsedGroups] = useState<Record<string, boolean>>(() => {
        try {
            const saved = localStorage.getItem(storageKey);
            return saved ? JSON.parse(saved) : {};
        } catch {
            return {};
        }
    });

    useEffect(() => {
        try {
            const saved = localStorage.getItem(storageKey);
            setCollapsedGroups(saved ? JSON.parse(saved) : {});
        } catch {
            setCollapsedGroups({});
        }
    }, [storageKey]);

    const toggleGroup = (groupId: string, currentlyCollapsed: boolean) => {
        setCollapsedGroups(prev => {
            const next = { ...prev, [groupId]: !currentlyCollapsed };
            try {
                localStorage.setItem(storageKey, JSON.stringify(next));
            } catch { }
            return next;
        });
    };

    // Resolve all Cohort IDs relevant to the logged-in user
    const userCohortIds = useMemo(() => {
        if (!user?.uid) return [];
        const ids = new Set<string>();

        if ((user as any)?.cohortId) ids.add((user as any).cohortId);

        const myLearnerDoc = learners.find((l: any) =>
            l.authUid === user.uid ||
            l.id === user.uid ||
            (l.idNumber && (user as any)?.idNumber && l.idNumber === (user as any).idNumber)
        );
        if (myLearnerDoc?.cohortId) ids.add(myLearnerDoc.cohortId);

        const myStaffDoc = staff.find(s => s.authUid === user?.uid || s.email === user?.email || s.id === user?.uid);
        const myStaffId = myStaffDoc?.id;
        cohorts.forEach(c => {
            if (
                c.facilitatorId === user.uid || c.facilitatorId === myStaffId ||
                c.supportFacilitatorId === user.uid || c.supportFacilitatorId === myStaffId ||
                c.assessorId === user.uid || c.assessorId === myStaffId
            ) {
                ids.add(c.id);
            }
        });

        const paramCohort = searchParams.get('cohortId');
        if (paramCohort) ids.add(paramCohort);

        return Array.from(ids);
    }, [user, learners, cohorts, staff, searchParams]);

    // Hydrate store datasets if missing
    useEffect(() => {
        if (staff.length === 0 && fetchStaff) fetchStaff();
        if (cohorts.length === 0 && fetchCohorts) fetchCohorts();
        if (learners.length === 0 && fetchLearners) fetchLearners();
    }, [staff.length, cohorts.length, learners.length, fetchStaff, fetchCohorts, fetchLearners]);

    // Real-time Community Unread Messages Listener
    useEffect(() => {
        if (!user?.uid || userCohortIds.length === 0) {
            setInternalCommunityAlerts(0);
            return;
        }

        const targetCohorts = userCohortIds.slice(0, 30);
        const q = query(
            collection(db, 'community_messages'),
            where('cohortId', 'in', targetCohorts),
            limit(200)
        );

        const unsub = onSnapshot(q, (snap) => {
            let count = 0;
            const getStoredTimestamp = (channelId: string) => {
                try {
                    const raw = localStorage.getItem(`mlab_last_read_${user.uid}`);
                    if (raw) return JSON.parse(raw)[channelId] || 0;
                } catch { }
                return 0;
            };

            snap.docs.forEach((docSnap) => {
                const data = docSnap.data();
                if (data.senderId === user.uid) return;

                const msgTime = data.createdAt?.seconds
                    ? data.createdAt.seconds * 1000
                    : (data.createdAt?.toDate ? data.createdAt.toDate().getTime() : 0);
                const channelId = data.channelId;
                if (!channelId) return;

                const lastRead = getStoredTimestamp(channelId);
                if (msgTime > lastRead) {
                    count++;
                }
            });

            setInternalCommunityAlerts(count);
        }, (err) => {
            console.warn("Sidebar community alerts listener error:", err);
        });

        return () => unsub();
    }, [user?.uid, userCohortIds]);

    // Real-time Coaching Alert Listener for both Staff and Learners
    useEffect(() => {
        if (!user?.uid) return;

        const isSuperAdmin = (user as any)?.isSuperAdmin === true || activeRole.includes('super');
        const isAdmin = activeRole.includes('admin');
        const isStaffUser = ['admin', 'assistant_admin', 'super_admin', 'superadmin', 'facilitator', 'assistant_facilitator', 'assessor', 'moderator'].includes(activeRole) || isSuperAdmin;

        const myStaffDoc = staff.find(s => s.authUid === user?.uid || s.email === user?.email || s.id === user?.uid);
        const myStaffId = myStaffDoc?.id;
        const myEmail = user?.email?.toLowerCase();

        const myCohortIds = cohorts
            .filter(c =>
                c.facilitatorId === user.uid || c.facilitatorId === myStaffId ||
                c.supportFacilitatorId === user.uid || c.supportFacilitatorId === myStaffId ||
                c.assessorId === user.uid || c.assessorId === myStaffId
            )
            .map(c => c.id);

        const myLearnerIdentifiers = new Set<string>();
        learners.forEach(l => {
            if (l.cohortId && myCohortIds.includes(l.cohortId)) {
                if (l.id) myLearnerIdentifiers.add(l.id);
                if (l.idNumber) myLearnerIdentifiers.add(l.idNumber);
                if ((l as any).learnerId) myLearnerIdentifiers.add((l as any).learnerId);
            }
        });

        const q = query(
            collection(db, 'coaching_sessions'),
            where('status', 'in', ['requested', 'pending_notes', 'scheduled'])
        );

        const unsub = onSnapshot(q, (snap) => {
            let count = 0;
            const nowMs = Date.now();

            snap.docs.forEach((docSnap) => {
                const data = docSnap.data();
                const facId = data.facilitatorId;
                const assId = data.assessorId;
                const hostId = data.hostId;
                const learnerId = data.learnerId;
                const hostEmail = (data.hostEmail || data.facilitatorEmail || '').toLowerCase();
                const cohortId = data.cohortId;

                const isRelevantToUser = isStaffUser ? (
                    isSuperAdmin ||
                    isAdmin ||
                    facId === user.uid || (myStaffId && facId === myStaffId) ||
                    assId === user.uid || (myStaffId && assId === myStaffId) ||
                    hostId === user.uid || (myStaffId && hostId === myStaffId) ||
                    (hostEmail && myEmail && hostEmail === myEmail) ||
                    (cohortId && myCohortIds.includes(cohortId)) ||
                    (learnerId && myLearnerIdentifiers.has(learnerId))
                ) : (
                    data.learnerId === user.uid ||
                    (myEmail && data.learnerEmail?.toLowerCase() === myEmail) ||
                    ((user as any)?.idNumber && data.learnerId === (user as any).idNumber)
                );

                const sessionTime = new Date(data.dateTime).getTime();
                const isPast = sessionTime < nowMs;
                const needsLink = !data.meetLink || data.requiresManualLink;

                const isActionRequired = isStaffUser ? (
                    data.status === 'pending_notes' ||
                    data.status === 'requested' ||
                    (data.status === 'scheduled' && (isPast || needsLink))
                ) : (
                    data.status === 'scheduled' ||
                    data.status === 'requested'
                );

                if (isRelevantToUser && isActionRequired) count++;
            });

            setInternalCoachingAlerts(count);
        }, (err) => {
            console.error("Coaching alerts listener error:", err);
        });

        return () => unsub();
    }, [user?.uid, user?.email, staff.length, cohorts.length, learners.length, activeRole]);

    const menuGroups: NavGroup[] = useMemo(() => {
        const clean = (items: Array<NavItem | false | undefined | null>): NavItem[] =>
            items.filter((x): x is NavItem => Boolean(x));

        if (isAssistant) {
            return [
                {
                    id: 'core',
                    items: [
                        { id: 'dashboard', label: 'Cohort Overview', icon: LayoutDashboard, path: '/facilitator' },
                    ]
                },
                {
                    id: 'teaching',
                    title: 'Teaching & Delivery',
                    collapsible: true,
                    items: clean([
                        { id: 'attendance', label: 'Attendance Hub', icon: Users, path: '/facilitator/attendance' },
                        { id: 'content', label: 'Content Studio', icon: PlayCircle, path: '/facilitator' },
                        { id: 'assessments', label: 'Portfolio Tracking', icon: ClipboardList, path: '/facilitator/assessments' },
                    ])
                },
                {
                    id: 'engagement',
                    title: 'Support & Workplace',
                    collapsible: true,
                    items: clean([
                        { id: 'coaching', label: 'Support Sessions', icon: MessageSquare, path: '/facilitator' },
                        { id: 'community', label: 'Cohort Community', icon: MessagesSquare, path: '/facilitator' },
                        isMentor && { id: 'workplace-verification', label: 'Workplace Logbooks', icon: Shield, path: '/facilitator' },
                    ])
                },
                {
                    id: 'account',
                    items: [
                        { id: 'profile', label: 'My Profile', icon: UserCircle, path: '/facilitator/profile' },
                    ]
                }
            ].filter(g => g.items.length > 0);
        }

        switch (activeRole) {
            case 'admin':
            case 'assistant_admin':
            case 'super_admin':
            case 'superadmin': {
                const currentUser = user as any;
                const isSuperAdmin = currentUser?.isSuperAdmin === true || activeRole.includes('super');

                const hasPriv = (key: string) => {
                    if (isSuperAdmin) return true;
                    if (!currentUser?.privileges || Object.keys(currentUser.privileges).length === 0) return true;

                    if (key === 'community') {
                        return currentUser.privileges.community !== false && currentUser.privileges.cohorts !== false;
                    }
                    if (key === 'compliance') {
                        return currentUser.privileges.compliance === true || currentUser.privileges.settings === true;
                    }
                    if (key === 'interview-studio') {
                        return currentUser.privileges.learners !== false || currentUser.privileges.studio !== false;
                    }
                    return currentUser.privileges[key] === true;
                };

                const secondary = Array.isArray(currentUser?.secondaryRoles) ? currentUser.secondaryRoles : [];
                const hasAssessorRights = isSuperAdmin || currentUser?.canMarkAssessments === true || secondary.includes('assessor');
                const isAuthorizedLogbooksAdmin = isSuperAdmin || isMentor;

                return [
                    {
                        id: 'core',
                        items: [
                            { id: 'dashboard', label: 'Overview', icon: LayoutDashboard, path: '/admin' },
                        ]
                    },
                    {
                        id: 'people_cohorts',
                        title: 'People & Cohorts',
                        collapsible: true,
                        items: clean([
                            hasPriv('directory') && { id: 'directory', label: 'Master Directory', icon: Users, path: '/admin' },
                            hasPriv('learners') && { id: 'learners', label: 'Course Enrollments', icon: GraduationCap, path: '/admin' },
                            hasPriv('cohorts') && { id: 'cohorts', label: 'Cohorts (Classes)', icon: Layers, path: '/admin' },
                            hasPriv('attendance') && { id: 'attendance', label: 'Attendance Hub', icon: Calendar, path: '/admin' },
                            hasPriv('staff') && { id: 'staff', label: 'Staff Management', icon: UserCheck, path: '/admin' },
                        ])
                    },
                    {
                        id: 'curriculum_assessments',
                        title: 'Curriculum & Grading',
                        collapsible: true,
                        items: clean([
                            hasPriv('qualifications') && { id: 'qualifications', label: 'Qualifications', icon: BookOpen, path: '/admin' },
                            hasPriv('content') && { id: 'content', label: 'Content Studio', icon: PlayCircle, path: '/admin' },
                            hasPriv('assessments') && { id: 'assessments', label: 'Assessments', icon: ClipboardList, path: '/admin' },
                            (isSuperAdmin || hasAssessorRights) && { id: 'marking', label: 'Marking Suite', icon: CheckSquare, path: '/marking' },
                            hasPriv('surveys') && { id: 'surveys', label: 'Surveys & Feedback', icon: HelpCircle, path: '/admin' },
                        ])
                    },
                    {
                        id: 'workplace_community',
                        title: 'Workplace & Support',
                        collapsible: true,
                        items: clean([
                            hasPriv('workplaces') && { id: 'workplaces', label: 'Workplaces', icon: Building2, path: '/admin' },
                            isAuthorizedLogbooksAdmin && { id: 'workplace-verification', label: 'Workplace Logbooks', icon: Shield, path: '/admin' },
                            hasPriv('cohorts') && { id: 'coaching', label: 'Coaching Schedule', icon: MessageSquare, path: '/admin' },
                            hasPriv('community') && { id: 'community', label: 'Cohort Community', icon: MessagesSquare, path: '/admin' },
                            hasPriv('interview-studio') && { id: 'interview-studio', label: 'Interview Studio', icon: MonitorPlay, path: '/admin' },
                            hasPriv('ecosystem') && { id: 'ecosystem', label: 'Ecosystem & Events', icon: Globe, path: '/admin' },
                        ])
                    },
                    {
                        id: 'governance_system',
                        title: 'Governance & System',
                        collapsible: true,
                        defaultCollapsed: true,
                        items: clean([
                            hasPriv('studio') && { id: 'studio', label: 'Certificate Studio', icon: Award, path: '/admin' },
                            (hasPriv('compliance') || hasPriv('settings')) && { id: 'compliance', label: 'QMS & Compliance', icon: ShieldCheck, path: '/admin' },
                            isSuperAdmin && { id: 'access', label: 'Access Control', icon: Key, path: '/admin' },
                            isSuperAdmin && { id: 'crashes', label: 'Bug Tracker', icon: Bug, path: '/admin' },
                        ])
                    },
                    {
                        id: 'account',
                        items: [
                            { id: 'profile', label: 'My Profile', icon: UserCircle, path: '/admin' },
                        ]
                    }
                ].filter(g => g.items.length > 0);
            }

            case 'assessor': {
                return [
                    {
                        id: 'flat',
                        items: clean([
                            { id: 'dashboard', label: 'Marking Queue', icon: CheckSquare, path: '/marking' },
                            { id: 'cohorts', label: 'My Cohorts', icon: Layers, path: '/marking' },
                            { id: 'coaching', label: 'Coaching Schedule', icon: MessageSquare, path: '/marking' },
                            isMentor && { id: 'workplace-verification', label: 'Workplace Verification', icon: Shield, path: '/marking' },
                            { id: 'profile', label: 'My Profile', icon: User, path: '/marking' },
                        ])
                    }
                ];
            }

            case 'moderator': {
                return [
                    {
                        id: 'flat',
                        items: clean([
                            { id: 'dashboard', label: 'QA Queue', icon: ShieldCheck, path: '/moderation' },
                            { id: 'cohorts', label: 'Cohorts', icon: Layers, path: '/moderation' },
                            isMentor && { id: 'workplace-verification', label: 'Workplace Verification', icon: Shield, path: '/moderation' },
                            { id: 'profile', label: 'My Profile', icon: User, path: '/moderation' },
                        ])
                    }
                ];
            }

            case 'facilitator': {
                const facUser = user as any;
                const facHasMarking = facUser?.isSuperAdmin || facUser?.canMarkAssessments === true || facUser?.secondaryRoles?.includes('assessor');

                return [
                    {
                        id: 'core',
                        items: [
                            { id: 'dashboard', label: 'Overview', icon: LayoutDashboard, path: '/facilitator' },
                        ]
                    },
                    {
                        id: 'delivery',
                        title: 'Teaching & Grading',
                        collapsible: true,
                        items: clean([
                            { id: 'attendance', label: 'Attendance', icon: Users, path: '/facilitator/attendance' },
                            { id: 'content', label: 'Content Studio', icon: PlayCircle, path: '/facilitator' },
                            { id: 'assessments', label: 'Assessments', icon: ClipboardList, path: '/facilitator/assessments' },
                            facHasMarking && { id: 'marking', label: 'Marking Suite', icon: CheckSquare, path: '/marking' },
                            { id: 'surveys', label: 'Surveys & Feedback', icon: HelpCircle, path: '/facilitator' },
                        ])
                    },
                    {
                        id: 'support_wil',
                        title: 'Support & Credentials',
                        collapsible: true,
                        items: clean([
                            { id: 'coaching', label: 'Coaching Schedule', icon: MessageSquare, path: '/facilitator' },
                            { id: 'community', label: 'Cohort Community', icon: MessagesSquare, path: '/facilitator' },
                            isMentor && { id: 'workplace-verification', label: 'Workplace Verification', icon: Shield, path: '/facilitator' },
                            { id: 'studio', label: 'Certificate Studio', icon: Award, path: '/facilitator' },
                        ])
                    },
                    {
                        id: 'account',
                        items: [
                            { id: 'profile', label: 'My Profile', icon: UserCircle, path: '/facilitator/profile' },
                        ]
                    }
                ].filter(g => g.items.length > 0);
            }

            case 'mentor':
                return [
                    {
                        id: 'flat',
                        items: [
                            { id: 'workplace-verification', label: 'Mentor Dashboard', icon: LayoutDashboard, path: '/mentor' }
                        ]
                    }
                ];

            case 'learner':
                return [
                    {
                        id: 'learning',
                        title: 'Learning',
                        collapsible: false,
                        items: [
                            { id: 'dashboard', label: 'My Classes', icon: LayoutDashboard, path: '/portal' },
                            { id: 'learning_units', label: 'Content Hub', icon: BookOpen, path: '/portal' },
                            { id: 'attendance', label: 'Attendance Log', icon: CalendarCheck, path: '/portal' },
                        ]
                    },
                    {
                        id: 'support',
                        title: 'Support & Community',
                        collapsible: false,
                        items: [
                            { id: 'coaching', label: 'Coaching & Support', icon: MessageSquare, path: '/portal' },
                            { id: 'community', label: 'Cohort Community', icon: MessagesSquare, path: '/portal' },
                            { id: 'interviews', label: 'Interview Studio', icon: MonitorPlay, path: '/portal' },
                        ]
                    },
                    {
                        id: 'records',
                        title: 'Achievements',
                        collapsible: false,
                        items: [
                            { id: 'certificates', label: 'My Certificates', icon: Award, path: '/portal' },
                            { id: 'profile', label: 'My Profile', icon: User, path: '/portal' },
                        ]
                    }
                ];

            default:
                return [];
        }
    }, [activeRole, isAssistant, isMentor, user]);

    const checkIsActive = (item: NavItem) => {
        const isCurrentBaseRoute = location.pathname === item.path ||
            (location.pathname === '/' && (item.path === '/portal' || item.path === '/admin'));

        if (isCurrentBaseRoute) {
            return activeTabId === item.id;
        }

        if (item.path !== '/admin' && item.path !== '/portal' && item.path !== '/facilitator' && item.path !== '/mentor') {
            return location.pathname.startsWith(item.path);
        }

        return false;
    };

    const getAlertCount = (itemId: string) => {
        if (itemId === 'coaching') return alerts?.coaching ?? internalCoachingAlerts;
        if (itemId === 'community') return alerts?.community ?? internalCommunityAlerts;
        return alerts?.[itemId] || 0;
    };

    const handleNavigation = (item: NavItem) => {
        const isCurrentBaseRoute = location.pathname === item.path ||
            (location.pathname === '/' && (item.path === '/portal' || item.path === '/admin'));

        if (isCurrentBaseRoute && setCurrentNav) {
            setCurrentNav(item.id);
            return;
        }

        if (isCurrentBaseRoute) {
            setSearchParams((prev) => {
                const next = new URLSearchParams(prev);
                next.set('tab', item.id);
                return next;
            }, { replace: true });
        } else {
            const isSubRoute = item.path.includes('/attendance') ||
                item.path.includes('/assessments') ||
                item.path.includes('/profile') ||
                item.path === '/settings';

            if (isSubRoute) {
                navigate(item.path);
            } else {
                navigate(`${item.path}?tab=${item.id}`);
            }
        }
    };

    return (
        <aside className="sidebar">
            <div className="sidebar-header">
                <div className="sidebar-brand-stack">
                    <img height={45} src={(settings as any)?.logoUrl || mLabLogo} alt="Institution Logo" />
                    {activeRole !== 'learner' && (
                        <div className="sidebar-role-tag">
                            {isAssistant ? 'ASSISTANT FACILITATOR' : activeRole?.replace('_', ' ').toUpperCase()}
                        </div>
                    )}
                </div>
            </div>

            <nav className="sidebar-nav">
                {menuGroups.map((group) => {
                    const hasActiveChild = group.items.some(checkIsActive);
                    const rawCollapsed = collapsedGroups[group.id] !== undefined
                        ? collapsedGroups[group.id]
                        : Boolean(group.defaultCollapsed);
                    // Always auto-expand if the user is currently on a route inside this group
                    const isCollapsed = Boolean(group.collapsible && rawCollapsed && !hasActiveChild);

                    const groupAlertCount = group.items.reduce((sum, item) => sum + getAlertCount(item.id), 0);

                    return (
                        <div key={group.id} className="sidebar-group">
                            {group.title && (
                                group.collapsible ? (
                                    <button
                                        type="button"
                                        className={`sidebar-group-header is-collapsible ${hasActiveChild ? 'has-active' : ''}`}
                                        onClick={() => toggleGroup(group.id, isCollapsed)}
                                        aria-expanded={!isCollapsed}
                                    >
                                        <span className="sidebar-group-title">{group.title}</span>
                                        <span className="sidebar-group-meta">
                                            {isCollapsed && groupAlertCount > 0 && (
                                                <span className="sidebar-group-badge">
                                                    {groupAlertCount > 99 ? '99+' : groupAlertCount}
                                                </span>
                                            )}
                                            <ChevronDown
                                                size={13}
                                                className={`sidebar-group-chev ${isCollapsed ? 'is-collapsed' : ''}`}
                                            />
                                        </span>
                                    </button>
                                ) : (
                                    <div className="sidebar-group-header">
                                        <span className="sidebar-group-title">{group.title}</span>
                                    </div>
                                )
                            )}

                            {!isCollapsed && (
                                <div className="sidebar-group-items">
                                    {group.items.map((item) => {
                                        const Icon = item.icon;
                                        const isActive = checkIsActive(item);
                                        const alertCount = getAlertCount(item.id);

                                        return (
                                            <button
                                                key={item.id}
                                                className={`nav-item ${isActive ? 'active' : ''}`}
                                                onClick={() => handleNavigation(item)}
                                            >
                                                <Icon size={19} style={{ flexShrink: 0 }} />
                                                <span style={{ flex: 1, textAlign: 'left', whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>
                                                    {item.label}
                                                </span>

                                                {alertCount > 0 && (
                                                    <span className="nav-badge">
                                                        {alertCount > 99 ? '99+' : alertCount}
                                                    </span>
                                                )}
                                            </button>
                                        );
                                    })}
                                </div>
                            )}
                        </div>
                    );
                })}
            </nav>

            <div className="sidebar-footer">
                {(!['admin', 'assistant_admin'].includes(activeRole || '') || (user as any)?.isSuperAdmin || (user as any)?.privileges?.settings) && (
                    <button
                        className={`nav-item ${currentNav === 'settings' || location.pathname === '/settings' ? 'active' : ''}`}
                        onClick={() => {
                            if (location.pathname === '/admin' && setCurrentNav) {
                                setCurrentNav('settings');
                            } else {
                                navigate('/admin?tab=settings');
                            }
                        }}
                    >
                        <Settings size={19} />
                        <span>Settings</span>
                    </button>
                )}

                <button className="nav-item" style={{ color: '#ef4444' }} onClick={onLogout}>
                    <LogOut size={19} />
                    <span>Logout</span>
                </button>
            </div>
        </aside>
    );
};


// import React, { useEffect, useState, useMemo } from 'react';
// import { useNavigate, useLocation, useSearchParams } from 'react-router-dom';
// import { collection, query, where, onSnapshot, limit } from 'firebase/firestore';
// import {
//     LayoutDashboard, Users, BookOpen, UserCheck,
//     Settings, LogOut, Layers, ShieldCheck,
//     GraduationCap, ClipboardList, CheckSquare, User, UserCircle, Building2,
//     Award, Key, Calendar, Globe, CalendarCheck, MessageSquare, Bug, HelpCircle, PlayCircle, Shield,
//     MonitorPlay, MessagesSquare, ChevronDown
// } from 'lucide-react';
// import type { UserRole } from '../../../types/auth.types';
// import { useStore } from '../../../store/useStore';
// import { db } from '../../../lib/firebase';
// import './Sidebar.css';

// import mLabLogo from '../../../assets/logo/mlab_logo_white.png';

// interface SidebarProps {
//     role?: UserRole;
//     currentNav?: string;
//     setCurrentNav?: (nav: any) => void;
//     onLogout: () => void;
//     alerts?: Record<string, number>;
// }

// interface NavItem {
//     id: string;
//     label: string;
//     icon: any;
//     path: string;
// }

// interface NavGroup {
//     id: string;
//     title?: string;
//     collapsible?: boolean;
//     defaultCollapsed?: boolean;
//     items: NavItem[];
// }

// export const Sidebar: React.FC<SidebarProps> = ({ role, currentNav, setCurrentNav, onLogout, alerts }) => {
//     const navigate = useNavigate();
//     const location = useLocation();
//     const [searchParams, setSearchParams] = useSearchParams();

//     const { settings, staff = [], cohorts = [], learners = [], fetchStaff, fetchCohorts, fetchLearners } = useStore();
//     const user = useStore((state) => state.user);

//     const activeRole = (role || user?.role || '').toLowerCase();
//     const isAssistant = ['assistant_facilitator', 'support_facilitator', 'supportfacilitator'].includes(activeRole);

//     const currentStaffDoc = useMemo(() => {
//         if (!user) return null;
//         return staff.find(s =>
//             s.authUid === user?.uid ||
//             (s.email && user?.email && s.email.toLowerCase() === user.email.toLowerCase()) ||
//             s.id === user?.uid
//         );
//     }, [staff, user]);

//     // STRICT AUTHORIZED LOGBOOK EVALUATOR EVALUATION
//     const isMentor = useMemo(() => {
//         const userIsMentorExplicit = (user as any)?.isMentor;
//         const userCanVerify = (user as any)?.canVerifyLogbooks === true;
//         const roleFlag = activeRole === 'mentor';
//         const secondaryFlag = Array.isArray((user as any)?.secondaryRoles) && (user as any).secondaryRoles.includes('mentor');

//         if (typeof userIsMentorExplicit === 'boolean') {
//             return userIsMentorExplicit || userCanVerify || roleFlag || secondaryFlag;
//         }

//         const staffFlag = (currentStaffDoc as any)?.isMentor === true || (currentStaffDoc as any)?.isMentor === 'true' || (currentStaffDoc as any)?.canVerifyLogbooks === true;

//         return staffFlag || roleFlag || secondaryFlag;
//     }, [user, currentStaffDoc, activeRole]);

//     const urlTab = searchParams.get('tab');
//     const activeTabId = urlTab || currentNav || 'dashboard';

//     const [internalCoachingAlerts, setInternalCoachingAlerts] = useState(0);
//     const [internalCommunityAlerts, setInternalCommunityAlerts] = useState(0);

//     // Persisted collapsed group state per role
//     const storageKey = `mlab_sidebar_groups_${activeRole || 'default'}`;
//     const [collapsedGroups, setCollapsedGroups] = useState<Record<string, boolean>>(() => {
//         try {
//             const saved = localStorage.getItem(storageKey);
//             return saved ? JSON.parse(saved) : {};
//         } catch {
//             return {};
//         }
//     });

//     useEffect(() => {
//         try {
//             const saved = localStorage.getItem(storageKey);
//             setCollapsedGroups(saved ? JSON.parse(saved) : {});
//         } catch {
//             setCollapsedGroups({});
//         }
//     }, [storageKey]);

//     const toggleGroup = (groupId: string, currentlyCollapsed: boolean) => {
//         setCollapsedGroups(prev => {
//             const next = { ...prev, [groupId]: !currentlyCollapsed };
//             try {
//                 localStorage.setItem(storageKey, JSON.stringify(next));
//             } catch { }
//             return next;
//         });
//     };

//     // Resolve all Cohort IDs relevant to the logged-in user
//     const userCohortIds = useMemo(() => {
//         if (!user?.uid) return [];
//         const ids = new Set<string>();

//         if ((user as any)?.cohortId) ids.add((user as any).cohortId);

//         const myLearnerDoc = learners.find((l: any) =>
//             l.authUid === user.uid ||
//             l.id === user.uid ||
//             (l.idNumber && (user as any)?.idNumber && l.idNumber === (user as any).idNumber)
//         );
//         if (myLearnerDoc?.cohortId) ids.add(myLearnerDoc.cohortId);

//         const myStaffDoc = staff.find(s => s.authUid === user?.uid || s.email === user?.email || s.id === user?.uid);
//         const myStaffId = myStaffDoc?.id;
//         cohorts.forEach(c => {
//             if (
//                 c.facilitatorId === user.uid || c.facilitatorId === myStaffId ||
//                 c.supportFacilitatorId === user.uid || c.supportFacilitatorId === myStaffId ||
//                 c.assessorId === user.uid || c.assessorId === myStaffId
//             ) {
//                 ids.add(c.id);
//             }
//         });

//         const paramCohort = searchParams.get('cohortId');
//         if (paramCohort) ids.add(paramCohort);

//         return Array.from(ids);
//     }, [user, learners, cohorts, staff, searchParams]);

//     // Hydrate store datasets if missing
//     useEffect(() => {
//         if (staff.length === 0 && fetchStaff) fetchStaff();
//         if (cohorts.length === 0 && fetchCohorts) fetchCohorts();
//         if (learners.length === 0 && fetchLearners) fetchLearners();
//     }, [staff.length, cohorts.length, learners.length, fetchStaff, fetchCohorts, fetchLearners]);

//     // Real-time Community Unread Messages Listener
//     useEffect(() => {
//         if (!user?.uid || userCohortIds.length === 0) {
//             setInternalCommunityAlerts(0);
//             return;
//         }

//         const targetCohorts = userCohortIds.slice(0, 30);
//         const q = query(
//             collection(db, 'community_messages'),
//             where('cohortId', 'in', targetCohorts),
//             limit(200)
//         );

//         const unsub = onSnapshot(q, (snap) => {
//             let count = 0;
//             const getStoredTimestamp = (channelId: string) => {
//                 try {
//                     const raw = localStorage.getItem(`mlab_last_read_${user.uid}`);
//                     if (raw) return JSON.parse(raw)[channelId] || 0;
//                 } catch { }
//                 return 0;
//             };

//             snap.docs.forEach((docSnap) => {
//                 const data = docSnap.data();
//                 if (data.senderId === user.uid) return;

//                 const msgTime = data.createdAt?.seconds
//                     ? data.createdAt.seconds * 1000
//                     : (data.createdAt?.toDate ? data.createdAt.toDate().getTime() : 0);
//                 const channelId = data.channelId;
//                 if (!channelId) return;

//                 const lastRead = getStoredTimestamp(channelId);
//                 if (msgTime > lastRead) {
//                     count++;
//                 }
//             });

//             setInternalCommunityAlerts(count);
//         }, (err) => {
//             console.warn("Sidebar community alerts listener error:", err);
//         });

//         return () => unsub();
//     }, [user?.uid, userCohortIds]);

//     // Real-time Coaching Alert Listener for both Staff and Learners
//     useEffect(() => {
//         if (!user?.uid) return;

//         const isSuperAdmin = (user as any)?.isSuperAdmin === true || activeRole.includes('super');
//         const isAdmin = activeRole.includes('admin');
//         const isStaffUser = ['admin', 'assistant_admin', 'super_admin', 'superadmin', 'facilitator', 'assistant_facilitator', 'assessor', 'moderator'].includes(activeRole) || isSuperAdmin;

//         const myStaffDoc = staff.find(s => s.authUid === user?.uid || s.email === user?.email || s.id === user?.uid);
//         const myStaffId = myStaffDoc?.id;
//         const myEmail = user?.email?.toLowerCase();

//         const myCohortIds = cohorts
//             .filter(c =>
//                 c.facilitatorId === user.uid || c.facilitatorId === myStaffId ||
//                 c.supportFacilitatorId === user.uid || c.supportFacilitatorId === myStaffId ||
//                 c.assessorId === user.uid || c.assessorId === myStaffId
//             )
//             .map(c => c.id);

//         const myLearnerIdentifiers = new Set<string>();
//         learners.forEach(l => {
//             if (l.cohortId && myCohortIds.includes(l.cohortId)) {
//                 if (l.id) myLearnerIdentifiers.add(l.id);
//                 if (l.idNumber) myLearnerIdentifiers.add(l.idNumber);
//                 if ((l as any).learnerId) myLearnerIdentifiers.add((l as any).learnerId);
//             }
//         });

//         const q = query(
//             collection(db, 'coaching_sessions'),
//             where('status', 'in', ['requested', 'pending_notes', 'scheduled'])
//         );

//         const unsub = onSnapshot(q, (snap) => {
//             let count = 0;
//             const nowMs = Date.now();

//             snap.docs.forEach((docSnap) => {
//                 const data = docSnap.data();
//                 const facId = data.facilitatorId;
//                 const assId = data.assessorId;
//                 const hostId = data.hostId;
//                 const learnerId = data.learnerId;
//                 const hostEmail = (data.hostEmail || data.facilitatorEmail || '').toLowerCase();
//                 const cohortId = data.cohortId;

//                 const isRelevantToUser = isStaffUser ? (
//                     isSuperAdmin ||
//                     isAdmin ||
//                     facId === user.uid || (myStaffId && facId === myStaffId) ||
//                     assId === user.uid || (myStaffId && assId === myStaffId) ||
//                     hostId === user.uid || (myStaffId && hostId === myStaffId) ||
//                     (hostEmail && myEmail && hostEmail === myEmail) ||
//                     (cohortId && myCohortIds.includes(cohortId)) ||
//                     (learnerId && myLearnerIdentifiers.has(learnerId))
//                 ) : (
//                     data.learnerId === user.uid ||
//                     (myEmail && data.learnerEmail?.toLowerCase() === myEmail) ||
//                     ((user as any)?.idNumber && data.learnerId === (user as any).idNumber)
//                 );

//                 const sessionTime = new Date(data.dateTime).getTime();
//                 const isPast = sessionTime < nowMs;
//                 const needsLink = !data.meetLink || data.requiresManualLink;

//                 const isActionRequired = isStaffUser ? (
//                     data.status === 'pending_notes' ||
//                     data.status === 'requested' ||
//                     (data.status === 'scheduled' && (isPast || needsLink))
//                 ) : (
//                     data.status === 'scheduled' ||
//                     data.status === 'requested'
//                 );

//                 if (isRelevantToUser && isActionRequired) count++;
//             });

//             setInternalCoachingAlerts(count);
//         }, (err) => {
//             console.error("Coaching alerts listener error:", err);
//         });

//         return () => unsub();
//     }, [user?.uid, user?.email, staff.length, cohorts.length, learners.length, activeRole]);

//     const menuGroups: NavGroup[] = useMemo(() => {
//         const clean = (items: Array<NavItem | false | undefined | null>): NavItem[] =>
//             items.filter((x): x is NavItem => Boolean(x));

//         if (isAssistant) {
//             return [
//                 {
//                     id: 'core',
//                     items: [
//                         { id: 'dashboard', label: 'Cohort Overview', icon: LayoutDashboard, path: '/facilitator' },
//                     ]
//                 },
//                 {
//                     id: 'teaching',
//                     title: 'Teaching & Delivery',
//                     collapsible: true,
//                     items: clean([
//                         { id: 'attendance', label: 'Attendance Hub', icon: Users, path: '/facilitator/attendance' },
//                         { id: 'content', label: 'Content Studio', icon: PlayCircle, path: '/facilitator' },
//                         { id: 'assessments', label: 'Portfolio Tracking', icon: ClipboardList, path: '/facilitator/assessments' },
//                     ])
//                 },
//                 {
//                     id: 'engagement',
//                     title: 'Support & Workplace',
//                     collapsible: true,
//                     items: clean([
//                         { id: 'coaching', label: 'Support Sessions', icon: MessageSquare, path: '/facilitator' },
//                         { id: 'community', label: 'Cohort Community', icon: MessagesSquare, path: '/facilitator' },
//                         isMentor && { id: 'workplace-verification', label: 'Workplace Logbooks', icon: Shield, path: '/facilitator' },
//                     ])
//                 },
//                 {
//                     id: 'account',
//                     items: [
//                         { id: 'profile', label: 'My Profile', icon: UserCircle, path: '/facilitator/profile' },
//                     ]
//                 }
//             ].filter(g => g.items.length > 0);
//         }

//         switch (activeRole) {
//             case 'admin':
//             case 'assistant_admin':
//             case 'super_admin':
//             case 'superadmin': {
//                 const currentUser = user as any;
//                 const isSuperAdmin = currentUser?.isSuperAdmin === true || activeRole.includes('super');

//                 const hasPriv = (key: string) => {
//                     if (isSuperAdmin) return true;
//                     if (!currentUser?.privileges || Object.keys(currentUser.privileges).length === 0) return true;

//                     if (key === 'community') {
//                         return currentUser.privileges.community !== false && currentUser.privileges.cohorts !== false;
//                     }
//                     if (key === 'compliance') {
//                         return currentUser.privileges.compliance === true || currentUser.privileges.settings === true;
//                     }
//                     return currentUser.privileges[key] === true;
//                 };

//                 const secondary = Array.isArray(currentUser?.secondaryRoles) ? currentUser.secondaryRoles : [];
//                 const hasAssessorRights = isSuperAdmin || currentUser?.canMarkAssessments === true || secondary.includes('assessor');
//                 const isAuthorizedLogbooksAdmin = isSuperAdmin || isMentor;

//                 return [
//                     {
//                         id: 'core',
//                         items: [
//                             { id: 'dashboard', label: 'Overview', icon: LayoutDashboard, path: '/admin' },
//                         ]
//                     },
//                     {
//                         id: 'people_cohorts',
//                         title: 'People & Cohorts',
//                         collapsible: true,
//                         items: clean([
//                             hasPriv('directory') && { id: 'directory', label: '00000Directory', icon: Users, path: '/admin' },
//                             hasPriv('learners') && { id: 'learners', label: 'Course Enrollments', icon: GraduationCap, path: '/admin' },
//                             hasPriv('cohorts') && { id: 'cohorts', label: 'Cohorts (Classes)', icon: Layers, path: '/admin' },
//                             hasPriv('attendance') && { id: 'attendance', label: 'Attendance Hub', icon: Calendar, path: '/admin' },
//                             hasPriv('staff') && { id: 'staff', label: 'Staff Management', icon: UserCheck, path: '/admin' },
//                         ])
//                     },
//                     {
//                         id: 'curriculum_assessments',
//                         title: 'Curriculum & Grading',
//                         collapsible: true,
//                         items: clean([
//                             hasPriv('qualifications') && { id: 'qualifications', label: 'Qualifications', icon: BookOpen, path: '/admin' },
//                             hasPriv('content') && { id: 'content', label: 'Content Studio', icon: PlayCircle, path: '/admin' },
//                             hasPriv('assessments') && { id: 'assessments', label: 'Assessments', icon: ClipboardList, path: '/admin' },
//                             (isSuperAdmin || hasAssessorRights) && { id: 'marking', label: 'Marking Suite', icon: CheckSquare, path: '/marking' },
//                             hasPriv('surveys') && { id: 'surveys', label: 'Surveys & Feedback', icon: HelpCircle, path: '/admin' },
//                         ])
//                     },
//                     {
//                         id: 'workplace_community',
//                         title: 'Workplace & Support',
//                         collapsible: true,
//                         items: clean([
//                             hasPriv('workplaces') && { id: 'workplaces', label: 'Workplaces', icon: Building2, path: '/admin' },
//                             isAuthorizedLogbooksAdmin && { id: 'workplace-verification', label: 'Workplace Logbooks', icon: Shield, path: '/admin' },
//                             hasPriv('cohorts') && { id: 'coaching', label: 'Coaching Schedule', icon: MessageSquare, path: '/admin' },
//                             hasPriv('community') && { id: 'community', label: 'Cohort Community', icon: MessagesSquare, path: '/admin' },
//                             hasPriv('ecosystem') && { id: 'ecosystem', label: 'Ecosystem & Events', icon: Globe, path: '/admin' },
//                         ])
//                     },
//                     {
//                         id: 'governance_system',
//                         title: 'Governance & System',
//                         collapsible: true,
//                         defaultCollapsed: true,
//                         items: clean([
//                             hasPriv('studio') && { id: 'studio', label: 'Certificate Studio', icon: Award, path: '/admin' },
//                             (hasPriv('compliance') || hasPriv('settings')) && { id: 'compliance', label: 'QMS & Compliance', icon: ShieldCheck, path: '/admin' },
//                             isSuperAdmin && { id: 'access', label: 'Access Control', icon: Key, path: '/admin' },
//                             isSuperAdmin && { id: 'crashes', label: 'Bug Tracker', icon: Bug, path: '/admin' },
//                         ])
//                     },
//                     {
//                         id: 'account',
//                         items: [
//                             { id: 'profile', label: 'My Profile', icon: UserCircle, path: '/admin' },
//                         ]
//                     }
//                 ].filter(g => g.items.length > 0);
//             }

//             case 'assessor': {
//                 return [
//                     {
//                         id: 'flat',
//                         items: clean([
//                             { id: 'dashboard', label: 'Marking Queue', icon: CheckSquare, path: '/marking' },
//                             { id: 'cohorts', label: 'My Cohorts', icon: Layers, path: '/marking' },
//                             { id: 'coaching', label: 'Coaching Schedule', icon: MessageSquare, path: '/marking' },
//                             isMentor && { id: 'workplace-verification', label: 'Workplace Verification', icon: Shield, path: '/marking' },
//                             { id: 'profile', label: 'My Profile', icon: User, path: '/marking' },
//                         ])
//                     }
//                 ];
//             }

//             case 'moderator': {
//                 return [
//                     {
//                         id: 'flat',
//                         items: clean([
//                             { id: 'dashboard', label: 'QA Queue', icon: ShieldCheck, path: '/moderation' },
//                             { id: 'cohorts', label: 'Cohorts', icon: Layers, path: '/moderation' },
//                             isMentor && { id: 'workplace-verification', label: 'Workplace Verification', icon: Shield, path: '/moderation' },
//                             { id: 'profile', label: 'My Profile', icon: User, path: '/moderation' },
//                         ])
//                     }
//                 ];
//             }

//             case 'facilitator': {
//                 const facUser = user as any;
//                 const facHasMarking = facUser?.isSuperAdmin || facUser?.canMarkAssessments === true || facUser?.secondaryRoles?.includes('assessor');

//                 return [
//                     {
//                         id: 'core',
//                         items: [
//                             { id: 'dashboard', label: 'Overview', icon: LayoutDashboard, path: '/facilitator' },
//                         ]
//                     },
//                     {
//                         id: 'delivery',
//                         title: 'Teaching & Grading',
//                         collapsible: true,
//                         items: clean([
//                             { id: 'attendance', label: 'Attendance', icon: Users, path: '/facilitator/attendance' },
//                             { id: 'content', label: 'Content Studio', icon: PlayCircle, path: '/facilitator' },
//                             { id: 'assessments', label: 'Assessments', icon: ClipboardList, path: '/facilitator/assessments' },
//                             facHasMarking && { id: 'marking', label: 'Marking Suite', icon: CheckSquare, path: '/marking' },
//                             { id: 'surveys', label: 'Surveys & Feedback', icon: HelpCircle, path: '/facilitator' },
//                         ])
//                     },
//                     {
//                         id: 'support_wil',
//                         title: 'Support & Credentials',
//                         collapsible: true,
//                         items: clean([
//                             { id: 'coaching', label: 'Coaching Schedule', icon: MessageSquare, path: '/facilitator' },
//                             { id: 'community', label: 'Cohort Community', icon: MessagesSquare, path: '/facilitator' },
//                             isMentor && { id: 'workplace-verification', label: 'Workplace Verification', icon: Shield, path: '/facilitator' },
//                             { id: 'studio', label: 'Certificate Studio', icon: Award, path: '/facilitator' },
//                         ])
//                     },
//                     {
//                         id: 'account',
//                         items: [
//                             { id: 'profile', label: 'My Profile', icon: UserCircle, path: '/facilitator/profile' },
//                         ]
//                     }
//                 ].filter(g => g.items.length > 0);
//             }

//             case 'mentor':
//                 return [
//                     {
//                         id: 'flat',
//                         items: [
//                             { id: 'workplace-verification', label: 'Mentor Dashboard', icon: LayoutDashboard, path: '/mentor' }
//                         ]
//                     }
//                 ];

//             case 'learner':
//                 return [
//                     {
//                         id: 'learning',
//                         title: 'Learning',
//                         collapsible: false,
//                         items: [
//                             { id: 'dashboard', label: 'My Dashboard', icon: LayoutDashboard, path: '/portal' },
//                             { id: 'learning_units', label: 'Content Hub', icon: BookOpen, path: '/portal' },
//                             { id: 'attendance', label: 'Attendance Log', icon: CalendarCheck, path: '/portal' },
//                         ]
//                     },
//                     {
//                         id: 'support',
//                         title: 'Support & Community',
//                         collapsible: false,
//                         items: [
//                             { id: 'coaching', label: 'Coaching & Support', icon: MessageSquare, path: '/portal' },
//                             { id: 'community', label: 'Cohort Community', icon: MessagesSquare, path: '/portal' },
//                             // { id: 'interviews', label: 'Interview Studio', icon: MonitorPlay, path: '/portal' },
//                         ]
//                     },
//                     {
//                         id: 'records',
//                         title: 'Achievements',
//                         collapsible: false,
//                         items: [
//                             { id: 'certificates', label: 'My Certificates', icon: Award, path: '/portal' },
//                             { id: 'profile', label: 'My Profile', icon: User, path: '/portal' },
//                         ]
//                     }
//                 ];

//             default:
//                 return [];
//         }
//     }, [activeRole, isAssistant, isMentor, user]);

//     const checkIsActive = (item: NavItem) => {
//         const isCurrentBaseRoute = location.pathname === item.path ||
//             (location.pathname === '/' && (item.path === '/portal' || item.path === '/admin'));

//         if (isCurrentBaseRoute) {
//             return activeTabId === item.id;
//         }

//         if (item.path !== '/admin' && item.path !== '/portal' && item.path !== '/facilitator' && item.path !== '/mentor') {
//             return location.pathname.startsWith(item.path);
//         }

//         return false;
//     };

//     const getAlertCount = (itemId: string) => {
//         if (itemId === 'coaching') return alerts?.coaching ?? internalCoachingAlerts;
//         if (itemId === 'community') return alerts?.community ?? internalCommunityAlerts;
//         return alerts?.[itemId] || 0;
//     };

//     const handleNavigation = (item: NavItem) => {
//         if (setCurrentNav) {
//             setCurrentNav(item.id);
//             return;
//         }

//         const isCurrentBaseRoute = location.pathname === item.path ||
//             (location.pathname === '/' && (item.path === '/portal' || item.path === '/admin'));

//         if (isCurrentBaseRoute) {
//             setSearchParams((prev) => {
//                 const next = new URLSearchParams(prev);
//                 next.set('tab', item.id);
//                 return next;
//             }, { replace: true });
//         } else {
//             const isSubRoute = item.path.includes('/attendance') ||
//                 item.path.includes('/assessments') ||
//                 item.path.includes('/profile') ||
//                 item.path === '/settings';

//             if (isSubRoute) {
//                 navigate(item.path);
//             } else {
//                 navigate(`${item.path}?tab=${item.id}`);
//             }
//         }
//     };

//     return (
//         <aside className="sidebar">
//             <div className="sidebar-header">
//                 <div className="sidebar-brand-stack">
//                     <img height={45} src={(settings as any)?.logoUrl || mLabLogo} alt="Institution Logo" />
//                     {activeRole !== 'learner' && (
//                         <div className="sidebar-role-tag">
//                             {isAssistant ? 'ASSISTANT FACILITATOR' : activeRole?.replace('_', ' ').toUpperCase()}
//                         </div>
//                     )}
//                 </div>
//             </div>

//             <nav className="sidebar-nav">
//                 {menuGroups.map((group) => {
//                     const hasActiveChild = group.items.some(checkIsActive);
//                     const rawCollapsed = collapsedGroups[group.id] !== undefined
//                         ? collapsedGroups[group.id]
//                         : Boolean(group.defaultCollapsed);
//                     // Always auto-expand if the user is currently on a route inside this group
//                     const isCollapsed = Boolean(group.collapsible && rawCollapsed && !hasActiveChild);

//                     const groupAlertCount = group.items.reduce((sum, item) => sum + getAlertCount(item.id), 0);

//                     return (
//                         <div key={group.id} className="sidebar-group">
//                             {group.title && (
//                                 group.collapsible ? (
//                                     <button
//                                         type="button"
//                                         className={`sidebar-group-header is-collapsible ${hasActiveChild ? 'has-active' : ''}`}
//                                         onClick={() => toggleGroup(group.id, isCollapsed)}
//                                         aria-expanded={!isCollapsed}
//                                     >
//                                         <span className="sidebar-group-title">{group.title}</span>
//                                         <span className="sidebar-group-meta">
//                                             {isCollapsed && groupAlertCount > 0 && (
//                                                 <span className="sidebar-group-badge">
//                                                     {groupAlertCount > 99 ? '99+' : groupAlertCount}
//                                                 </span>
//                                             )}
//                                             <ChevronDown
//                                                 size={13}
//                                                 className={`sidebar-group-chev ${isCollapsed ? 'is-collapsed' : ''}`}
//                                             />
//                                         </span>
//                                     </button>
//                                 ) : (
//                                     <div className="sidebar-group-header">
//                                         <span className="sidebar-group-title">{group.title}</span>
//                                     </div>
//                                 )
//                             )}

//                             {!isCollapsed && (
//                                 <div className="sidebar-group-items">
//                                     {group.items.map((item) => {
//                                         const Icon = item.icon;
//                                         const isActive = checkIsActive(item);
//                                         const alertCount = getAlertCount(item.id);

//                                         return (
//                                             <button
//                                                 key={item.id}
//                                                 className={`nav-item ${isActive ? 'active' : ''}`}
//                                                 onClick={() => handleNavigation(item)}
//                                             >
//                                                 <Icon size={19} style={{ flexShrink: 0 }} />
//                                                 <span style={{ flex: 1, textAlign: 'left', whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>
//                                                     {item.label}
//                                                 </span>

//                                                 {alertCount > 0 && (
//                                                     <span className="nav-badge">
//                                                         {alertCount > 99 ? '99+' : alertCount}
//                                                     </span>
//                                                 )}
//                                             </button>
//                                         );
//                                     })}
//                                 </div>
//                             )}
//                         </div>
//                     );
//                 })}
//             </nav>

//             <div className="sidebar-footer">
//                 {(!['admin', 'assistant_admin'].includes(activeRole || '') || (user as any)?.isSuperAdmin || (user as any)?.privileges?.settings) && (
//                     <button className={`nav-item ${currentNav === 'settings' || location.pathname === '/settings' ? 'active' : ''}`} onClick={() => { if (setCurrentNav) setCurrentNav('settings'); navigate('/settings'); }}>
//                         <Settings size={19} />
//                         <span>Settings</span>
//                     </button>
//                 )}

//                 <button className="nav-item" style={{ color: '#ef4444' }} onClick={onLogout}>
//                     <LogOut size={19} />
//                     <span>Logout</span>
//                 </button>
//             </div>
//         </aside>
//     );
// };



// // import React, { useEffect, useState, useMemo } from 'react';
// // import { useNavigate, useLocation, useSearchParams } from 'react-router-dom';
// // import { collection, query, where, onSnapshot, limit } from 'firebase/firestore';
// // import {
// //     LayoutDashboard, Users, BookOpen, UserCheck,
// //     Settings, LogOut, Layers, ShieldCheck,
// //     GraduationCap, ClipboardList, CheckSquare, User, UserCircle, Building2,
// //     Award, Key, Calendar, Globe, CalendarCheck, MessageSquare, Bug, HelpCircle, PlayCircle, Shield,
// //     MonitorPlay, MessagesSquare
// // } from 'lucide-react';
// // import type { UserRole } from '../../../types/auth.types';
// // import { useStore } from '../../../store/useStore';
// // import { db } from '../../../lib/firebase';
// // import './Sidebar.css';

// // import mLabLogo from '../../../assets/logo/mlab_logo_white.png';

// // interface SidebarProps {
// //     role?: UserRole;
// //     currentNav?: string;
// //     setCurrentNav?: (nav: any) => void;
// //     onLogout: () => void;
// //     alerts?: Record<string, number>;
// // }

// // export const Sidebar: React.FC<SidebarProps> = ({ role, currentNav, setCurrentNav, onLogout, alerts }) => {
// //     const navigate = useNavigate();
// //     const location = useLocation();
// //     const [searchParams, setSearchParams] = useSearchParams();

// //     const { settings, staff = [], cohorts = [], learners = [], fetchStaff, fetchCohorts, fetchLearners } = useStore();
// //     const user = useStore((state) => state.user);

// //     const activeRole = (role || user?.role || '').toLowerCase();
// //     const isAssistant = ['assistant_facilitator', 'support_facilitator', 'supportfacilitator'].includes(activeRole);

// //     const currentStaffDoc = useMemo(() => {
// //         if (!user) return null;
// //         return staff.find(s =>
// //             s.authUid === user?.uid ||
// //             (s.email && user?.email && s.email.toLowerCase() === user.email.toLowerCase()) ||
// //             s.id === user?.uid
// //         );
// //     }, [staff, user]);

// //     // 🚀 STRICT AUTHORIZED LOGBOOK EVALUATOR EVALUATION
// //     const isMentor = useMemo(() => {
// //         const userIsMentorExplicit = (user as any)?.isMentor;
// //         const userCanVerify = (user as any)?.canVerifyLogbooks === true;
// //         const roleFlag = activeRole === 'mentor';
// //         const secondaryFlag = Array.isArray((user as any)?.secondaryRoles) && (user as any).secondaryRoles.includes('mentor');

// //         if (typeof userIsMentorExplicit === 'boolean') {
// //             return userIsMentorExplicit || userCanVerify || roleFlag || secondaryFlag;
// //         }

// //         const staffFlag = (currentStaffDoc as any)?.isMentor === true || (currentStaffDoc as any)?.isMentor === 'true' || (currentStaffDoc as any)?.canVerifyLogbooks === true;

// //         return staffFlag || roleFlag || secondaryFlag;
// //     }, [user, currentStaffDoc, activeRole]);

// //     const urlTab = searchParams.get('tab');
// //     const activeTabId = urlTab || currentNav || 'dashboard';

// //     const [internalCoachingAlerts, setInternalCoachingAlerts] = useState(0);
// //     const [internalCommunityAlerts, setInternalCommunityAlerts] = useState(0);

// //     // Resolve all Cohort IDs relevant to the logged-in user
// //     const userCohortIds = useMemo(() => {
// //         if (!user?.uid) return [];
// //         const ids = new Set<string>();

// //         if ((user as any)?.cohortId) ids.add((user as any).cohortId);

// //         const myLearnerDoc = learners.find((l: any) =>
// //             l.authUid === user.uid ||
// //             l.id === user.uid ||
// //             (l.idNumber && (user as any)?.idNumber && l.idNumber === (user as any).idNumber)
// //         );
// //         if (myLearnerDoc?.cohortId) ids.add(myLearnerDoc.cohortId);

// //         const myStaffDoc = staff.find(s => s.authUid === user?.uid || s.email === user?.email || s.id === user?.uid);
// //         const myStaffId = myStaffDoc?.id;
// //         cohorts.forEach(c => {
// //             if (
// //                 c.facilitatorId === user.uid || c.facilitatorId === myStaffId ||
// //                 c.supportFacilitatorId === user.uid || c.supportFacilitatorId === myStaffId ||
// //                 c.assessorId === user.uid || c.assessorId === myStaffId
// //             ) {
// //                 ids.add(c.id);
// //             }
// //         });

// //         const paramCohort = searchParams.get('cohortId');
// //         if (paramCohort) ids.add(paramCohort);

// //         return Array.from(ids);
// //     }, [user, learners, cohorts, staff, searchParams]);

// //     // Hydrate store datasets if missing
// //     useEffect(() => {
// //         if (staff.length === 0 && fetchStaff) fetchStaff();
// //         if (cohorts.length === 0 && fetchCohorts) fetchCohorts();
// //         if (learners.length === 0 && fetchLearners) fetchLearners();
// //     }, [staff.length, cohorts.length, learners.length, fetchStaff, fetchCohorts, fetchLearners]);

// //     // Real-time Community Unread Messages Listener
// //     useEffect(() => {
// //         if (!user?.uid || userCohortIds.length === 0) {
// //             setInternalCommunityAlerts(0);
// //             return;
// //         }

// //         const targetCohorts = userCohortIds.slice(0, 30);
// //         const q = query(
// //             collection(db, 'community_messages'),
// //             where('cohortId', 'in', targetCohorts),
// //             limit(200)
// //         );

// //         const unsub = onSnapshot(q, (snap) => {
// //             let count = 0;
// //             const getStoredTimestamp = (channelId: string) => {
// //                 try {
// //                     const raw = localStorage.getItem(`mlab_last_read_${user.uid}`);
// //                     if (raw) return JSON.parse(raw)[channelId] || 0;
// //                 } catch { }
// //                 return 0;
// //             };

// //             snap.docs.forEach((docSnap) => {
// //                 const data = docSnap.data();
// //                 if (data.senderId === user.uid) return;

// //                 const msgTime = data.createdAt?.seconds
// //                     ? data.createdAt.seconds * 1000
// //                     : (data.createdAt?.toDate ? data.createdAt.toDate().getTime() : 0);
// //                 const channelId = data.channelId;
// //                 if (!channelId) return;

// //                 const lastRead = getStoredTimestamp(channelId);
// //                 if (msgTime > lastRead) {
// //                     count++;
// //                 }
// //             });

// //             setInternalCommunityAlerts(count);
// //         }, (err) => {
// //             console.warn("Sidebar community alerts listener error:", err);
// //         });

// //         return () => unsub();
// //     }, [user?.uid, userCohortIds]);

// //     // Real-time Coaching Alert Listener for both Staff and Learners
// //     useEffect(() => {
// //         if (!user?.uid) return;

// //         const isSuperAdmin = (user as any)?.isSuperAdmin === true || activeRole.includes('super');
// //         const isAdmin = activeRole.includes('admin');
// //         const isStaffUser = ['admin', 'assistant_admin', 'super_admin', 'superadmin', 'facilitator', 'assistant_facilitator', 'assessor', 'moderator'].includes(activeRole) || isSuperAdmin;

// //         const myStaffDoc = staff.find(s => s.authUid === user?.uid || s.email === user?.email || s.id === user?.uid);
// //         const myStaffId = myStaffDoc?.id;
// //         const myEmail = user?.email?.toLowerCase();

// //         const myCohortIds = cohorts
// //             .filter(c =>
// //                 c.facilitatorId === user.uid || c.facilitatorId === myStaffId ||
// //                 c.supportFacilitatorId === user.uid || c.supportFacilitatorId === myStaffId ||
// //                 c.assessorId === user.uid || c.assessorId === myStaffId
// //             )
// //             .map(c => c.id);

// //         const myLearnerIdentifiers = new Set<string>();
// //         learners.forEach(l => {
// //             if (l.cohortId && myCohortIds.includes(l.cohortId)) {
// //                 if (l.id) myLearnerIdentifiers.add(l.id);
// //                 if (l.idNumber) myLearnerIdentifiers.add(l.idNumber);
// //                 if ((l as any).learnerId) myLearnerIdentifiers.add((l as any).learnerId);
// //             }
// //         });

// //         const q = query(
// //             collection(db, 'coaching_sessions'),
// //             where('status', 'in', ['requested', 'pending_notes', 'scheduled'])
// //         );

// //         const unsub = onSnapshot(q, (snap) => {
// //             let count = 0;
// //             const nowMs = Date.now();

// //             snap.docs.forEach((docSnap) => {
// //                 const data = docSnap.data();
// //                 const facId = data.facilitatorId;
// //                 const assId = data.assessorId;
// //                 const hostId = data.hostId;
// //                 const learnerId = data.learnerId;
// //                 const hostEmail = (data.hostEmail || data.facilitatorEmail || '').toLowerCase();
// //                 const cohortId = data.cohortId;

// //                 const isRelevantToUser = isStaffUser ? (
// //                     isSuperAdmin ||
// //                     isAdmin ||
// //                     facId === user.uid || (myStaffId && facId === myStaffId) ||
// //                     assId === user.uid || (myStaffId && assId === myStaffId) ||
// //                     hostId === user.uid || (myStaffId && hostId === myStaffId) ||
// //                     (hostEmail && myEmail && hostEmail === myEmail) ||
// //                     (cohortId && myCohortIds.includes(cohortId)) ||
// //                     (learnerId && myLearnerIdentifiers.has(learnerId))
// //                 ) : (
// //                     data.learnerId === user.uid ||
// //                     (myEmail && data.learnerEmail?.toLowerCase() === myEmail) ||
// //                     ((user as any)?.idNumber && data.learnerId === (user as any).idNumber)
// //                 );

// //                 const sessionTime = new Date(data.dateTime).getTime();
// //                 const isPast = sessionTime < nowMs;
// //                 const needsLink = !data.meetLink || data.requiresManualLink;

// //                 const isActionRequired = isStaffUser ? (
// //                     data.status === 'pending_notes' ||
// //                     data.status === 'requested' ||
// //                     (data.status === 'scheduled' && (isPast || needsLink))
// //                 ) : (
// //                     data.status === 'scheduled' ||
// //                     data.status === 'requested'
// //                 );

// //                 if (isRelevantToUser && isActionRequired) count++;
// //             });

// //             setInternalCoachingAlerts(count);
// //         }, (err) => {
// //             console.error("Coaching alerts listener error:", err);
// //         });

// //         return () => unsub();
// //     }, [user?.uid, user?.email, staff.length, cohorts.length, learners.length, activeRole]);

// //     const getMenuItems = () => {
// //         if (isAssistant) {
// //             const assistantMenu: any[] = [
// //                 { id: 'dashboard', label: 'Cohort Overview', icon: LayoutDashboard, path: '/facilitator' },
// //                 { id: 'attendance', label: 'Attendance Hub', icon: Users, path: '/facilitator/attendance' },
// //                 { id: 'content', label: 'Content Studio', icon: PlayCircle, path: '/facilitator' },
// //                 { id: 'assessments', label: 'Portfolio Tracking', icon: ClipboardList, path: '/facilitator/assessments' },
// //                 { id: 'coaching', label: 'Support Sessions', icon: MessageSquare, path: '/facilitator' },
// //                 { id: 'community', label: 'Cohort Community', icon: MessagesSquare, path: '/facilitator' }
// //             ];
// //             if (isMentor) {
// //                 assistantMenu.push({ id: 'workplace-verification', label: 'Workplace Logbooks', icon: Shield, path: '/facilitator' });
// //             }
// //             assistantMenu.push({ id: 'profile', label: 'My Profile', icon: UserCircle, path: '/facilitator/profile' });
// //             return assistantMenu;
// //         }

// //         switch (activeRole) {
// //             case 'admin':
// //             case 'assistant_admin':
// //             case 'super_admin':
// //             case 'superadmin': {
// //                 const currentUser = user as any;
// //                 const isSuperAdmin = currentUser?.isSuperAdmin === true || activeRole.includes('super');

// //                 const hasPriv = (key: string) => {
// //                     if (isSuperAdmin) return true;
// //                     if (!currentUser?.privileges || Object.keys(currentUser.privileges).length === 0) return true;

// //                     if (key === 'community') {
// //                         return currentUser.privileges.community !== false && currentUser.privileges.cohorts !== false;
// //                     }
// //                     if (key === 'compliance') {
// //                         return currentUser.privileges.compliance === true || currentUser.privileges.settings === true;
// //                     }
// //                     return currentUser.privileges[key] === true;
// //                 };

// //                 const secondary = Array.isArray(currentUser?.secondaryRoles) ? currentUser.secondaryRoles : [];
// //                 const hasAssessorRights = isSuperAdmin || currentUser?.canMarkAssessments === true || secondary.includes('assessor');

// //                 // 🚀 STRICT GATING: Only SuperAdmins or users with explicit mentor/logbook rights see this item
// //                 const isAuthorizedLogbooksAdmin = isSuperAdmin || isMentor;

// //                 const adminMenu = [
// //                     { id: 'dashboard', label: 'Overview', icon: LayoutDashboard, path: '/admin' },
// //                     hasPriv('directory') && { id: 'directory', label: 'Master Directory', icon: Users, path: '/admin' },
// //                     hasPriv('learners') && { id: 'learners', label: 'Course Enrollments', icon: GraduationCap, path: '/admin' },
// //                     hasPriv('attendance') && { id: 'attendance', label: 'Attendance Hub', icon: Calendar, path: '/admin' },
// //                     hasPriv('ecosystem') && { id: 'ecosystem', label: 'Ecosystem & Events', icon: Globe, path: '/admin' },
// //                     hasPriv('qualifications') && { id: 'qualifications', label: 'Qualifications', icon: BookOpen, path: '/admin' },
// //                     hasPriv('content') && { id: 'content', label: 'Content Studio', icon: PlayCircle, path: '/admin' },
// //                     hasPriv('assessments') && { id: 'assessments', label: 'Assessments', icon: ClipboardList, path: '/admin' },
// //                     hasPriv('surveys') && { id: 'surveys', label: 'Surveys & Feedback', icon: HelpCircle, path: '/admin' },
// //                     (isSuperAdmin || hasAssessorRights) && { id: 'marking', label: 'Marking Suite', icon: CheckSquare, path: '/marking' },
// //                     hasPriv('staff') && { id: 'staff', label: 'Staff Management', icon: UserCheck, path: '/admin' },
// //                     hasPriv('workplaces') && { id: 'workplaces', label: 'Workplaces', icon: Building2, path: '/admin' },
// //                     // 🚀 STRICTLY GATED LINK
// //                     isAuthorizedLogbooksAdmin && { id: 'workplace-verification', label: 'Workplace Logbooks', icon: Shield, path: '/admin' },
// //                     hasPriv('cohorts') && { id: 'cohorts', label: 'Cohorts (Classes)', icon: Layers, path: '/admin' },
// //                     hasPriv('cohorts') && { id: 'coaching', label: 'Coaching Schedule', icon: MessageSquare, path: '/admin' },
// //                     hasPriv('community') && { id: 'community', label: 'Cohort Community', icon: MessagesSquare, path: '/admin' },
// //                     hasPriv('studio') && { id: 'studio', label: 'Certificate Studio', icon: Award, path: '/admin' },
// //                     // 🚀 ADDED COMPLIANCE / QMS LINK
// //                     (hasPriv('compliance') || hasPriv('settings')) && { id: 'compliance', label: 'QMS & Compliance', icon: ShieldCheck, path: '/admin' },
// //                     { id: 'profile', label: 'My Profile', icon: UserCircle, path: '/admin' },
// //                 ].filter(Boolean);

// //                 if (isSuperAdmin) {
// //                     const profileIndex = adminMenu.findIndex(item => (item as any).id === 'profile');
// //                     adminMenu.splice(profileIndex, 0,
// //                         { id: 'access', label: 'Access Control', icon: Key, path: '/admin' },
// //                         { id: 'crashes', label: 'Bug Tracker', icon: Bug, path: '/admin' }
// //                     );
// //                 }
// //                 return adminMenu;
// //             }

// //             case 'assessor': {
// //                 const assessorMenu: any[] = [
// //                     { id: 'dashboard', label: 'Marking Queue', icon: CheckSquare, path: '/marking' },
// //                     { id: 'cohorts', label: 'My Cohorts', icon: Layers, path: '/marking' },
// //                     { id: 'coaching', label: 'Coaching Schedule', icon: MessageSquare, path: '/marking' }
// //                 ];
// //                 if (isMentor) {
// //                     assessorMenu.push({ id: 'workplace-verification', label: 'Workplace Verification', icon: Shield, path: '/marking' });
// //                 }
// //                 assessorMenu.push({ id: 'profile', label: 'My Profile', icon: User, path: '/marking' });
// //                 return assessorMenu;
// //             }

// //             case 'moderator': {
// //                 const modMenu: any[] = [
// //                     { id: 'dashboard', label: 'QA Queue', icon: ShieldCheck, path: '/moderation' },
// //                     { id: 'cohorts', label: 'Cohorts', icon: Layers, path: '/moderation' }
// //                 ];
// //                 if (isMentor) {
// //                     modMenu.push({ id: 'workplace-verification', label: 'Workplace Verification', icon: Shield, path: '/moderation' });
// //                 }
// //                 modMenu.push({ id: 'profile', label: 'My Profile', icon: User, path: '/moderation' });
// //                 return modMenu;
// //             }

// //             case 'facilitator': {
// //                 const facUser = user as any;
// //                 const facHasMarking = facUser?.isSuperAdmin || facUser?.canMarkAssessments === true || facUser?.secondaryRoles?.includes('assessor');

// //                 return [
// //                     { id: 'dashboard', label: 'Overview', icon: LayoutDashboard, path: '/facilitator' },
// //                     { id: 'attendance', label: 'Attendance', icon: Users, path: '/facilitator/attendance' },
// //                     { id: 'content', label: 'Content Studio', icon: PlayCircle, path: '/facilitator' },
// //                     { id: 'assessments', label: 'Assessments', icon: ClipboardList, path: '/facilitator/assessments' },
// //                     { id: 'surveys', label: 'Surveys & Feedback', icon: HelpCircle, path: '/facilitator' },
// //                     facHasMarking && { id: 'marking', label: 'Marking Suite', icon: CheckSquare, path: '/marking' },
// //                     { id: 'coaching', label: 'Coaching Schedule', icon: MessageSquare, path: '/facilitator' },
// //                     { id: 'community', label: 'Cohort Community', icon: MessagesSquare, path: '/facilitator' },
// //                     isMentor && { id: 'workplace-verification', label: 'Workplace Verification', icon: Shield, path: '/facilitator' },
// //                     { id: 'studio', label: 'Certificate Studio', icon: Award, path: '/facilitator' },
// //                     { id: 'profile', label: 'My Profile', icon: UserCircle, path: '/facilitator/profile' },
// //                 ].filter(Boolean);
// //             }

// //             case 'mentor':
// //                 return [
// //                     { id: 'workplace-verification', label: 'Mentor Dashboard', icon: LayoutDashboard, path: '/mentor' }
// //                 ];

// //             case 'learner':
// //                 return [
// //                     { id: 'dashboard', label: 'My Classes', icon: LayoutDashboard, path: '/portal' },
// //                     { id: 'learning_units', label: 'Content Hub', icon: BookOpen, path: '/portal' },
// //                     { id: 'attendance', label: 'Attendance Log', icon: CalendarCheck, path: '/portal' },
// //                     { id: 'coaching', label: 'Coaching & Support', icon: MessageSquare, path: '/portal' },
// //                     { id: 'community', label: 'Cohort Community', icon: MessagesSquare, path: '/portal' },
// //                     // Link to the AI Mock Interview Studio
// //                     // { id: 'interviews', label: 'Interview Studio', icon: MonitorPlay, path: '/portal' },
// //                     { id: 'certificates', label: 'My Certificates', icon: Award, path: '/portal' },
// //                     { id: 'profile', label: 'My Profile', icon: User, path: '/portal' },
// //                 ];

// //             default:
// //                 return [];
// //         }
// //     };

// //     const menuItems = getMenuItems();

// //     const checkIsActive = (item: any) => {
// //         const isCurrentBaseRoute = location.pathname === item.path ||
// //             (location.pathname === '/' && (item.path === '/portal' || item.path === '/admin'));

// //         if (isCurrentBaseRoute) {
// //             return activeTabId === item.id;
// //         }

// //         if (item.path !== '/admin' && item.path !== '/portal' && item.path !== '/facilitator' && item.path !== '/mentor') {
// //             return location.pathname.startsWith(item.path);
// //         }

// //         return false;
// //     };

// //     const handleNavigation = (item: any) => {
// //         // Delegate navigation to parent handler if provided (prevents double-triggering setSearchParams)
// //         if (setCurrentNav) {
// //             setCurrentNav(item.id);
// //             return;
// //         }

// //         const isCurrentBaseRoute = location.pathname === item.path ||
// //             (location.pathname === '/' && (item.path === '/portal' || item.path === '/admin'));

// //         if (isCurrentBaseRoute) {
// //             setSearchParams((prev) => {
// //                 const next = new URLSearchParams(prev);
// //                 next.set('tab', item.id);
// //                 return next;
// //             }, { replace: true });
// //         } else {
// //             const isSubRoute = item.path.includes('/attendance') ||
// //                 item.path.includes('/assessments') ||
// //                 item.path.includes('/profile') ||
// //                 item.path === '/settings';

// //             if (isSubRoute) {
// //                 navigate(item.path);
// //             } else {
// //                 navigate(`${item.path}?tab=${item.id}`);
// //             }
// //         }
// //     };

// //     return (
// //         <aside className="sidebar">
// //             <div className="sidebar-header">
// //                 <div className="sidebar-brand-stack">
// //                     <img height={45} src={(settings as any)?.logoUrl || mLabLogo} alt="Institution Logo" />
// //                     {activeRole !== 'learner' && (
// //                         <div className="sidebar-role-tag">
// //                             {isAssistant ? 'ASSISTANT FACILITATOR' : activeRole?.replace('_', ' ').toUpperCase()}
// //                         </div>
// //                     )}
// //                 </div>
// //             </div>

// //             <nav className="sidebar-nav">
// //                 {menuItems.map((item: any) => {
// //                     const Icon = item.icon;
// //                     const isActive = checkIsActive(item);

// //                     const alertCount = item.id === 'coaching'
// //                         ? (alerts?.coaching ?? internalCoachingAlerts)
// //                         : item.id === 'community'
// //                             ? (alerts?.community ?? internalCommunityAlerts)
// //                             : (alerts?.[item.id] || 0);

// //                     return (
// //                         <button
// //                             key={item.id}
// //                             className={`nav-item ${isActive ? 'active' : ''}`}
// //                             onClick={() => handleNavigation(item)}
// //                             style={{ display: 'flex', alignItems: 'center', width: '100%' }}
// //                         >
// //                             <Icon size={20} style={{ flexShrink: 0 }} />
// //                             <span style={{ flex: 1, textAlign: 'left', whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>
// //                                 {item.label}
// //                             </span>

// //                             {alertCount > 0 && (
// //                                 <span style={{
// //                                     background: '#ef4444',
// //                                     color: 'white',
// //                                     fontSize: '0.65rem',
// //                                     fontWeight: 'bold',
// //                                     padding: '2px 6px',
// //                                     borderRadius: '10px',
// //                                     lineHeight: 1,
// //                                     flexShrink: 0,
// //                                     marginLeft: '8px'
// //                                 }}>
// //                                     {alertCount > 99 ? '99+' : alertCount}
// //                                 </span>
// //                             )}
// //                         </button>
// //                     );
// //                 })}
// //             </nav>

// //             <div className="sidebar-footer">
// //                 {(!['admin', 'assistant_admin'].includes(activeRole || '') || (user as any)?.isSuperAdmin || (user as any)?.privileges?.settings) && (
// //                     <button className={`nav-item ${currentNav === 'settings' || location.pathname === '/settings' ? 'active' : ''}`} onClick={() => { if (setCurrentNav) setCurrentNav('settings'); navigate('/settings'); }}>
// //                         <Settings size={20} />
// //                         <span>Settings</span>
// //                     </button>
// //                 )}

// //                 <button className="nav-item" style={{ color: '#ef4444' }} onClick={onLogout}>
// //                     <LogOut size={20} />
// //                     <span>Logout</span>
// //                 </button>
// //             </div>
// //         </aside>
// //     );
// // };
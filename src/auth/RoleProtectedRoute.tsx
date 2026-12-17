// src/components/auth/RoleProtectedRoute.tsx

import React, { useEffect, useState } from "react";
import { Navigate, useLocation, useNavigate } from "react-router-dom";
import {
    ShieldAlert, ShieldCheck, Lock, ArrowLeft,
    LayoutDashboard, LogOut, Activity
} from "lucide-react";
import { signOut } from "firebase/auth";
import { useStore } from "../store/useStore";
import { auth } from "../lib/firebase";
import { VerifyEmail } from "../components/auth/VerifyEmail";
import { SignatureSetupModal } from "../components/auth/SignatureSetupModal";

interface Props {
    children: React.ReactNode;
    allowedRoles: string[];
    requireSuperAdmin?: boolean;
}

const SEGMENTS = 24;

const formatRoleLabel = (role?: string): string => {
    if (!role) return "Unassigned";
    return role.replace(/_/g, " ").toUpperCase();
};

/* ── ARCHITECTURAL LOADING GATE (Matches DashboardOverview.theme.css) ── */
const AuthVerificationScreen: React.FC<{ pathname: string }> = ({ pathname }) => {
    const [tick, setTick] = useState(8);

    useEffect(() => {
        const interval = window.setInterval(() => {
            setTick((prev) => (prev >= SEGMENTS ? 6 : prev + 3));
        }, 260);
        return () => window.clearInterval(interval);
    }, []);

    return (
        <div
            className="do-page"
            style={{
                position: "fixed",
                inset: 0,
                zIndex: 99999,
                display: "flex",
                alignItems: "center",
                justifyContent: "center",
                padding: "1.5rem",
            }}
        >
            <div
                className="do-panel do-t-info"
                style={{
                    width: "100%",
                    maxWidth: "480px",
                    boxShadow: "var(--do-sh-3)",
                    borderTop: "none",
                }}
            >
                <div className="do-hero" style={{ padding: "1.25rem 1.5rem" }}>
                    <div className="do-hero__left" style={{ gap: "0.9rem" }}>
                        <div className="do-hero__icon" style={{ width: 44, height: 44 }}>
                            <ShieldCheck size={22} />
                        </div>
                        <div>
                            <span className="do-hero__eyebrow">Security & Compliance Gate</span>
                            <h2 className="do-hero__title" style={{ fontSize: "1.1rem" }}>
                                Verifying Access
                            </h2>
                        </div>
                    </div>
                </div>

                <div
                    className="do-panel__body"
                    style={{ display: "flex", flexDirection: "column", gap: "1rem" }}
                >
                    <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: "8px" }}>
                        <span className="do-status do-t-info">
                            <i className="do-dot" /> Authenticating Session
                        </span>
                        <span className="do-chip">
                            <Activity size={11} style={{ marginRight: 4 }} /> Clearance Check
                        </span>
                    </div>

                    <div className="do-meter" role="progressbar" aria-label="Verifying session access">
                        {Array.from({ length: SEGMENTS }).map((_, i) => (
                            <span
                                key={i}
                                className={`do-meter__seg ${i < tick ? "is-on" : ""}`}
                                style={{ ["--i" as any]: i }}
                            />
                        ))}
                    </div>

                    <div className="do-modal__subject">
                        <span>Target Route</span>
                        <strong style={{ fontFamily: "monospace", fontSize: "0.8rem" }}>
                            {pathname || "/"}
                        </strong>
                    </div>

                    <p style={{ margin: 0, fontSize: "0.8rem", color: "var(--do-muted)", lineHeight: 1.5 }}>
                        Validating Firebase credentials, role permissions, and QCTO/SETA profile compliance…
                    </p>
                </div>
            </div>
        </div>
    );
};

/* ── ARCHITECTURAL ACCESS RESTRICTED SCREEN (Matches DashboardOverview.theme.css) ── */
const AccessRestrictedScreen: React.FC<{
    eyebrow: string;
    title: string;
    subtitle: string;
    badgeText: string;
    currentRole: string;
    userEmail?: string;
    requiredClearance: string;
    pathname: string;
    description: string;
    onBack: () => void;
    onHome: () => void;
    onSignOut?: () => void;
}> = ({
    eyebrow,
    title,
    subtitle,
    badgeText,
    currentRole,
    userEmail,
    requiredClearance,
    pathname,
    description,
    onBack,
    onHome,
    onSignOut,
}) => (
        <div
            className="do-page"
            style={{
                position: "fixed",
                inset: 0,
                zIndex: 99999,
                overflowY: "auto",
            }}
        >
            {/* LAYER 1 · HERO */}
            <header className="do-hero">
                <div className="do-hero__left">
                    <div
                        className="do-hero__icon"
                        style={{
                            color: "#fca5a5",
                            background: "rgba(220, 38, 38, 0.16)",
                            borderColor: "rgba(252, 165, 165, 0.55)",
                        }}
                    >
                        <ShieldAlert size={28} />
                    </div>
                    <div>
                        <span className="do-hero__eyebrow">{eyebrow}</span>
                        <h1 className="do-hero__title">{title}</h1>
                        <p className="do-hero__sub">{subtitle}</p>
                    </div>
                </div>

                <div className="do-hero__right">
                    <span className="do-pill is-warn">
                        <Lock size={13} /> {badgeText}
                    </span>
                </div>
            </header>

            {/* LAYER 2 · FLOATING DIAGNOSTIC PANEL OVER HERO EDGE */}
            <div
                style={{
                    position: "relative",
                    zIndex: 2,
                    maxWidth: "740px",
                    width: "100%",
                    margin: "-2.75rem auto 2.5rem",
                    padding: "0 1.5rem",
                }}
            >
                <div className="do-panel do-t-crit" style={{ boxShadow: "var(--do-sh-3)" }}>
                    <div className="do-panel__head" style={{ flexWrap: "wrap" }}>
                        <h3>
                            <Lock size={16} /> Authorization & Clearance Diagnostics
                        </h3>
                        <span className="do-status do-t-crit">
                            <i className="do-dot" /> 403 · Insufficient Privileges
                        </span>
                    </div>

                    <div
                        className="do-panel__body"
                        style={{ display: "flex", flexDirection: "column", gap: "1.15rem" }}
                    >
                        <p style={{ margin: 0, fontSize: "0.86rem", lineHeight: 1.55, color: "var(--do-ink)" }}>
                            {description}
                        </p>

                        <div
                            style={{
                                display: "grid",
                                gridTemplateColumns: "repeat(auto-fit, minmax(210px, 1fr))",
                                gap: "0.85rem",
                            }}
                        >
                            <div className="do-modal__subject">
                                <span>Logged In As</span>
                                <strong>{currentRole}</strong>
                                {userEmail && (
                                    <small style={{ fontSize: "0.74rem", color: "var(--do-muted)" }}>
                                        {userEmail}
                                    </small>
                                )}
                            </div>

                            <div className="do-modal__subject" style={{ borderLeftColor: "#dc2626" }}>
                                <span>Required Clearance</span>
                                <strong style={{ color: "#b91c1c" }}>{requiredClearance}</strong>
                            </div>

                            <div className="do-modal__subject" style={{ gridColumn: "1 / -1" }}>
                                <span>Protected Route Path</span>
                                <strong style={{ fontFamily: "monospace", fontSize: "0.8rem" }}>
                                    {pathname}
                                </strong>
                            </div>
                        </div>

                        <div
                            style={{
                                display: "flex",
                                alignItems: "center",
                                justifyContent: "space-between",
                                flexWrap: "wrap",
                                gap: "10px",
                                paddingTop: "0.9rem",
                                borderTop: "1px solid var(--do-line)",
                            }}
                        >
                            <div style={{ display: "flex", alignItems: "center", gap: "8px", flexWrap: "wrap" }}>
                                <button
                                    type="button"
                                    onClick={onBack}
                                    className="do-btn do-btn--outline"
                                    style={{
                                        height: 36,
                                        padding: "0 14px",
                                        display: "inline-flex",
                                        alignItems: "center",
                                        gap: 6,
                                        fontFamily: "var(--font-heading)",
                                        fontSize: "0.72rem",
                                        fontWeight: 700,
                                        letterSpacing: "0.08em",
                                        textTransform: "uppercase",
                                        cursor: "pointer",
                                    }}
                                >
                                    <ArrowLeft size={14} /> Go Back
                                </button>

                                <button
                                    type="button"
                                    onClick={onHome}
                                    className="do-btn"
                                    style={{
                                        height: 36,
                                        padding: "0 16px",
                                        display: "inline-flex",
                                        alignItems: "center",
                                        gap: 6,
                                        background: "var(--do-ink)",
                                        border: "1px solid var(--do-ink)",
                                        color: "var(--do-surface)",
                                        fontFamily: "var(--font-heading)",
                                        fontSize: "0.72rem",
                                        fontWeight: 700,
                                        letterSpacing: "0.08em",
                                        textTransform: "uppercase",
                                        cursor: "pointer",
                                    }}
                                >
                                    <LayoutDashboard size={14} /> Return to Workspace
                                </button>
                            </div>

                            {onSignOut && (
                                <button
                                    type="button"
                                    onClick={onSignOut}
                                    className="do-btn do-btn--crit"
                                    style={{
                                        height: 36,
                                        padding: "0 14px",
                                        display: "inline-flex",
                                        alignItems: "center",
                                        gap: 6,
                                        fontFamily: "var(--font-heading)",
                                        fontSize: "0.72rem",
                                        fontWeight: 700,
                                        letterSpacing: "0.08em",
                                        textTransform: "uppercase",
                                        cursor: "pointer",
                                    }}
                                >
                                    <LogOut size={14} /> Switch Account
                                </button>
                            )}
                        </div>
                    </div>
                </div>
            </div>
        </div>
    );

export const RoleProtectedRoute: React.FC<Props> = ({
    children,
    allowedRoles,
    requireSuperAdmin = false,
}) => {
    const { user, setUser, loading } = useStore() as any;
    const location = useLocation();
    const navigate = useNavigate();

    const [isFirebaseAuthLoaded, setIsFirebaseAuthLoaded] = useState(false);

    useEffect(() => {
        // Rehydrate temporary auditor session on reload
        if (!user) {
            const savedSession = sessionStorage.getItem("temp_auditor_session");
            if (savedSession) {
                try {
                    const parsed = JSON.parse(savedSession);
                    const expiry = new Date(parsed.expiresAt || 0).getTime();
                    if (parsed.isTemporaryAuditor && (expiry === 0 || Date.now() < expiry)) {
                        setUser(parsed);
                    } else {
                        sessionStorage.removeItem("temp_auditor_session");
                    }
                } catch {
                    sessionStorage.removeItem("temp_auditor_session");
                }
            }
        }

        const unsubscribe = auth.onAuthStateChanged(() => {
            setIsFirebaseAuthLoaded(true);
        });
        return () => unsubscribe();
    }, [setUser, user]);

    const activeUser =
        user ||
        (() => {
            const saved = sessionStorage.getItem("temp_auditor_session");
            return saved ? JSON.parse(saved) : null;
        })();

    const handleSwitchAccount = async () => {
        try {
            sessionStorage.removeItem("temp_auditor_session");
            await signOut(auth);
        } catch (err) {
            console.error("Sign out error:", err);
        }
        navigate("/login", { replace: true });
    };

    const handleReturnHome = () => {
        const role = activeUser?.role;
        if (role === "admin" || role === "assistant_admin" || activeUser?.isSuperAdmin) {
            navigate("/admin", { replace: true });
        } else if (role === "moderator") {
            navigate("/moderation", { replace: true });
        } else if (role === "facilitator" || role === "assistant_facilitator" || role === "assessor") {
            navigate("/facilitator", { replace: true });
        } else if (role === "mentor") {
            navigate("/mentor", { replace: true });
        } else if (role === "learner") {
            navigate("/portfolio", { replace: true });
        } else {
            navigate("/", { replace: true });
        }
    };

    if (loading || !isFirebaseAuthLoaded) {
        return <AuthVerificationScreen pathname={location.pathname} />;
    }

    // 1. Temporary Auditor Bypass
    if (
        activeUser?.isTemporaryAuditor === true &&
        (activeUser.role === "qcto_auditor" || activeUser.role === "seta_verifier")
    ) {
        const hasAccess = allowedRoles.includes(activeUser.role);
        if (!hasAccess) {
            return (
                <AccessRestrictedScreen
                    eyebrow="External Audit Session · Restricted"
                    title="Access Denied"
                    subtitle="Your temporary external audit link is scoped strictly to QCTO/SETA verification views."
                    badgeText="Auditor Scope Restricted"
                    currentRole={`Temporary ${formatRoleLabel(activeUser.role)}`}
                    userEmail={activeUser.email}
                    requiredClearance={allowedRoles.map(formatRoleLabel).join(" · ")}
                    pathname={location.pathname}
                    description="This route falls outside the read-only verification scope granted to your temporary audit token."
                    onBack={() => window.history.back()}
                    onHome={handleReturnHome}
                    onSignOut={handleSwitchAccount}
                />
            );
        }
        return <>{children}</>;
    }

    // 2. Auth Session Check
    if (!activeUser || !auth.currentUser) {
        return <Navigate to="/login" state={{ from: location }} replace />;
    }

    // 3. Email Verification
    const isTestAccount = auth.currentUser.email === "adlab@gmail.com";
    if (auth.currentUser.emailVerified === false && !isTestAccount) {
        return (
            <VerifyEmail>
                <div />
            </VerifyEmail>
        );
    }

    // 4. Mandatory Digital Signature Modal
    const requiresSignature = [
        "facilitator",
        "assistant_facilitator",
        "assessor",
        "moderator",
        "mentor",
        "learner",
    ].includes(activeUser.role);
    if (requiresSignature && !activeUser.signatureUrl) {
        return (
            <SignatureSetupModal
                userUid={activeUser.uid}
                existingSignatureUrl={activeUser.signatureUrl}
                onComplete={() => window.location.reload()}
            />
        );
    }

    // 5. Strict Document & Demographic Compliance Evaluation
    const rawUploadedDocs = (activeUser as any)?.uploadedDocuments;
    const uploadedDocs = Array.isArray(rawUploadedDocs) ? rawUploadedDocs : [];
    const hasDoc = (docId: string) =>
        uploadedDocs.some(
            (d: any) => d.id === docId && typeof d.url === "string" && d.url.trim() !== ""
        );

    const d = (activeUser as any)?.demographics || {};

    const hasPopiaConsent =
        (activeUser as any)?.popiaConsent === true ||
        d.popiActAgree === "Y" ||
        d.popiaConsent === true;

    const isLearnerFullyCompliant =
        activeUser?.role === "learner" &&
        activeUser?.profileCompleted === true &&
        !!d.equityCode &&
        !!d.provinceCode &&
        (!!d.statssaAreaCode || !!d.statsaaAreaCode) &&
        !!d.localMunicipality &&
        !!d.learnerTitle &&
        hasDoc("id") &&
        hasDoc("qual") &&
        hasDoc("poa") &&
        hasPopiaConsent;

    // 6. Enforce Learner Compliance (No "Do It Later" bypass)
    if (activeUser.role === "learner" && !isLearnerFullyCompliant) {
        if (location.pathname !== "/setup-profile") {
            return <Navigate to="/setup-profile" replace />;
        }
    }

    // 7. Enforce Staff Compliance
    const hasStaffProvince = !!(activeUser as any).province;
    const isForeign = (activeUser as any).nationalityType === "Foreign National";
    const hasPermit = isForeign ? hasDoc("permit") : true;

    const checkStaffCompliance = () => {
        if (activeUser.profileCompleted !== true) return false;

        switch (activeUser.role) {
            case "facilitator":
            case "assistant_facilitator":
                return hasStaffProvince && hasDoc("id") && hasDoc("cv") && hasPermit;
            case "assessor":
                return (
                    hasStaffProvince &&
                    hasDoc("id") &&
                    hasDoc("assessor_cert") &&
                    hasDoc("reg_letter") &&
                    hasPermit
                );
            case "moderator":
                return (
                    hasStaffProvince &&
                    hasDoc("id") &&
                    hasDoc("moderator_cert") &&
                    hasDoc("reg_letter") &&
                    hasPermit
                );
            case "admin":
            case "assistant_admin":
                if ((activeUser as any).isSuperAdmin) return true;
                const hasSignature = hasDoc("signature") || !!(activeUser as any).signatureUrl;
                return (
                    hasStaffProvince &&
                    hasDoc("id") &&
                    hasDoc("appointment") &&
                    hasPermit &&
                    hasSignature
                );
            case "mentor":
                return hasStaffProvince;
            default:
                return true;
        }
    };

    const isStaffFullyCompliant = checkStaffCompliance();

    if (
        (activeUser.role === "facilitator" || activeUser.role === "assistant_facilitator") &&
        !isStaffFullyCompliant &&
        location.pathname !== "/setup-facilitator"
    ) {
        return <Navigate to="/setup-facilitator" replace />;
    }
    if (
        activeUser.role === "assessor" &&
        !isStaffFullyCompliant &&
        location.pathname !== "/setup-assessor"
    ) {
        return <Navigate to="/setup-assessor" replace />;
    }
    if (
        activeUser.role === "moderator" &&
        !isStaffFullyCompliant &&
        location.pathname !== "/setup-moderator"
    ) {
        return <Navigate to="/setup-moderator" replace />;
    }
    if (
        activeUser.role === "mentor" &&
        !isStaffFullyCompliant &&
        location.pathname !== "/setup-mentor"
    ) {
        return <Navigate to="/setup-mentor" replace />;
    }
    if (
        (activeUser.role === "admin" || activeUser.role === "assistant_admin") &&
        !isStaffFullyCompliant &&
        !location.pathname.startsWith("/setup-admin") &&
        !location.pathname.startsWith("/admin/profile")
    ) {
        return <Navigate to="/setup-admin" replace />;
    }

    // 8. Super Admin Verification
    if (requireSuperAdmin && (activeUser as any).isSuperAdmin !== true) {
        return (
            <AccessRestrictedScreen
                eyebrow="Platform Infrastructure · Governance"
                title="Super Admin Only"
                subtitle="Elevated root privileges are required to access system-level configuration."
                badgeText="Owner Clearance Required"
                currentRole={`Standard ${formatRoleLabel(activeUser.role)}`}
                userEmail={activeUser.email || auth.currentUser?.email || undefined}
                requiredClearance="PLATFORM OWNER / SUPER ADMIN"
                pathname={location.pathname}
                description="This module contains critical platform infrastructure and is restricted to Platform Owners and Super Admins."
                onBack={() => window.history.back()}
                onHome={handleReturnHome}
                onSignOut={handleSwitchAccount}
            />
        );
    }

    // 9. Role Access Evaluation
    const secondaryRoles = Array.isArray((activeUser as any)?.secondaryRoles)
        ? (activeUser as any).secondaryRoles
        : [];
    const hasAccess =
        allowedRoles.includes(activeUser.role) ||
        activeUser.role === "admin" ||
        activeUser.role === "assistant_admin" ||
        (activeUser as any)?.isSuperAdmin === true ||
        secondaryRoles.some((r: string) => allowedRoles.includes(r));

    if (!hasAccess) {
        return (
            <AccessRestrictedScreen
                eyebrow="Role-Based Access Control"
                title="Access Denied"
                subtitle="Your current staff or learner role does not have permission to open this workspace."
                badgeText="Permission Denied"
                currentRole={formatRoleLabel(activeUser.role)}
                userEmail={activeUser.email || auth.currentUser?.email || undefined}
                requiredClearance={allowedRoles.map(formatRoleLabel).join(" · ")}
                pathname={location.pathname}
                description="If you believe you should have access to this module, contact your mLab System Administrator to update your primary or secondary role assignments."
                onBack={() => window.history.back()}
                onHome={handleReturnHome}
                onSignOut={handleSwitchAccount}
            />
        );
    }

    return <>{children}</>;
};
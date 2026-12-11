// src/pages/AdminDashboard/AdminProfileView/AdminProfileView.tsx

import React, { useState, useEffect } from 'react';
import {
    User, Mail, Phone, ShieldCheck, FileText, Edit3, Save, X,
    Fingerprint, AlertCircle, Info, Loader2, Camera, Briefcase, MapPin, Shield, Key, Plus, CheckCircle
} from 'lucide-react';
import { doc, onSnapshot } from 'firebase/firestore';
import { ref, uploadBytes, getDownloadURL } from 'firebase/storage';
import { db, storage } from '../../../lib/firebase';
import Autocomplete from "react-google-autocomplete";
import '../../../components/views/DashboardOverview/DashboardOverview.css';
import '../../../pages/FacilitatorDashboard/AssessorProfileView/AssessorProfileView.css';

import { DynamicDocUpload, type DynamicDocument } from '../../LearnerPortal/LearnerProfileSetup/LearnerProfileSetup';
import { SignatureSetupModal } from '../../../components/auth/SignatureSetupModal';
import { useToast, ToastContainer } from '../../../components/common/Toast/Toast';

const QCTO_PROVINCES = [
    "Western Cape", "Eastern Cape", "Northern Cape", "Free State",
    "KwaZulu-Natal", "North West", "Gauteng", "Mpumalanga", "Limpopo"
].map(p => ({ label: p, value: p }));

interface ProfileProps {
    profile: any;
    user: any;
    onUpdate: (id: string, updates: any) => Promise<void>;
}

export const AdminProfileView: React.FC<ProfileProps> = ({ profile, user, onUpdate }) => {
    const toast = useToast();
    const [isEditing, setIsEditing] = useState(false);
    const [saving, setSaving] = useState(false);
    const [showSignatureModal, setShowSignatureModal] = useState(false);

    const [liveProfile, setLiveProfile] = useState<any>(profile || user || {});
    const [formData, setFormData] = useState<any>({});
    const [docsList, setDocsList] = useState<DynamicDocument[]>([]);

    const [profilePhoto, setProfilePhoto] = useState<File | null>(null);
    const [photoPreview, setPhotoPreview] = useState<string | null>(null);

    const isSuper = liveProfile?.isSuperAdmin === true;
    const targetId = profile?.uid || profile?.id || user?.uid;

    // 1. REAL-TIME LISTENER: Keep liveProfile in sync with Firestore
    useEffect(() => {
        if (!targetId) return;

        const unsubscribe = onSnapshot(doc(db, 'users', targetId), (docSnap) => {
            if (docSnap.exists()) {
                const data = docSnap.data();
                setLiveProfile((prev: any) => ({ ...prev, ...data }));
            }
        });

        return () => unsubscribe();
    }, [targetId]);

    // 2. HYDRATE UI FROM LIVE PROFILE (Only when NOT editing)
    useEffect(() => {
        if (!isEditing && liveProfile) {
            const sameAsRes = liveProfile.sameAsResidential !== undefined
                ? liveProfile.sameAsResidential
                : (liveProfile.postalAddress === liveProfile.streetAddress || !liveProfile.postalAddress);

            setFormData({ ...liveProfile, sameAsResidential: sameAsRes });
            setPhotoPreview(liveProfile.profilePhotoUrl || null);

            const legacyDocs = liveProfile.complianceDocs || {};
            const rawUploadedDocs = liveProfile.uploadedDocuments;
            const uploadedDocsArray = Array.isArray(rawUploadedDocs) ? rawUploadedDocs : [];

            const currentDocs: DynamicDocument[] = [
                { id: 'id', name: 'Certified ID / Passport Copy', file: null, url: uploadedDocsArray.find((d: any) => d.id === 'id')?.url || legacyDocs.identificationUrl || '', isFixed: true, isRequired: true },
                { id: 'appointment', name: 'Appointment Letter', file: null, url: uploadedDocsArray.find((d: any) => d.id === 'appointment')?.url || legacyDocs.appointmentLetterUrl || '', isFixed: true, isRequired: true }
            ];

            if (liveProfile.nationalityType === 'Foreign National') {
                currentDocs.splice(1, 0, { id: 'permit', name: 'Work Permit / Visa', file: null, url: uploadedDocsArray.find((d: any) => d.id === 'permit')?.url || legacyDocs.workPermitUrl || '', isFixed: true, isRequired: true });
            }

            const coreDocIds = ['id', 'appointment', 'permit'];
            uploadedDocsArray.forEach((savedDoc: any) => {
                if (!coreDocIds.includes(savedDoc.id)) {
                    currentDocs.push({ id: savedDoc.id, name: savedDoc.name, file: null, url: savedDoc.url, isFixed: false, isRequired: false });
                }
            });

            setDocsList(currentDocs);
        }
    }, [liveProfile, isEditing]);

    // 3. STRICT COMPLIANCE: Trigger Signature Modal
    useEffect(() => {
        if (liveProfile && Object.keys(liveProfile).length > 0 && !liveProfile.signatureUrl && !isSuper) {
            setShowSignatureModal(true);
        }
    }, [liveProfile.signatureUrl, isSuper]);

    // ─── HANDLERS ─────────────────────────────────────────────────────────

    const handlePhotoSelect = (e: React.ChangeEvent<HTMLInputElement>) => {
        if (e.target.files && e.target.files[0]) {
            const file = e.target.files[0];
            setProfilePhoto(file);
            setPhotoPreview(URL.createObjectURL(file));
        }
    };

    const handlePlaceSelected = (place: any) => {
        const addressComponents = place.address_components;
        const getComp = (type: string) => addressComponents?.find((c: any) => c.types.includes(type))?.long_name || "";
        const matchedProv = QCTO_PROVINCES.find(p => getComp("administrative_area_level_1").includes(p.value))?.value || '';

        setFormData((prev: any) => ({
            ...prev,
            streetAddress: `${getComp("street_number")} ${getComp("route")}`.trim(),
            city: getComp("locality") || getComp("sublocality_level_1"),
            province: matchedProv,
            postalCode: getComp("postal_code")
        }));
    };

    const handleFileUpload = async (file: File, path: string) => {
        const storageRef = ref(storage, path);
        const snapshot = await uploadBytes(storageRef, file);
        return await getDownloadURL(snapshot.ref);
    };

    const handleAddDocument = () => setDocsList(prev => [...prev, { id: `doc_${Date.now()}`, name: '', file: null, url: '', isFixed: false, isRequired: false }]);
    const handleRemoveDocument = (id: string) => setDocsList(prev => prev.filter(doc => doc.id !== id || doc.isFixed));
    const handleDocUpdate = (id: string, field: keyof DynamicDocument, value: any) => setDocsList(prev => prev.map(doc => doc.id === id ? { ...doc, [field]: value } : doc));

    const handleSave = async () => {
        if (!targetId) return;
        setSaving(true);

        try {
            let finalPhotoUrl = formData.profilePhotoUrl;
            if (profilePhoto) {
                const ext = profilePhoto.name.split('.').pop();
                finalPhotoUrl = await handleFileUpload(profilePhoto, `staff/${targetId}/profile_${Date.now()}.${ext}`);
            }

            const finalUploadedDocs = [];
            const legacyDocsObject: any = { ...(liveProfile.complianceDocs || {}) };

            for (const docItem of docsList) {
                let finalUrl = docItem.url;
                if (docItem.file) {
                    const ext = docItem.file.name.split('.').pop();
                    finalUrl = await handleFileUpload(docItem.file, `staff/${targetId}/${docItem.id}_${Date.now()}.${ext}`);
                }
                if (finalUrl) {
                    finalUploadedDocs.push({ id: docItem.id, name: docItem.name || 'Untitled Document', url: finalUrl });
                    if (docItem.id === 'id') legacyDocsObject.identificationUrl = finalUrl;
                    if (docItem.id === 'appointment') legacyDocsObject.appointmentLetterUrl = finalUrl;
                    if (docItem.id === 'permit') legacyDocsObject.workPermitUrl = finalUrl;
                }
            }

            const postalLine1 = formData.sameAsResidential ? formData.streetAddress : formData.postalAddress;
            const postalCodeFinal = formData.sameAsResidential ? formData.postalCode : formData.customPostalCode;

            const updatedData = {
                ...formData,
                postalAddress: postalLine1,
                customPostalCode: postalCodeFinal,
                profilePhotoUrl: finalPhotoUrl,
                uploadedDocuments: finalUploadedDocs,
                complianceDocs: legacyDocsObject,
                updatedAt: new Date().toISOString()
            };

            await onUpdate(targetId, updatedData);

            setIsEditing(false);
            setProfilePhoto(null);
            toast.success("Administrator profile updated.");
        } catch (error) {
            console.error('Update failed', error);
            toast.error("Failed to update profile.");
        } finally {
            setSaving(false);
        }
    };

    const update = (field: string, val: any) => setFormData((prev: any) => ({ ...prev, [field]: val }));

    const isVerified = liveProfile?.profileCompleted === true;

    const renderDocumentVault = () => (
        <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
            {isEditing ? (
                <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
                    {docsList.map((docItem) => (
                        <DynamicDocUpload
                            key={docItem.id}
                            document={docItem}
                            onUpdate={(field, val) => handleDocUpdate(docItem.id, field, val)}
                            onRemove={() => handleRemoveDocument(docItem.id)}
                        />
                    ))}
                </div>
            ) : (
                <>
                    {docsList.map((docItem, index) => (
                        <DocVaultLink key={docItem.id || index} label={docItem.name || 'Custom Document'} url={docItem.url} />
                    ))}
                    {docsList.length === 0 && (
                        <span style={{ fontSize: '0.82rem', color: 'var(--do-muted)', fontStyle: 'italic' }}>No documents uploaded.</span>
                    )}
                </>
            )}
        </div>
    );

    const displayData = isEditing ? formData : liveProfile;
    const isPostalSame = displayData.sameAsResidential !== false;
    const roleLabel = isSuper
        ? 'Super Admin'
        : (liveProfile?.role === 'assistant_admin' ? 'Assistant Admin' : (liveProfile?.role?.toUpperCase() || 'ADMIN'));

    return (
        <div className="do-page do-reg-page" style={{ padding: 0 }}>
            <ToastContainer toasts={toast.toasts} onClose={toast.closeToast} />

            {showSignatureModal && (
                <SignatureSetupModal
                    userUid={targetId}
                    existingSignatureUrl={liveProfile?.signatureUrl}
                    onComplete={() => setShowSignatureModal(false)}
                />
            )}

            {/* ── LAYER 1 · HERO (Compact, no floating card overlap) ── */}
            <header className="do-hero" style={{ paddingBottom: '1.75rem', marginBottom: '1.25rem' }}>
                <div className="do-hero__left">
                    <div className="do-hero__icon">
                        {isSuper ? <Shield size={28} /> : <ShieldCheck size={28} />}
                    </div>
                    <div>
                        <span className="do-hero__eyebrow">
                            {isSuper ? 'Platform Governance · Super Admin' : 'Governance & Compliance · Administrator Profile'}
                        </span>
                        <h1 className="do-hero__title">
                            {displayData?.fullName || (liveProfile?.role === 'assistant_admin' ? 'Assistant Administrator' : 'Administrator Profile')}
                        </h1>
                        <p className="do-hero__sub">
                            {isSuper
                                ? 'Platform Owner · Full system configuration, access control, and master data authority.'
                                : `${displayData?.jobTitle || 'Institutional Compiler'} · Manage your identity, contact details, and compliance documents.`}
                        </p>
                    </div>
                </div>

                <div className="do-hero__right">
                    <span className={`do-pill ${isSuper ? 'is-crit' : isVerified ? 'is-ok' : 'is-warn'}`}>
                        {isSuper ? (
                            <><Shield size={12} /> Super Admin Clearance</>
                        ) : isVerified ? (
                            <><CheckCircle size={12} /> Verified Compiler</>
                        ) : (
                            <><AlertCircle size={12} /> Pending Verification</>
                        )}
                    </span>

                    <div style={{ display: 'flex', gap: 8, alignItems: 'center' }}>
                        {isEditing && (
                            <button
                                type="button"
                                className="do-btn do-btn--accent"
                                onClick={handleSave}
                                disabled={saving}
                            >
                                {saving ? <><Loader2 size={13} className="spin" /> Saving…</> : <><Save size={13} /> Save Changes</>}
                            </button>
                        )}
                        <button
                            type="button"
                            className={`do-btn ${isEditing ? 'do-btn--hero-ghost' : 'do-btn--accent'}`}
                            onClick={() => {
                                setIsEditing(!isEditing);
                                if (isEditing) {
                                    setProfilePhoto(null);
                                    setPhotoPreview(liveProfile?.profilePhotoUrl || null);
                                }
                            }}
                        >
                            {isEditing ? <><X size={13} /> Cancel Edits</> : <><Edit3 size={13} /> Edit Profile</>}
                        </button>
                    </div>
                </div>
            </header>

            {/* ── CLEARANCE & COMPLIANCE BANNER ── */}
            <div
                className={`do-panel ${isSuper ? 'do-t-crit' : isVerified ? 'do-t-ok' : 'do-t-warn'}`}
                style={{ borderTop: 'none', borderLeft: '4px solid var(--t)', marginBottom: '1.25rem' }}
            >
                <div className="do-panel__body" style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 16, flexWrap: 'wrap', padding: '0.9rem 1.25rem' }}>
                    <div style={{ display: 'flex', alignItems: 'flex-start', gap: 12 }}>
                        <span className="do-card__icon" style={{ width: 34, height: 34 }}>
                            {isSuper ? <Shield size={16} /> : <ShieldCheck size={16} />}
                        </span>
                        <div>
                            <strong style={{ fontFamily: 'var(--font-heading)', fontSize: '0.82rem', fontWeight: 700, letterSpacing: '0.06em', textTransform: 'uppercase', color: 'var(--do-ink)', display: 'block' }}>
                                {isSuper
                                    ? 'Clearance Level: Platform Owner (Super Admin)'
                                    : `Administrator Status: ${isVerified ? 'Verified System Compiler' : 'Pending Verification'}`}
                            </strong>
                            <span style={{ fontSize: '0.78rem', color: 'var(--do-muted)' }}>
                                {isSuper
                                    ? 'You have absolute authority over system configurations, access control, and master data.'
                                    : isVerified
                                        ? 'Your profile is authorized to compile and export QCTO LEISA data.'
                                        : 'Please update your details to ensure institutional exports are compliant.'}
                            </span>
                        </div>
                    </div>

                    {liveProfile?.updatedAt && (
                        <span className="do-chip">
                            Last Updated: {new Date(liveProfile.updatedAt).toLocaleDateString()}
                        </span>
                    )}
                </div>
            </div>

            {/* ── MAIN CONTENT GRID ── */}
            <div style={{ display: 'flex', flexWrap: 'wrap', gap: '1.25rem', alignItems: 'flex-start' }}>

                {/* LEFT COLUMN: Identity & Address */}
                <div style={{ flex: '1 1 60%', display: 'flex', flexDirection: 'column', gap: '1.25rem', minWidth: 340 }}>

                    {/* Panel 1: Identity */}
                    <section className="do-panel">
                        <div className="do-panel__head">
                            <h3><User size={15} /> Identity & Role Details</h3>
                            <span className="do-chip">{roleLabel}</span>
                        </div>

                        <div className="do-panel__body" style={{ display: 'flex', flexDirection: 'column', gap: '1.25rem' }}>
                            <div className="lpv-profile-header" style={{ margin: 0 }}>
                                <div className="lpv-avatar-wrapper">
                                    <div className="lpv-avatar" style={{ borderRadius: 0, border: '2px solid var(--do-ink)' }}>
                                        {photoPreview ? (
                                            <img src={photoPreview} alt="Profile" crossOrigin="anonymous" style={{ objectFit: 'cover', width: '100%', height: '100%' }} />
                                        ) : (
                                            <User size={30} color="var(--do-muted)" />
                                        )}
                                    </div>
                                    {isEditing && (
                                        <label className="lpv-avatar-upload" style={{ background: isSuper ? '#dc2626' : 'var(--do-ink)', borderRadius: 0 }}>
                                            <Camera size={14} />
                                            <input type="file" accept="image/*" onChange={handlePhotoSelect} hidden />
                                        </label>
                                    )}
                                </div>
                                <div>
                                    <h4 className="lpv-display-name" style={{ fontFamily: 'var(--font-heading)', color: 'var(--do-ink)', textTransform: 'uppercase' }}>
                                        {displayData?.fullName || (liveProfile?.role === 'assistant_admin' ? 'Assistant Admin' : 'Administrator')}
                                    </h4>
                                    <p className="lpv-display-sub" style={{ color: 'var(--do-muted)' }}>
                                        {isSuper ? 'Super Administrator' : (displayData?.jobTitle || (liveProfile?.role === 'assistant_admin' ? 'Assistant Admin' : 'Institutional Compiler'))}
                                    </p>
                                </div>
                            </div>

                            <div className="lpv-grid-2">
                                <EditField label="Full Legal Name" value={displayData?.fullName} icon={<User size={13} />} isEditing={isEditing} onChange={val => update('fullName', val)} />
                                {!isSuper && <ROField label="Identity Number" value={liveProfile?.idNumber} icon={<Fingerprint size={13} />} />}
                                {!isSuper && <EditField label="Job Title" value={displayData?.jobTitle} icon={<Briefcase size={13} />} isEditing={isEditing} onChange={val => update('jobTitle', val)} />}
                                <EditField label="Contact Number" value={displayData?.phone} icon={<Phone size={13} />} isEditing={isEditing} onChange={val => update('phone', val)} />
                            </div>

                            <ROField label="Email Address" value={displayData?.email} icon={<Mail size={13} />} />
                        </div>
                    </section>

                    {/* Panel 2: Address */}
                    {!isSuper && (
                        <section className="do-panel">
                            <div className="do-panel__head">
                                <h3><MapPin size={15} /> Residential Address</h3>
                                {isPostalSame && !isEditing && (
                                    <span className="do-chip">Postal Same as Residential</span>
                                )}
                            </div>

                            <div className="do-panel__body" style={{ display: 'flex', flexDirection: 'column', gap: '1.25rem' }}>
                                {isEditing && (
                                    <div className="do-modal__field">
                                        <label>Address Search (Google Verified)</label>
                                        <Autocomplete
                                            apiKey={import.meta.env.VITE_GOOGLE_MAPS_API_KEY}
                                            onPlaceSelected={handlePlaceSelected}
                                            options={{ types: [], componentRestrictions: { country: "za" } }}
                                            className="do-field"
                                            style={{ width: '100%', height: 38 }}
                                            defaultValue={displayData.streetAddress}
                                            placeholder="Start typing your street name..."
                                        />
                                    </div>
                                )}

                                <div className="lpv-grid-3">
                                    <EditField label="Street Address" value={displayData.streetAddress} isEditing={isEditing} onChange={(v: string) => update('streetAddress', v)} />
                                    <ROField label="City" value={displayData.city} />
                                    <EditField label="Province" value={displayData.province} isEditing={isEditing} type="select" options={QCTO_PROVINCES} onChange={(v: string) => update('province', v)} />
                                    <ROField label="Postal Code" value={displayData.postalCode} />
                                </div>

                                {isEditing ? (
                                    <div style={{ background: 'var(--do-canvas)', padding: '0.85rem 1rem', border: '1px solid var(--do-line)' }}>
                                        <label style={{ display: 'flex', alignItems: 'center', gap: 8, cursor: 'pointer', fontWeight: 600, color: 'var(--do-ink)', fontSize: '0.82rem' }}>
                                            <input type="checkbox" checked={displayData.sameAsResidential} onChange={e => update('sameAsResidential', e.target.checked)} style={{ accentColor: 'var(--do-ink)' }} />
                                            Postal Address is the same as Residential
                                        </label>
                                        {!displayData.sameAsResidential && (
                                            <div className="lpv-grid-2" style={{ marginTop: '1rem' }}>
                                                <EditField label="Alternate Postal Address" value={displayData.postalAddress} isEditing={true} onChange={(v: string) => update('postalAddress', v)} />
                                                <EditField label="Alternate Postal Code" value={displayData.customPostalCode} isEditing={true} onChange={(v: string) => update('customPostalCode', v)} />
                                            </div>
                                        )}
                                    </div>
                                ) : (
                                    <>
                                        <div style={{ borderTop: '1px solid var(--do-line-soft)', paddingTop: '1rem' }}>
                                            <div style={{ fontFamily: 'var(--font-heading)', fontSize: '0.68rem', fontWeight: 700, letterSpacing: '0.1em', textTransform: 'uppercase', color: 'var(--do-muted)', marginBottom: '0.75rem', display: 'flex', alignItems: 'center', gap: 8 }}>
                                                <span>Postal Address</span>
                                                {isPostalSame && <span className="do-chip">Same as Residential</span>}
                                            </div>
                                            <div className="lpv-grid-2">
                                                <ROField label="Address" value={isPostalSame ? displayData.streetAddress : displayData.postalAddress} />
                                                <ROField label="Postal Code" value={isPostalSame ? displayData.postalCode : displayData.customPostalCode} />
                                            </div>
                                        </div>
                                    </>
                                )}
                            </div>
                        </section>
                    )}
                </div>

                {/* RIGHT COLUMN: Sidebar Cards */}
                <aside style={{ flex: '1 1 32%', minWidth: 300, display: 'flex', flexDirection: 'column', gap: '1.25rem' }}>

                    {/* Official Title & System Role Card */}
                    <div
                        className="do-panel"
                        style={{
                            background: isSuper ? '#991b1b' : 'var(--do-ink)',
                            borderTop: `3px solid ${isSuper ? '#f87171' : 'var(--do-accent)'}`,
                            color: 'var(--do-surface)'
                        }}
                    >
                        <div className="do-panel__body" style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
                            <div style={{ fontFamily: 'var(--font-heading)', fontSize: '0.66rem', textTransform: 'uppercase', letterSpacing: '0.12em', color: 'rgba(255,255,255,0.72)', display: 'flex', alignItems: 'center', gap: 6 }}>
                                <Briefcase size={12} color={isSuper ? '#fca5a5' : 'var(--do-accent)'} />
                                {isSuper ? 'Clearance' : 'Official Title'}
                            </div>
                            <p style={{ margin: 0, fontSize: '1.2rem', fontWeight: 700, fontFamily: 'var(--font-heading)', letterSpacing: '0.04em', textTransform: 'uppercase' }}>
                                {isSuper ? 'Super Admin' : (liveProfile?.jobTitle || (liveProfile?.role === 'assistant_admin' ? 'Assistant Admin' : 'Administrator'))}
                            </p>
                            <div>
                                <span className={`do-pill ${isSuper ? 'is-crit' : 'is-ok'}`}>
                                    System Role: {roleLabel}
                                </span>
                            </div>
                        </div>
                    </div>

                    {/* Compliance Vault */}
                    {!isSuper && (
                        <div className="do-panel">
                            <div className="do-panel__head">
                                <h3><ShieldCheck size={15} /> Compliance Vault</h3>
                                {isEditing && (
                                    <button type="button" className="do-btn do-btn--outline do-btn--xs" onClick={handleAddDocument}>
                                        <Plus size={11} /> Add
                                    </button>
                                )}
                            </div>
                            <div className="do-panel__body">
                                {renderDocumentVault()}
                            </div>
                        </div>
                    )}

                    {/* Authorized Signature */}
                    {!isSuper && (
                        <div className="do-panel" style={{ borderTopColor: 'var(--do-accent-deep)' }}>
                            <div className="do-panel__head">
                                <h3><Key size={15} /> Authorized Signature</h3>
                                <span className={`do-status ${liveProfile?.signatureUrl ? 'do-t-ok' : 'do-t-crit'}`}>
                                    {liveProfile?.signatureUrl ? 'On File' : 'Required'}
                                </span>
                            </div>
                            <div className="do-panel__body" style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
                                <p style={{ fontSize: '0.76rem', color: 'var(--do-muted)', margin: 0, lineHeight: 1.45 }}>
                                    Required for institutional sign-offs and certificates.
                                </p>

                                <div style={{ background: 'var(--do-canvas)', border: '1px dashed var(--do-line)', padding: '1rem', display: 'flex', flexDirection: 'column', justifyContent: 'center', alignItems: 'center', minHeight: 96, gap: 10 }}>
                                    {liveProfile?.signatureUrl ? (
                                        <>
                                            <img src={liveProfile.signatureUrl} alt="Signature" crossOrigin="anonymous" style={{ maxHeight: 68, maxWidth: '100%', objectFit: 'contain' }} />
                                            <button
                                                type="button"
                                                className="do-btn do-btn--outline do-btn--xs"
                                                onClick={(e) => { e.preventDefault(); setShowSignatureModal(true); }}
                                            >
                                                <Edit3 size={11} /> Update Signature
                                            </button>
                                        </>
                                    ) : (
                                        <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'center', gap: 8 }}>
                                            <span style={{ fontSize: '0.75rem', color: '#dc2626', fontWeight: 700 }}>Action Required: Signature Missing</span>
                                            <button
                                                type="button"
                                                className="do-btn do-btn--ink do-btn--xs"
                                                onClick={(e) => { e.preventDefault(); setShowSignatureModal(true); }}
                                            >
                                                <Plus size={11} /> Add Signature
                                            </button>
                                        </div>
                                    )}
                                </div>
                            </div>
                        </div>
                    )}

                    {isEditing && (
                        <button
                            type="button"
                            className={`do-btn ${isSuper ? 'do-btn--crit' : 'do-btn--accent'}`}
                            style={{ width: '100%', justifyContent: 'center', height: 40 }}
                            onClick={handleSave}
                            disabled={saving}
                        >
                            {saving ? <><Loader2 size={15} className="spin" /> Saving Changes…</> : <><Save size={15} /> Confirm Changes</>}
                        </button>
                    )}
                </aside>
            </div>
        </div>
    );
};

// Form Field Helpers
const ROField = ({ label, value, icon }: { label: string; value?: string; icon?: React.ReactNode }) => (
    <div className="do-modal__subject">
        <span style={{ display: 'flex', alignItems: 'center', gap: 5 }}>{icon}{label}</span>
        <strong style={{ color: value ? 'var(--do-ink)' : 'var(--do-muted)', fontWeight: value ? 700 : 500 }}>
            {value || '—'}
        </strong>
    </div>
);

const EditField = ({ label, value, isEditing, onChange, icon, type = 'text', options = [] }: { label: string; value?: string | number; isEditing: boolean; onChange: (val: string) => void; icon?: React.ReactNode; type?: 'text' | 'select'; options?: { label: string, value: string }[]; }) => {
    const displayValue = type === 'select' && !isEditing ? options.find(o => o.value === String(value))?.label || value : value;
    if (!isEditing) {
        return <ROField label={label} value={displayValue ? String(displayValue) : undefined} icon={icon} />;
    }
    return (
        <div className="do-modal__field">
            <label style={{ display: 'flex', alignItems: 'center', gap: 5 }}>{icon}{label}</label>
            {type === 'select' ? (
                <select value={value || ''} onChange={e => onChange(e.target.value)}>
                    <option value="">Select...</option>
                    {options.map(o => <option key={o.value} value={o.value}>{o.label}</option>)}
                </select>
            ) : (
                <input
                    type="text"
                    className="do-field"
                    style={{ width: '100%', height: 36 }}
                    value={value || ''}
                    onChange={e => onChange(e.target.value)}
                />
            )}
        </div>
    );
};

const DocVaultLink = ({ label, url }: { label: string; url?: string }) => (
    <a
        href={url || '#'}
        target="_blank"
        rel="noopener noreferrer"
        className="do-modal__subject"
        style={{
            flexDirection: 'row',
            justifyContent: 'space-between',
            alignItems: 'center',
            textDecoration: 'none',
            borderLeftColor: url ? 'var(--do-accent-deep)' : '#dc2626',
            background: url ? 'var(--do-canvas)' : '#fef2f2',
            pointerEvents: url ? 'auto' : 'none'
        }}
    >
        <strong style={{ fontSize: '0.8rem', display: 'flex', alignItems: 'center', gap: 6, color: url ? 'var(--do-ink)' : '#b91c1c' }}>
            <FileText size={13} color={url ? 'var(--do-accent-deep)' : '#dc2626'} /> {label}
        </strong>
        {url ? <Info size={13} color="var(--do-ink)" /> : <AlertCircle size={13} color="#dc2626" />}
    </a>
);
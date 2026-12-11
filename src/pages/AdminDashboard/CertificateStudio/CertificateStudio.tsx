// src/pages/AdminDashboard/CertificateStudio/CertificateStudio.tsx

import React, { useState, useRef, useEffect, useLayoutEffect, useCallback } from 'react';
import { createPortal } from 'react-dom';
import { useLocation, useNavigate } from 'react-router-dom';
import {
    Award, Loader2, Download, FileCheck, ZoomIn, ZoomOut, RotateCcw,
    Mail, Building2, UserCircle, Image as ImageIcon, Plus, ArrowLeft,
    FileText, X, Folder, FolderPlus, Edit2, Layers,
    UploadCloud, CheckCircle, UserPlus, Search, Trash2,
    ChevronLeft, ChevronRight, Send, Calendar, ArrowRight, AlertCircle, Save, BookOpen, Edit3, Archive, ShieldCheck, QrCode, Maximize2, Move, Copy, Check
} from 'lucide-react';
import { collection, addDoc, updateDoc, deleteDoc, writeBatch, serverTimestamp, doc, arrayUnion, getDocs } from 'firebase/firestore';
import { getStorage, ref, uploadBytes, getDownloadURL } from 'firebase/storage';
import { getFunctions, httpsCallable } from 'firebase/functions';
import html2canvas from 'html2canvas';
import jsPDF from 'jspdf';
import * as XLSX from 'xlsx';
import JSZip from 'jszip';
import { useStore } from '../../../store/useStore';
import { useToast, ToastContainer } from '../../../components/common/Toast/Toast';
import { db } from '../../../lib/firebase';
import { StatusModal } from '../../../components/common/StatusModal/StatusModal';

// ── Import separated templates ───────────────────────────────────────────────
import { LuxuryTemplate, OfficialTemplate, ModernTemplate } from './CertificateTemplates';

// ── CSS imports ──────────────────────────────────────────────────────────────
import '../../../components/common/CertificateGenerator/CertificateGenerator.css';
import '../../../components/views/DashboardOverview/DashboardOverview.css';

import mLabLogo from '../../../assets/logo/mlab_logo.png';
import defaultSignature from '../../../assets/Signatue_Zack_.png';
import Loader from '../../../components/common/Loader/Loader';

const PRIMARY_PRODUCTION_DOMAIN = 'https://mlabassessmentcenter.web.app';

// ── CERTIFICATE CANVAS CONSTANTS (A4 landscape @ 96dpi) ─────────────────────
const CERT_WIDTH = 1123;
const CERT_HEIGHT = 794;
const MIN_ZOOM = 0.1;
const MAX_ZOOM = 3;
const clampZoom = (z: number) => Math.min(MAX_ZOOM, Math.max(MIN_ZOOM, z));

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

const StudioStatCard: React.FC<{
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

const getBaseUrl = (): string => {
    let url = import.meta.env.VITE_APP_URL || '';

    if (!url && typeof window !== 'undefined' && !window.location.hostname.includes('localhost') && !window.location.hostname.includes('127.0.0.1')) {
        url = window.location.origin;
    }

    if (!url || url.includes('localhost') || url.includes('127.0.0.1')) {
        url = PRIMARY_PRODUCTION_DOMAIN;
    }

    if (url.includes('assessmentcentr')) {
        url = url.replace('assessmentcentr', 'mlabassessmentcenter');
    }

    return url.replace(/\/$/, "");
};

const captureCertificateCanvas = (el: HTMLElement) =>
    html2canvas(el, {
        scale: 2,
        useCORS: true,
        logging: false,
        backgroundColor: '#ffffff',
        width: CERT_WIDTH,
        height: CERT_HEIGHT,
        windowWidth: CERT_WIDTH,
        windowHeight: CERT_HEIGHT,
        scrollX: 0,
        scrollY: 0,
        onclone: (clonedDoc: Document) => {
            const cloned = clonedDoc.querySelector('[data-cert-canvas="true"]') as HTMLElement | null;
            if (cloned) {
                cloned.style.position = 'fixed';
                cloned.style.left = '0px';
                cloned.style.top = '0px';
                cloned.style.margin = '0px';
                cloned.style.transform = 'none';
                cloned.style.transition = 'none';
                cloned.style.width = `${CERT_WIDTH}px`;
                cloned.style.height = `${CERT_HEIGHT}px`;
            }
        }
    });

const blobToDataUrl = (blob: Blob) =>
    new Promise<string>((resolve) => {
        const reader = new FileReader();
        reader.readAsDataURL(blob);
        reader.onloadend = () => resolve(reader.result as string);
    });

// ── Helper: FormSection ──────────────────────────────────────────────────────
const FormSection = ({ title, icon: Icon, children }: any) => (
    <div style={{ display: 'flex', flexDirection: 'column', gap: '0.65rem', paddingBottom: '1.15rem', borderBottom: '1px solid var(--do-line-soft)' }}>
        <h3 style={{ fontFamily: 'var(--font-heading)', fontSize: '0.68rem', fontWeight: 700, color: 'var(--do-ink)', display: 'flex', alignItems: 'center', gap: '0.4rem', margin: 0, textTransform: 'uppercase', letterSpacing: '0.1em' }}>
            <Icon size={13} color="var(--do-accent-deep)" /> {title}
        </h3>
        <div style={{ display: 'flex', flexDirection: 'column', gap: '0.5rem' }}>
            {children}
        </div>
    </div>
);

// ── SHARE MODAL ──────────────────────────────────────────────────────────────
const ShareModal: React.FC<{
    isOpen: boolean;
    onClose: () => void;
    targetId: string;
    targetType: 'folder' | 'certificate';
    targetName: string;
    initialCollaborators: string[];
    verifyUrl?: string;
    onSave: (id: string, type: 'folder' | 'certificate', collabs: string[]) => Promise<void>;
}> = ({ isOpen, onClose, targetId, targetType, targetName, initialCollaborators, verifyUrl, onSave }) => {
    const { staff = [] } = useStore() as any;
    const [emails, setEmails] = useState<string[]>(initialCollaborators || []);
    const [inputValue, setInputValue] = useState('');
    const [isSaving, setIsSaving] = useState(false);
    const [copied, setCopied] = useState(false);

    const handleAdd = () => {
        const cleanEmail = inputValue.trim().toLowerCase();
        if (cleanEmail && !emails.includes(cleanEmail)) {
            setEmails([...emails, cleanEmail]);
            setInputValue('');
        }
    };

    const handleRemove = (email: string) => {
        setEmails(emails.filter((e: string) => e !== email));
    };

    const handleSave = async () => {
        setIsSaving(true);
        await onSave(targetId, targetType, emails);
        setIsSaving(false);
        onClose();
    };

    const handleCopyLink = async () => {
        if (!verifyUrl) return;
        try {
            await navigator.clipboard.writeText(verifyUrl);
            setCopied(true);
            setTimeout(() => setCopied(false), 2500);
        } catch (err) {
            console.error("Copy error:", err);
        }
    };

    if (!isOpen) return null;

    return createPortal(
        <div className="do-page do-modal-overlay" onClick={onClose}>
            <div className="do-modal do-t-info" onClick={e => e.stopPropagation()} style={{ maxWidth: 480 }}>
                <div className="do-modal__head">
                    <div className="do-card__icon"><UserPlus size={18} /></div>
                    <div className="do-modal__titles">
                        <h2>Share {targetType === 'folder' ? 'Folder' : 'Certificate'}</h2>
                        <p>Manage access for "{targetName}"</p>
                    </div>
                    <button type="button" className="do-modal__close" onClick={onClose}><X size={16} /></button>
                </div>

                <div className="do-modal__body">
                    {verifyUrl && targetType === 'certificate' && (
                        <div className="do-modal__subject" style={{ borderLeftColor: 'var(--do-accent-deep)', background: 'var(--do-accent-bg)' }}>
                            <span style={{ color: 'var(--do-accent-deep)' }}>Public Verification URL</span>
                            <div style={{ display: 'flex', gap: 8, alignItems: 'center', marginTop: 4 }}>
                                <input
                                    type="text"
                                    readOnly
                                    value={verifyUrl}
                                    className="do-field"
                                    style={{ flex: 1, height: 34, fontSize: '0.78rem' }}
                                />
                                <button
                                    type="button"
                                    className={`do-btn ${copied ? 'do-btn--accent' : 'do-btn--outline'}`}
                                    onClick={handleCopyLink}
                                    style={{ minWidth: 96, justifyContent: 'center' }}
                                >
                                    {copied ? <><Check size={13} /> Copied</> : <><Copy size={13} /> Copy Link</>}
                                </button>
                            </div>
                        </div>
                    )}

                    <div className="do-modal__field">
                        <label>Add Collaborator (Email)</label>
                        <div style={{ display: 'flex', gap: 8 }}>
                            <input
                                type="email"
                                className="do-field"
                                style={{ flex: 1, height: 36 }}
                                placeholder="Search staff name or email..."
                                value={inputValue}
                                onChange={e => setInputValue(e.target.value)}
                                onKeyDown={e => { if (e.key === 'Enter') { e.preventDefault(); handleAdd(); } }}
                                list="staff-emails"
                            />
                            <datalist id="staff-emails">
                                {staff.map((s: any) => s.email && (
                                    <option key={s.id || s.email} value={s.email}>
                                        {s.fullName} ({s.role})
                                    </option>
                                ))}
                            </datalist>
                            <button type="button" className="do-btn do-btn--outline" onClick={handleAdd}>Add</button>
                        </div>
                    </div>

                    <div className="do-modal__field">
                        <label>Current Collaborators ({emails.length})</label>
                        {emails.length === 0 ? (
                            <span className="do-modal__hint">No external collaborators added. Only you can view this.</span>
                        ) : (
                            <div style={{ display: 'flex', flexDirection: 'column', gap: 6, maxHeight: 200, overflowY: 'auto' }}>
                                {emails.map((email: string) => (
                                    <div key={email} style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', background: 'var(--do-canvas)', padding: '7px 10px', border: '1px solid var(--do-line)' }}>
                                        <span style={{ fontSize: '0.8rem', color: 'var(--do-ink)', fontWeight: 600 }}>{email}</span>
                                        <button type="button" className="do-btn do-btn--crit do-btn--xs" style={{ padding: '0 6px' }} onClick={() => handleRemove(email)}>
                                            <Trash2 size={12} />
                                        </button>
                                    </div>
                                ))}
                            </div>
                        )}
                    </div>
                </div>

                <div className="do-modal__foot">
                    <button type="button" className="do-btn do-btn--outline" onClick={onClose}>Cancel</button>
                    <button type="button" className="do-btn do-btn--accent" onClick={handleSave} disabled={isSaving}>
                        {isSaving ? <Loader2 size={13} className="spin" /> : 'Save Access Control'}
                    </button>
                </div>
            </div>
        </div>,
        document.body
    );
};

// ── FULL-SCREEN BULK GENERATOR MODAL ─────────────────────────────────────────
const BulkGeneratorModal: React.FC<{
    certificateGroups: any[],
    courses: any[],
    onClose: () => void,
    onStart: (rows: any[], settings: any, sendEmails: boolean) => void,
    onCreateFolder: (name: string) => Promise<string | null>
}> = ({ certificateGroups = [], courses = [], onClose, onStart, onCreateFolder }) => {

    const [parsedData, setParsedData] = useState<any[]>([]);
    const [fileError, setFileError] = useState('');
    const [sendEmails, setSendEmails] = useState(false);

    const [isCreatingFolder, setIsCreatingFolder] = useState(false);
    const [isSavingFolder, setIsSavingFolder] = useState(false);
    const [newFolderName, setNewFolderName] = useState('');

    const [settings, setSettings] = useState({
        template: 'luxury',
        groupId: 'general',
        courseId: '',
        certType: 'Achievement',
        programme: '',
        description: 'has demonstrated exceptional skills and outstanding performance in',
        issueDate: new Date().toISOString().split('T')[0],
        showQrCode: true,
        mintToBlockchain: true
    });

    const handleFileUpload = (e: React.ChangeEvent<HTMLInputElement>) => {
        const file = e.target.files?.[0];
        if (!file) return;

        const reader = new FileReader();
        reader.onload = (evt) => {
            try {
                const bstr = evt.target?.result;
                const wb = XLSX.read(bstr, { type: 'binary' });
                const wsname = wb.SheetNames[0];
                const ws = wb.Sheets[wsname];
                const data = XLSX.utils.sheet_to_json(ws);

                if (data.length === 0) {
                    setFileError("The uploaded spreadsheet is empty.");
                    return;
                }

                const sample = data[0] as any;
                const hasName = ('Name' in sample) || ('name' in sample) || ('Full Name' in sample) || ('Recipient' in sample);

                if (!hasName) {
                    setFileError("Spreadsheet missing a recognizable 'Name' column. Please use a column header like 'Name' or 'Full Name'.");
                    return;
                }

                setFileError('');
                setParsedData(data);
            } catch {
                setFileError("Failed to parse the file. Ensure it is a valid .csv or .xlsx.");
            }
        };
        reader.readAsBinaryString(file);
    };

    return createPortal(
        <div className="do-page do-modal-overlay" onClick={onClose} style={{ padding: 0 }}>
            <div className="do-modal do-t-info" onClick={e => e.stopPropagation()} style={{ width: '100vw', height: '100vh', maxWidth: 'none', maxHeight: 'none', border: 'none', display: 'flex', flexDirection: 'column', overflow: 'hidden' }}>
                <div className="do-modal__head" style={{ background: 'var(--do-ink)', borderBottom: '3px solid var(--do-accent)', padding: '1.25rem 2rem' }}>
                    <div className="do-card__icon" style={{ background: 'rgba(148,199,61,0.14)', borderColor: 'rgba(148,199,61,0.45)', color: 'var(--do-accent)' }}>
                        <Layers size={18} />
                    </div>
                    <div className="do-modal__titles">
                        <h2 style={{ color: 'var(--do-surface)' }}>Bulk Generate Certificates</h2>
                        <p style={{ color: 'rgba(255,255,255,0.72)' }}>Upload a spreadsheet to automate design, blockchain anchoring, and distribution.</p>
                    </div>
                    <button type="button" className="do-modal__close" onClick={onClose} style={{ background: 'rgba(255,255,255,0.1)', borderColor: 'rgba(255,255,255,0.25)', color: 'var(--do-surface)' }}>
                        <X size={18} />
                    </button>
                </div>

                <div className="do-modal__body" style={{ flex: 1, overflowY: 'auto', background: 'var(--do-canvas)', padding: '2rem', display: 'flex', justifyContent: 'center' }}>
                    <div className="do-panel" style={{ width: '100%', maxWidth: 780, height: 'fit-content' }}>
                        <div className="do-panel__body" style={{ padding: '1.75rem' }}>
                            {parsedData.length === 0 ? (
                                <div style={{ border: '2px dashed var(--do-line)', padding: '3.5rem 2rem', textAlign: 'center', background: 'var(--do-canvas)' }}>
                                    <UploadCloud size={48} color="var(--do-ink)" style={{ margin: '0 auto 1rem' }} />
                                    <h3 style={{ margin: '0 0 0.5rem', fontFamily: 'var(--font-heading)', color: 'var(--do-ink)', fontSize: '1.05rem', textTransform: 'uppercase', letterSpacing: '0.06em' }}>
                                        Upload Document Template
                                    </h3>
                                    <p style={{ margin: '0 0 1.5rem', color: 'var(--do-muted)', fontSize: '0.85rem' }}>
                                        Must contain a "Name" column. Optionally include "Email" or "Course". (.csv or .xlsx)
                                    </p>
                                    <label className="do-btn do-btn--accent" style={{ display: 'inline-flex', cursor: 'pointer' }}>
                                        Browse Files
                                        <input type="file" accept=".csv, .xlsx, .xls" style={{ display: 'none' }} onChange={handleFileUpload} />
                                    </label>
                                    {fileError && <p style={{ color: '#dc2626', fontSize: '0.82rem', marginTop: '1.25rem', fontWeight: 700 }}>{fileError}</p>}
                                </div>
                            ) : (
                                <div style={{ display: 'flex', flexDirection: 'column', gap: '1.25rem' }}>
                                    <div className="do-modal__subject" style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', borderLeftColor: 'var(--do-accent-deep)', background: 'var(--do-accent-bg)' }}>
                                        <div style={{ display: 'flex', alignItems: 'center', gap: 12 }}>
                                            <CheckCircle size={22} color="var(--do-accent-deep)" />
                                            <div>
                                                <strong style={{ color: 'var(--do-accent-deep)' }}>Spreadsheet Verified</strong>
                                                <span style={{ display: 'block', fontSize: '0.78rem' }}>Successfully extracted <strong>{parsedData.length} records</strong>.</span>
                                            </div>
                                        </div>
                                        <button type="button" className="do-btn do-btn--outline do-btn--xs" onClick={() => setParsedData([])}>
                                            Change File
                                        </button>
                                    </div>

                                    <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 12 }}>
                                        <div className="do-modal__field">
                                            <label>Visual Template</label>
                                            <select value={settings.template} onChange={e => setSettings(s => ({ ...s, template: e.target.value }))}>
                                                <option value="luxury">Luxury Classic</option>
                                                <option value="official">Official Statement (SoR)</option>
                                                <option value="modern">Modern Minimalist</option>
                                            </select>
                                        </div>

                                        <div className="do-modal__field">
                                            <label>Save To Folder</label>
                                            {isCreatingFolder ? (
                                                <div style={{ display: 'flex', gap: 6, alignItems: 'center' }}>
                                                    <input
                                                        className="do-field"
                                                        style={{ flex: 1, height: 36 }}
                                                        autoFocus
                                                        placeholder="New folder name..."
                                                        value={newFolderName}
                                                        onChange={e => setNewFolderName(e.target.value)}
                                                        disabled={isSavingFolder}
                                                    />
                                                    <button
                                                        type="button"
                                                        className="do-btn do-btn--accent do-btn--xs"
                                                        disabled={isSavingFolder}
                                                        onClick={async () => {
                                                            if (!newFolderName.trim()) return;
                                                            setIsSavingFolder(true);
                                                            const newId = await onCreateFolder(newFolderName.trim());
                                                            if (newId) {
                                                                setSettings(s => ({ ...s, groupId: newId }));
                                                                setIsCreatingFolder(false);
                                                                setNewFolderName('');
                                                            }
                                                            setIsSavingFolder(false);
                                                        }}
                                                    >
                                                        {isSavingFolder ? <Loader2 size={13} className="spin" /> : 'Save'}
                                                    </button>
                                                    <button type="button" className="do-btn do-btn--outline do-btn--xs" disabled={isSavingFolder} onClick={() => setIsCreatingFolder(false)}>
                                                        Cancel
                                                    </button>
                                                </div>
                                            ) : (
                                                <select
                                                    value={settings.groupId}
                                                    onChange={e => {
                                                        if (e.target.value === 'create_new') setIsCreatingFolder(true);
                                                        else setSettings(s => ({ ...s, groupId: e.target.value }));
                                                    }}
                                                >
                                                    <option value="general">General (No Folder)</option>
                                                    {(certificateGroups || []).map((g: any) => (<option key={g.id} value={g.id}>{g.name}</option>))}
                                                    <option value="create_new">+ Create New Folder...</option>
                                                </select>
                                            )}
                                        </div>

                                        <div className="do-modal__field">
                                            <label>Link System Course / Qualification</label>
                                            <select
                                                value={settings.courseId}
                                                onChange={e => {
                                                    const cid = e.target.value;
                                                    const matchedCourse = courses.find((c: any) => c.id === cid);
                                                    setSettings(s => ({
                                                        ...s,
                                                        courseId: cid,
                                                        programme: matchedCourse?.title || matchedCourse?.name || s.programme
                                                    }));
                                                }}
                                            >
                                                <option value="">-- Custom / Unlinked --</option>
                                                {(courses || []).map((c: any) => (
                                                    <option key={c.id} value={c.id}>{c.title || c.name}</option>
                                                ))}
                                            </select>
                                        </div>

                                        <div className="do-modal__field">
                                            <label>Award Title</label>
                                            <select value={settings.certType} onChange={e => setSettings(s => ({ ...s, certType: e.target.value }))}>
                                                <option value="Achievement">Certificate of Achievement</option>
                                                <option value="Attendance">Certificate of Attendance</option>
                                                <option value="Excellence">Award of Excellence</option>
                                                <option value="Participation">Certificate of Participation</option>
                                            </select>
                                        </div>

                                        <div className="do-modal__field" style={{ gridColumn: '1 / -1' }}>
                                            <label>Default Course/Programme Name</label>
                                            <input
                                                className="do-field"
                                                style={{ width: '100%', height: 38 }}
                                                placeholder="e.g. Advanced AI Bootcamp"
                                                value={settings.programme}
                                                onChange={e => setSettings(s => ({ ...s, programme: e.target.value }))}
                                            />
                                        </div>
                                    </div>

                                    <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
                                        <label style={{ display: 'flex', alignItems: 'center', gap: 10, cursor: 'pointer', fontWeight: 700, color: 'var(--do-accent-deep)', fontSize: '0.84rem', background: 'var(--do-accent-bg)', padding: '12px 14px', border: '1px solid #c5e08f' }}>
                                            <input type="checkbox" checked={settings.mintToBlockchain} onChange={e => setSettings(s => ({ ...s, mintToBlockchain: e.target.checked }))} style={{ width: 16, height: 16, accentColor: 'var(--do-ink)' }} />
                                            <ShieldCheck size={16} /> Anchor to Ethereum Sepolia Blockchain (Mint Verifiable Credentials)
                                        </label>

                                        <label style={{ display: 'flex', alignItems: 'center', gap: 10, cursor: 'pointer', fontWeight: 600, color: 'var(--do-ink)', fontSize: '0.82rem', background: 'var(--do-canvas)', padding: '12px 14px', border: '1px solid var(--do-line)' }}>
                                            <input type="checkbox" checked={settings.showQrCode} onChange={e => setSettings(s => ({ ...s, showQrCode: e.target.checked }))} style={{ width: 16, height: 16, accentColor: 'var(--do-ink)' }} />
                                            <QrCode size={16} /> Include Verification QR Code on all certificates
                                        </label>

                                        <label style={{ display: 'flex', alignItems: 'center', gap: 10, cursor: 'pointer', fontWeight: 600, color: 'var(--do-ink)', fontSize: '0.82rem', background: 'var(--do-canvas)', padding: '12px 14px', border: '1px solid var(--do-line)' }}>
                                            <input type="checkbox" checked={sendEmails} onChange={e => setSendEmails(e.target.checked)} style={{ width: 16, height: 16, accentColor: 'var(--do-ink)' }} />
                                            <Mail size={16} /> Automatically email to recipients
                                            <span style={{ fontWeight: 500, color: 'var(--do-muted)', fontSize: '0.72rem', marginLeft: 'auto' }}>(Requires 'Email' column)</span>
                                        </label>
                                    </div>
                                </div>
                            )}
                        </div>
                    </div>
                </div>

                <div className="do-modal__foot" style={{ padding: '1rem 2rem', flexShrink: 0 }}>
                    <button type="button" className="do-btn do-btn--outline" onClick={onClose}>Cancel</button>
                    <button
                        type="button"
                        className="do-btn do-btn--accent"
                        disabled={parsedData.length === 0 || isCreatingFolder}
                        onClick={() => onStart(parsedData, settings, sendEmails)}
                    >
                        {isCreatingFolder ? "Save Folder First..." : `Stage & Review (${parsedData.length})`}
                    </button>
                </div>
            </div>
        </div>,
        document.body
    );
};

// ── MAIN CERTIFICATE STUDIO COMPONENT ──────────────────────────────────────
export const CertificateStudio: React.FC = () => {
    const location = useLocation();
    const navigate = useNavigate();

    const {
        settings, user, adHocCertificates = [], certificateGroups = [],
        fetchAdHocCertificates, fetchCertificateGroups, createCertificateGroup,
        renameCertificateGroup, fetchSettings, cohorts = []
    } = useStore() as any;

    const toast = useToast();

    const targetLearner = location.state?.learner;

    const [studioLandingTab, setStudioLandingTab] = useState<'adhoc' | 'course_templates'>('adhoc');

    const [view, setView] = useState<'folders' | 'inside-folder' | 'studio' | 'bulk-review'>('folders');
    const [activeFolder, setActiveFolder] = useState<any>(null);
    const [isLoadingData, setIsLoadingData] = useState(adHocCertificates.length === 0 && certificateGroups.length === 0);

    const [showNewFolderInput, setShowNewFolderInput] = useState(false);
    const [newFolderName, setNewFolderName] = useState('');
    const [editingFolderId, setEditingFolderId] = useState<string | null>(null);
    const [editFolderName, setEditFolderName] = useState('');

    const [folderSearchQuery, setFolderSearchQuery] = useState('');
    const [certSearchQuery, setCertSearchQuery] = useState('');
    const [templateSearchQuery, setTemplateSearchQuery] = useState('');
    const [folderToDelete, setFolderToDelete] = useState<any>(null);

    const [systemCourses, setSystemCourses] = useState<any[]>([]);
    const [courseTemplates, setCourseTemplates] = useState<any[]>([]);
    const [editingTemplateId, setEditingTemplateId] = useState<string | null>(null);
    const [isSavingTemplate, setIsSavingTemplate] = useState(false);

    const [isExportingZip, setIsExportingZip] = useState(false);
    const [zipProgress, setZipProgress] = useState({ current: 0, total: 0 });

    const [mintingCertId, setMintingCertId] = useState<string | null>(null);

    const rootRef = useRef<HTMLDivElement>(null);
    const [rootHeight, setRootHeight] = useState<number | null>(null);

    const [pan, setPan] = useState({ x: 0, y: 0 });
    const [isPanning, setIsPanning] = useState(false);
    const dragStartRef = useRef({ x: 0, y: 0 });
    const userAdjustedRef = useRef(false);

    const previewContainerRef = useRef<HTMLDivElement>(null);

    const [shareModalConfig, setShareModalConfig] = useState<{
        isOpen: boolean;
        targetId: string;
        targetType: 'folder' | 'certificate';
        targetName: string;
        collaborators: string[];
        verifyUrl?: string;
    }>({ isOpen: false, targetId: '', targetType: 'folder', targetName: '', collaborators: [], verifyUrl: '' });

    const [certData, setCertData] = useState({
        template: 'luxury',
        recipientName: '', recipientEmail: '', certType: 'Achievement', customType: '',
        description: 'has demonstrated exceptional skills and outstanding performance in',
        programme: 'Advanced Leadership Workshop', institutionName: 'mLab Southern Africa',
        issueDate: new Date().toISOString().split('T')[0], signatoryName: 'Zakhele Tinga',
        signatoryTitle: 'Academic Manager', logoUrl: mLabLogo, sigUrl: defaultSignature,
        groupId: 'general',
        courseId: '',
        containerId: '',
        verificationCode: '',
        verifyUrl: '',
        showQrCode: true
    });

    const [isGenerating, setIsGenerating] = useState(false);
    const [actionType, setActionType] = useState<'save' | 'download' | 'email'>('save');
    const [zoom, setZoom] = useState(0.65);
    const certRef = useRef<HTMLDivElement>(null);

    const [showBulkModal, setShowBulkModal] = useState(false);
    const [isBulkGenerating, setIsBulkGenerating] = useState(false);
    const [bulkProgress, setBulkProgress] = useState({ current: 0, total: 0, status: '' });

    const [bulkData, setBulkData] = useState<any[]>([]);
    const [bulkSettings, setBulkSettings] = useState<any>(null);
    const [bulkSendEmails, setBulkSendEmails] = useState(false);
    const [bulkCurrentIndex, setBulkCurrentIndex] = useState(0);
    const [applyBulkEditsToAll, setApplyBulkEditsToAll] = useState(false);

    const isStudioView = view === 'studio' || view === 'bulk-review';

    useLayoutEffect(() => {
        const el = rootRef.current;
        if (!el) return;

        const locked: { node: HTMLElement; overflowY: string }[] = [];
        let node: HTMLElement | null = el.parentElement;
        while (node && node !== document.body && node !== document.documentElement) {
            const cs = window.getComputedStyle(node);
            if (/(auto|scroll)/.test(cs.overflowY)) {
                node.scrollTop = 0;
                locked.push({ node, overflowY: node.style.overflowY });
                node.style.overflowY = 'hidden';
            }
            node = node.parentElement;
        }
        const prevBodyOverflow = document.body.style.overflow;
        document.body.style.overflow = 'hidden';
        window.scrollTo(0, 0);

        const measure = () => {
            const top = el.getBoundingClientRect().top;
            setRootHeight(Math.max(360, Math.floor(window.innerHeight - top)));
        };
        measure();
        const settle = window.setTimeout(measure, 150);
        window.addEventListener('resize', measure);

        return () => {
            window.clearTimeout(settle);
            window.removeEventListener('resize', measure);
            locked.forEach(({ node, overflowY }) => { node.style.overflowY = overflowY; });
            document.body.style.overflow = prevBodyOverflow;
        };
    }, []);

    const handleFitToScreen = useCallback(() => {
        userAdjustedRef.current = false;
        const container = previewContainerRef.current;
        if (!container) return;
        const { clientWidth, clientHeight } = container;
        if (clientWidth <= 0 || clientHeight <= 0) return;

        const paddingX = 80;
        const paddingY = 110;
        const scaleX = (clientWidth - paddingX) / CERT_WIDTH;
        const scaleY = (clientHeight - paddingY) / CERT_HEIGHT;
        const fitScale = Math.min(scaleX, scaleY);

        setZoom(Number(clampZoom(fitScale).toFixed(3)));
        setPan({ x: 0, y: 0 });
    }, []);

    const handleResetViewport = useCallback(() => {
        userAdjustedRef.current = true;
        setZoom(1);
        setPan({ x: 0, y: 0 });
    }, []);

    useEffect(() => {
        if (!isStudioView) return;
        const timer = setTimeout(() => handleFitToScreen(), 120);

        const container = previewContainerRef.current;
        if (!container) return () => clearTimeout(timer);

        const resizeObserver = new ResizeObserver(() => {
            if (!userAdjustedRef.current) handleFitToScreen();
        });
        resizeObserver.observe(container);

        return () => {
            clearTimeout(timer);
            resizeObserver.disconnect();
        };
    }, [isStudioView, handleFitToScreen]);

    useEffect(() => {
        if (!isStudioView) return;
        const el = previewContainerRef.current;
        if (!el) return;

        const onWheel = (e: WheelEvent) => {
            e.preventDefault();
            if (e.ctrlKey || e.metaKey) {
                userAdjustedRef.current = true;
                const factor = e.deltaY > 0 ? 0.92 : 1.08;
                setZoom(prev => Number(clampZoom(prev * factor).toFixed(3)));
            } else {
                setPan(prev => ({ x: prev.x - e.deltaX, y: prev.y - e.deltaY }));
            }
        };

        el.addEventListener('wheel', onWheel, { passive: false });
        return () => el.removeEventListener('wheel', onWheel);
    }, [isStudioView]);

    const fetchStudioDatasets = useCallback(async () => {
        try {
            const coursesSnap = await getDocs(collection(db, 'content_packages'));
            setSystemCourses(coursesSnap.docs.map((d: any) => ({ id: d.id, ...d.data() })));
        } catch {
            if (cohorts && cohorts.length > 0) setSystemCourses(cohorts);
        }

        try {
            const templatesSnap = await getDocs(collection(db, 'certificate_templates'));
            setCourseTemplates(templatesSnap.docs.map((d: any) => ({ id: d.id, ...d.data() })));
        } catch {
            setCourseTemplates([]);
        }
    }, [cohorts]);

    useEffect(() => {
        fetchStudioDatasets();
    }, [fetchStudioDatasets]);

    useEffect(() => {
        if (targetLearner) {
            setCertData(prev => ({
                ...prev,
                recipientName: targetLearner.fullName || targetLearner.name || '',
                recipientEmail: targetLearner.email || '',
                programme: targetLearner.qualification?.name || targetLearner.programmeName || prev.programme,
                certType: 'Competence',
            }));
            setView('studio');
        }
    }, [targetLearner]);

    useEffect(() => { if (!settings && fetchSettings) fetchSettings(); }, [settings, fetchSettings]);

    useEffect(() => {
        if (settings) {
            setCertData(prev => ({
                ...prev,
                institutionName: settings.institutionName || "mLab Southern Africa",
                signatoryName: (settings as any).signatoryName || 'Zakhele Tinga',
                signatoryTitle: (settings as any).signatoryTitle || 'Academic Manager',
                logoUrl: mLabLogo, sigUrl: (settings as any).signatureUrl || defaultSignature
            }));
        }
    }, [settings]);

    useEffect(() => {
        const loadInitialData = async () => {
            try {
                if (fetchCertificateGroups) await fetchCertificateGroups();
                if (fetchAdHocCertificates) await fetchAdHocCertificates();
            } catch (error) { console.error("Failed to load studio data", error); }
            finally { setIsLoadingData(false); }
        };
        if (adHocCertificates.length === 0 || certificateGroups.length === 0) loadInitialData();
        else setIsLoadingData(false);
    }, [fetchCertificateGroups, fetchAdHocCertificates, adHocCertificates.length, certificateGroups.length]);

    useEffect(() => {
        if (view === 'bulk-review' && bulkData.length > 0) {
            const currentRecord = bulkData[bulkCurrentIndex];
            if (currentRecord) setCertData(currentRecord);
        }
    }, [bulkCurrentIndex, view, bulkData]);

    const isSuperAdmin = (user as any)?.isSuperAdmin === true;
    const userEmail = user?.email?.toLowerCase() || '';

    const myCertificateGroups = (certificateGroups || []).filter((g: any) =>
        isSuperAdmin || g.createdBy === user?.uid || (g.collaborators || []).includes(userEmail)
    );

    const myAdHocCertificates = (adHocCertificates || []).filter((c: any) =>
        isSuperAdmin || c.createdBy === user?.uid || (c.collaborators || []).includes(userEmail)
    );

    const handleMintExistingCertificate = async (cert: any) => {
        setMintingCertId(cert.id);
        toast.info(`Minting certificate for ${cert.recipientName} to Blockchain...`);

        try {
            const codePrefix = cert.recipientName ? cert.recipientName.substring(0, 3).toUpperCase().replace(/[^A-Z]/g, 'X') : '0000';
            const verificationCode = cert.verificationCode || `CERT${Date.now().toString().slice(-6)}${codePrefix}`;
            const verifyUrl = (cert.verifyUrl && !cert.verifyUrl.includes('localhost'))
                ? cert.verifyUrl
                : `${getBaseUrl()}/verify/${verificationCode}`;

            let pdfBase64 = '';
            if (cert.pdfUrl) {
                const response = await fetch(cert.pdfUrl);
                const blob = await response.blob();
                pdfBase64 = await blobToDataUrl(blob);
            } else {
                throw new Error("No PDF URL found for this certificate.");
            }

            const functions = getFunctions();
            const issueBlockchainCertificate = httpsCallable(functions, 'issueBlockchainCertificate');

            const bcResponse: any = await issueBlockchainCertificate({
                verificationCode,
                learnerName: cert.recipientName,
                idNumber: cert.idNumber || 'N/A',
                qualification: cert.courseName || cert.programme || 'Certificate',
                issueDate: cert.issueDate || new Date().toISOString().split('T')[0],
                eisaStatus: cert.type || 'Achievement',
                pdfBase64: pdfBase64
            });

            if (bcResponse.data?.success) {
                const blockchainTxHash = bcResponse.data.transactionHash;
                const ipfsHash = bcResponse.data.ipfsHash;
                const blockchainStatus = 'anchored';

                await updateDoc(doc(db, 'ad_hoc_certificates', cert.id), {
                    verificationCode,
                    verifyUrl,
                    blockchainTxHash,
                    ipfsHash,
                    blockchainStatus
                });

                toast.success(`Successfully anchored ${cert.recipientName}'s certificate on Blockchain!`);
                if (fetchAdHocCertificates) await fetchAdHocCertificates(true);
            } else {
                throw new Error("Blockchain service returned unsuccessful response.");
            }
        } catch (error: any) {
            console.error("Mint existing certificate error:", error);
            toast.error(error?.message || "Failed to mint certificate to Blockchain.");
        } finally {
            setMintingCertId(null);
        }
    };

    const handleExportFolderZip = async (folderObj: any) => {
        let certsInFolder: any[] = [];
        if (folderObj.id === 'general') {
            certsInFolder = myAdHocCertificates.filter((c: any) => !c.groupId || c.groupId === 'general');
        } else {
            certsInFolder = myAdHocCertificates.filter((c: any) => c.groupId === folderObj.id);
        }

        if (certsInFolder.length === 0) {
            toast.warning(`Folder "${folderObj.name}" contains no certificates to export.`);
            return;
        }

        setIsExportingZip(true);
        setZipProgress({ current: 0, total: certsInFolder.length });
        toast.info(`Preparing ZIP archive for "${folderObj.name}"...`);

        try {
            const zip = new JSZip();
            const folderNameClean = (folderObj.name || 'Certificates').replace(/[^a-zA-Z0-9_-]/g, '_');
            const zipFolder = zip.folder(folderNameClean) || zip;

            let successfulCount = 0;

            for (let i = 0; i < certsInFolder.length; i++) {
                const cert = certsInFolder[i];
                setZipProgress({ current: i + 1, total: certsInFolder.length });

                if (!cert.pdfUrl) continue;

                try {
                    const response = await fetch(cert.pdfUrl);
                    if (!response.ok) throw new Error(`HTTP ${response.status}`);
                    const blob = await response.blob();

                    const safeRecipient = (cert.recipientName || `Certificate_${i + 1}`).replace(/[^a-zA-Z0-9_-]/g, '_');
                    const certTitle = (cert.type || 'Award').replace(/[^a-zA-Z0-9_-]/g, '_');
                    const fileFilename = `${safeRecipient}_${certTitle}.pdf`;

                    zipFolder.file(fileFilename, blob);
                    successfulCount++;
                } catch (fetchErr) {
                    console.warn(`Could not fetch PDF for ${cert.recipientName}:`, fetchErr);
                }
            }

            if (successfulCount === 0) {
                toast.error("Could not download PDF files from Storage.");
                setIsExportingZip(false);
                return;
            }

            toast.info("Compressing files into .zip archive...");
            const zipContent = await zip.generateAsync({ type: 'blob' });

            const zipUrl = URL.createObjectURL(zipContent);
            const downloadLink = document.createElement('a');
            downloadLink.href = zipUrl;
            downloadLink.download = `${folderNameClean}_Certificates.zip`;
            document.body.appendChild(downloadLink);
            downloadLink.click();
            document.body.removeChild(downloadLink);
            URL.revokeObjectURL(zipUrl);

            toast.success(`Successfully exported ${successfulCount} certificates as ZIP!`);
        } catch (err) {
            console.error("ZIP Export Error:", err);
            toast.error("Failed to generate ZIP export.");
        } finally {
            setIsExportingZip(false);
            setZipProgress({ current: 0, total: 0 });
        }
    };

    const handleCreateFolder = async () => {
        if (!newFolderName.trim()) return;
        try {
            if (createCertificateGroup) await createCertificateGroup(newFolderName.trim());
            if (fetchCertificateGroups) await fetchCertificateGroups(true);
            setNewFolderName(''); setShowNewFolderInput(false); toast.success("Folder created successfully!");
        } catch { toast.error("Failed to create folder"); }
    };

    const handleRenameFolder = async (id: string) => {
        if (!editFolderName.trim()) { setEditingFolderId(null); return; }
        try {
            if (renameCertificateGroup) await renameCertificateGroup(id, editFolderName.trim());
            if (fetchCertificateGroups) await fetchCertificateGroups(true);
            setEditingFolderId(null); toast.success("Folder renamed!");
        } catch { toast.error("Failed to rename folder"); }
    };

    const triggerDeleteFolder = (e: React.MouseEvent, folder: any) => {
        e.stopPropagation();
        setFolderToDelete(folder);
    };

    const executeDeleteFolder = async () => {
        if (!folderToDelete) return;
        try {
            const batch = writeBatch(db);
            const certsToMove = myAdHocCertificates.filter((c: any) => c.groupId === folderToDelete.id);
            certsToMove.forEach((cert: any) => {
                batch.update(doc(db, 'ad_hoc_certificates', cert.id), { groupId: 'general' });
            });
            batch.delete(doc(db, 'certificate_groups', folderToDelete.id));

            await batch.commit();
            toast.success(`Folder deleted. ${certsToMove.length} certificates safely moved to General.`);

            if (fetchCertificateGroups) await fetchCertificateGroups(true);
            if (fetchAdHocCertificates) await fetchAdHocCertificates(true);
        } catch (error) {
            console.error("Delete Error:", error);
            toast.error("Failed to delete folder.");
        } finally {
            setFolderToDelete(null);
        }
    };

    const handleSaveCollaborators = async (id: string, type: 'folder' | 'certificate', collaborators: string[]) => {
        try {
            const collectionName = type === 'folder' ? 'certificate_groups' : 'ad_hoc_certificates';
            await updateDoc(doc(db, collectionName, id), { collaborators });
            toast.success('Access control updated securely.');

            if (type === 'folder' && fetchCertificateGroups) await fetchCertificateGroups(true);
            if (type === 'certificate' && fetchAdHocCertificates) await fetchAdHocCertificates(true);

            if (activeFolder && activeFolder.id === id) {
                setActiveFolder((prev: any) => ({ ...prev, collaborators }));
            }
        } catch {
            toast.error('Failed to update collaborators.');
        }
    };

    const getCertificatesForActiveFolder = () => {
        if (!activeFolder) return [];
        let certs: any[] = [];
        if (activeFolder.id === 'general') certs = myAdHocCertificates.filter((c: any) => !c.groupId || c.groupId === 'general');
        else certs = myAdHocCertificates.filter((c: any) => c.groupId === activeFolder.id);

        if (certSearchQuery) {
            const q = certSearchQuery.toLowerCase();
            return certs.filter((c: any) =>
                (c.recipientName || '').toLowerCase().includes(q) ||
                (c.courseName || '').toLowerCase().includes(q) ||
                (c.type || '').toLowerCase().includes(q)
            );
        }
        return certs;
    };

    const filteredFolders = myCertificateGroups.filter((g: any) => (g.name || '').toLowerCase().includes(folderSearchQuery.toLowerCase()));
    const showGeneralFolder = folderSearchQuery === '' || 'general certificates'.includes(folderSearchQuery.toLowerCase());

    const filteredCourseTemplates = courseTemplates.filter((t: any) =>
        (t.title || '').toLowerCase().includes(templateSearchQuery.toLowerCase()) ||
        (t.programmeName || '').toLowerCase().includes(templateSearchQuery.toLowerCase())
    );

    const handleZoomIn = () => { userAdjustedRef.current = true; setZoom(prev => Number(clampZoom(prev + 0.1).toFixed(3))); };
    const handleZoomOut = () => { userAdjustedRef.current = true; setZoom(prev => Number(clampZoom(prev - 0.1).toFixed(3))); };

    const handleCanvasMouseDown = (e: React.MouseEvent) => {
        if (e.button !== 0 && e.button !== 1) return;
        setIsPanning(true);
        dragStartRef.current = { x: e.clientX - pan.x, y: e.clientY - pan.y };
    };

    const handleCanvasMouseMove = (e: React.MouseEvent) => {
        if (!isPanning) return;
        setPan({ x: e.clientX - dragStartRef.current.x, y: e.clientY - dragStartRef.current.y });
    };

    const handleCanvasMouseUp = () => setIsPanning(false);
    const stopCanvasEvent = (e: React.SyntheticEvent) => e.stopPropagation();

    const handleChange = (field: string, value: any) => {
        setCertData(prev => ({ ...prev, [field]: value }));
        const personalFields = ['recipientName', 'recipientEmail'];

        if (view === 'bulk-review') {
            setBulkData(currentBulk => {
                if (applyBulkEditsToAll && !personalFields.includes(field)) {
                    return currentBulk.map((cert: any) => ({ ...cert, [field]: value }));
                } else {
                    const updated = [...currentBulk];
                    updated[bulkCurrentIndex] = { ...updated[bulkCurrentIndex], [field]: value };
                    return updated;
                }
            });
        }
    };

    const handleImageUpload = (e: React.ChangeEvent<HTMLInputElement>, field: 'logoUrl' | 'sigUrl') => {
        const file = e.target.files?.[0];
        if (file) { handleChange(field, URL.createObjectURL(file)); }
    };

    const resetForm = () => {
        setEditingTemplateId(null);
        setPan({ x: 0, y: 0 });
        setCertData(prev => ({
            ...prev,
            recipientName: '',
            recipientEmail: '',
            certType: 'Achievement',
            customType: '',
            programme: 'Advanced Leadership Workshop',
            courseId: '',
            containerId: '',
            verificationCode: '',
            verifyUrl: '',
            showQrCode: true
        }));
    };

    const finalCertType = certData.certType === 'Other' ? (certData.customType || 'Custom Award') : certData.certType;

    const handleEditTemplate = (tmpl: any) => {
        setEditingTemplateId(tmpl.id);
        setPan({ x: 0, y: 0 });
        setCertData({
            template: tmpl.templateVisual || 'luxury',
            recipientName: 'SAMPLE LEARNER (PREVIEW)',
            recipientEmail: 'learner@example.com',
            certType: tmpl.certType || 'Achievement',
            customType: '',
            description: tmpl.description || 'has demonstrated exceptional skills and performance in',
            programme: tmpl.programmeName || '',
            institutionName: tmpl.institutionName || 'mLab Southern Africa',
            issueDate: new Date().toISOString().split('T')[0],
            signatoryName: tmpl.signatoryName || '',
            signatoryTitle: tmpl.signatoryTitle || '',
            logoUrl: tmpl.logoUrl || mLabLogo,
            sigUrl: tmpl.sigUrl || defaultSignature,
            groupId: 'general',
            courseId: tmpl.courseId || '',
            containerId: tmpl.containerId || '',
            verificationCode: '',
            verifyUrl: '',
            showQrCode: tmpl.showQrCode !== false
        });
        setView('studio');
    };

    const handleDeleteTemplate = async (tmplId: string, title: string) => {
        if (!window.confirm(`Are you sure you want to delete template "${title}"?`)) return;
        try {
            await deleteDoc(doc(db, 'certificate_templates', tmplId));
            toast.success("Certificate template deleted.");
            fetchStudioDatasets();
        } catch {
            toast.error("Failed to delete template.");
        }
    };

    const handleSaveAsReusableTemplate = async () => {
        if (!certData.programme) {
            toast.warning("Please provide or select a course/programme name first.");
            return;
        }

        setIsSavingTemplate(true);
        try {
            const templatePayload = {
                title: `${certData.programme} - ${finalCertType} Template`,
                courseId: certData.courseId || null,
                programmeName: certData.programme,
                certType: finalCertType,
                templateVisual: certData.template,
                description: certData.description,
                institutionName: certData.institutionName,
                signatoryName: certData.signatoryName,
                signatoryTitle: certData.signatoryTitle,
                logoUrl: certData.logoUrl,
                sigUrl: certData.sigUrl,
                showQrCode: certData.showQrCode,
                updatedAt: serverTimestamp()
            };

            if (editingTemplateId) {
                await updateDoc(doc(db, 'certificate_templates', editingTemplateId), templatePayload);
                toast.success(`Template updated successfully!`);
            } else {
                await addDoc(collection(db, 'certificate_templates'), {
                    ...templatePayload,
                    createdBy: user?.uid || 'Admin',
                    createdAt: serverTimestamp()
                });
                toast.success(`Saved new template "${templatePayload.title}"! It is now available in Launch Cohort Run modal.`);
            }

            fetchStudioDatasets();
            setView('folders');
            setStudioLandingTab('course_templates');
        } catch (err) {
            console.error("Save template error:", err);
            toast.error("Failed to save certificate template.");
        } finally {
            setIsSavingTemplate(false);
        }
    };

    const executeGeneration = useCallback(async (overrideAction?: 'save' | 'download' | 'email') => {
        const mode = overrideAction || actionType;
        if (!certRef.current) return;
        if (!certData.recipientName.trim()) { toast.error('Recipient name is required'); return; }

        setIsGenerating(true);
        setActionType(mode);

        const actionLabel = mode === 'email'
            ? 'Generating & sending email...'
            : mode === 'download'
                ? 'Generating & Downloading PDF...'
                : 'Generating & Anchoring to Blockchain...';
        toast.info(actionLabel);

        try {
            const codePrefix = targetLearner?.idNumber ? targetLearner.idNumber.slice(-4) : '0000';
            const verificationCode = certData.verificationCode || `CERT${Date.now().toString().slice(-6)}${codePrefix}`;
            const verifyUrl = `${getBaseUrl()}/verify/${verificationCode}`;

            setCertData(prev => ({ ...prev, verificationCode, verifyUrl }));
            await new Promise(resolve => setTimeout(resolve, 500));

            const canvas = await captureCertificateCanvas(certRef.current);

            const pdf = new jsPDF({ orientation: 'landscape', unit: 'mm', format: 'a4', compress: true });
            pdf.addImage(canvas.toDataURL('image/jpeg', 0.95), 'JPEG', 0, 0, 297, 210);
            const pdfBlob = pdf.output('blob');

            const pdfBase64 = await blobToDataUrl(pdfBlob);

            const storage = getStorage();
            const safeName = certData.recipientName.replace(/[^a-zA-Z0-9]/g, '_');
            const fileName = `ad_hoc_certs/${Date.now()}_${safeName}.pdf`;
            const storageRef = ref(storage, fileName);
            await uploadBytes(storageRef, pdfBlob);
            const downloadUrl = await getDownloadURL(storageRef);

            let blockchainTxHash = null;
            let ipfsHash = null;
            let blockchainStatus = 'pending';

            try {
                toast.info("Anchoring to Ethereum Sepolia Blockchain...");
                const functions = getFunctions();
                const issueBlockchainCertificate = httpsCallable(functions, 'issueBlockchainCertificate');

                const bcResponse: any = await issueBlockchainCertificate({
                    verificationCode,
                    learnerName: certData.recipientName,
                    idNumber: targetLearner?.idNumber || 'N/A',
                    qualification: certData.programme,
                    issueDate: certData.issueDate,
                    eisaStatus: finalCertType,
                    pdfBase64: pdfBase64
                });

                if (bcResponse.data?.success) {
                    blockchainTxHash = bcResponse.data.transactionHash;
                    ipfsHash = bcResponse.data.ipfsHash;
                    blockchainStatus = 'anchored';
                    toast.success("Successfully anchored to Blockchain!");
                }
            } catch (bcError) {
                console.error("Blockchain anchoring failed:", bcError);
                toast.warning("PDF saved, but blockchain anchoring failed.");
            }

            const targetFolderObj = (myCertificateGroups || []).find((g: any) => g.id === certData.groupId);
            const savedFolderName = targetFolderObj?.name || (certData.groupId === 'general' || !certData.groupId ? 'General Certificates' : 'Workspace Folder');

            const certRecord = {
                recipientName: certData.recipientName,
                recipientEmail: certData.recipientEmail || null,
                learnerId: targetLearner?.id || null,
                courseId: certData.courseId || null,
                containerId: certData.containerId || null,
                type: finalCertType,
                courseName: certData.programme,
                issueDate: certData.issueDate,

                pdfUrl: downloadUrl,
                verificationCode: verificationCode,
                verifyUrl: verifyUrl,
                blockchainTxHash: blockchainTxHash,
                ipfsHash: ipfsHash,
                blockchainStatus: blockchainStatus,
                showQrCode: certData.showQrCode !== false,

                groupId: certData.groupId || 'general',
                templateUsed: certData.template,
                createdBy: user?.uid || 'Admin',
                createdAt: serverTimestamp(),
                isEmailed: false,
                collaborators: []
            };

            const newCertRef = await addDoc(collection(db, 'ad_hoc_certificates'), certRecord);

            if (targetLearner?.id) {
                await updateDoc(doc(db, 'learners', targetLearner.id), {
                    certificates: arrayUnion({
                        id: newCertRef.id,
                        courseId: certData.courseId || null,
                        type: finalCertType,
                        courseName: certData.programme,
                        issueDate: certData.issueDate,
                        pdfUrl: downloadUrl,
                        verificationCode: verificationCode,
                        createdAt: new Date().toISOString()
                    })
                });
            }

            if (mode === 'email' && certData.recipientEmail) {
                const functions = getFunctions();
                const sendAdHocEmail = httpsCallable(functions, 'sendAdHocCertificate');
                await sendAdHocEmail({ email: certData.recipientEmail, recipientName: certData.recipientName, pdfUrl: downloadUrl, awardTitle: finalCertType, courseName: certData.programme });
                await updateDoc(newCertRef, { isEmailed: true, emailedAt: serverTimestamp() });
                toast.success(`Certificate saved to "${savedFolderName}" & emailed to ${certData.recipientEmail}!`);
            } else if (mode === 'download') {
                pdf.save(`Certificate_${safeName}.pdf`);
                toast.success(`Certificate downloaded & saved to "${savedFolderName}"!`);
            } else if (mode === 'save') {
                toast.success(`Certificate saved to "${savedFolderName}" & anchored to Blockchain!`);
            }

            if (fetchAdHocCertificates) await fetchAdHocCertificates(true);
            resetForm();
            navigate('/admin?tab=studio', { replace: true, state: {} });
            setView('folders');
        } catch (error: any) {
            console.error('Studio Error:', error);
            toast.error(`Studio Error: ${error?.message || 'Failed to process.'}`);
        } finally { setIsGenerating(false); }
    }, [certRef, certData, actionType, toast, finalCertType, user, targetLearner, fetchAdHocCertificates, navigate, myCertificateGroups]);

    const handleStartBulkReview = (rows: any[], settings: any, sendEmails: boolean) => {
        setShowBulkModal(false);
        const fullyMappedData = rows.map((row: any) => ({
            ...certData,
            ...settings,
            recipientName: row.Name || row.name || row['Full Name'] || row.Recipient || 'Unknown',
            recipientEmail: row.Email || row.email || row['Email Address'] || '',
            programme: row.Course || row.course || row.Programme || settings.programme
        }));

        setBulkData(fullyMappedData);
        setBulkSettings(settings);
        setBulkSendEmails(sendEmails);
        setBulkCurrentIndex(0);
        setCertData(fullyMappedData[0]);
        setView('bulk-review');
    };

    const executeFinalBulkProcessing = async () => {
        setIsBulkGenerating(true);

        let successCount = 0;

        try {
            for (let i = 0; i < bulkData.length; i++) {
                setBulkProgress({ current: i + 1, total: bulkData.length, status: 'Preparing document verification data...' });
                const currentCert = bulkData[i];

                const codePrefix = currentCert.recipientName.substring(0, 3).toUpperCase().replace(/[^A-Z]/g, 'X');
                const verificationCode = `CERT${Date.now().toString().slice(-6)}${codePrefix}`;
                const verifyUrl = `${getBaseUrl()}/verify/${verificationCode}`;

                const activeCertData = {
                    ...currentCert,
                    verificationCode,
                    verifyUrl
                };

                setCertData(activeCertData);
                await new Promise(r => setTimeout(r, 600));

                if (!certRef.current) continue;

                setBulkProgress({ current: i + 1, total: bulkData.length, status: 'Capturing High-Resolution PDF...' });
                const canvas = await captureCertificateCanvas(certRef.current);
                const pdf = new jsPDF({ orientation: 'landscape', unit: 'mm', format: 'a4', compress: true });
                pdf.addImage(canvas.toDataURL('image/jpeg', 0.95), 'JPEG', 0, 0, 297, 210);
                const pdfBlob = pdf.output('blob');

                const pdfBase64 = await blobToDataUrl(pdfBlob);

                setBulkProgress({ current: i + 1, total: bulkData.length, status: 'Uploading securely to Cloud Storage...' });
                const safeName = activeCertData.recipientName.replace(/[^a-zA-Z0-9]/g, '_');
                const fileName = `ad_hoc_certs/bulk_${Date.now()}_${safeName}.pdf`;
                const storageRef = ref(getStorage(), fileName);
                await uploadBytes(storageRef, pdfBlob);
                const downloadUrl = await getDownloadURL(storageRef);

                let blockchainTxHash = null;
                let ipfsHash = null;
                let blockchainStatus = 'pending';

                if (bulkSettings?.mintToBlockchain) {
                    setBulkProgress({ current: i + 1, total: bulkData.length, status: 'Minting to Ethereum Sepolia Blockchain...' });
                    try {
                        const functions = getFunctions();
                        const issueBlockchainCertificate = httpsCallable(functions, 'issueBlockchainCertificate');

                        const bcResponse: any = await issueBlockchainCertificate({
                            verificationCode,
                            learnerName: activeCertData.recipientName,
                            idNumber: 'N/A',
                            qualification: activeCertData.programme,
                            issueDate: activeCertData.issueDate,
                            eisaStatus: activeCertData.certType,
                            pdfBase64: pdfBase64
                        });

                        if (bcResponse.data?.success) {
                            blockchainTxHash = bcResponse.data.transactionHash;
                            ipfsHash = bcResponse.data.ipfsHash;
                            blockchainStatus = 'anchored';
                        }
                    } catch (bcError) {
                        console.warn(`Bulk blockchain anchoring failed for ${activeCertData.recipientName}:`, bcError);
                    }
                } else {
                    blockchainStatus = 'not_requested';
                }

                setBulkProgress({ current: i + 1, total: bulkData.length, status: 'Saving to Workspace Directory...' });
                const newCertRef = await addDoc(collection(db, 'ad_hoc_certificates'), {
                    recipientName: activeCertData.recipientName,
                    recipientEmail: activeCertData.recipientEmail || null,
                    courseId: activeCertData.courseId || null,
                    type: activeCertData.certType,
                    courseName: activeCertData.programme,
                    issueDate: activeCertData.issueDate,

                    pdfUrl: downloadUrl,
                    verificationCode: verificationCode,
                    verifyUrl: verifyUrl,
                    blockchainTxHash: blockchainTxHash,
                    ipfsHash: ipfsHash,
                    blockchainStatus: blockchainStatus,
                    showQrCode: activeCertData.showQrCode !== false,

                    groupId: activeCertData.groupId || 'general',
                    templateUsed: activeCertData.template,
                    createdBy: user?.uid || 'Admin',
                    createdAt: serverTimestamp(),
                    isEmailed: false,
                    emailStatus: (bulkSendEmails && activeCertData.recipientEmail) ? 'pending' : 'not_requested',
                    isBulkUpload: true,
                    collaborators: []
                });

                if (bulkSendEmails && activeCertData.recipientEmail) {
                    setBulkProgress({ current: i + 1, total: bulkData.length, status: 'Dispatching via Email...' });
                    try {
                        const sendAdHocEmail = httpsCallable(getFunctions(), 'sendAdHocCertificate');
                        await sendAdHocEmail({ email: activeCertData.recipientEmail, recipientName: activeCertData.recipientName, pdfUrl: downloadUrl, awardTitle: activeCertData.certType, courseName: activeCertData.programme });
                        await updateDoc(newCertRef, { isEmailed: true, emailStatus: 'sent', emailedAt: serverTimestamp() });
                    } catch (emailError: any) {
                        console.error(`Failed to send email to ${activeCertData.recipientEmail}:`, emailError);
                        await updateDoc(newCertRef, { emailStatus: 'failed', emailError: emailError?.message || 'Cloud function failed' });
                    }
                }
                successCount++;

                setBulkProgress({ current: i + 1, total: bulkData.length, status: 'Network cooldown...' });
                await new Promise(r => setTimeout(r, 1000));
            }

            toast.success(`Bulk Operation Complete: ${successCount} certificates generated & processed successfully.`);
            if (fetchAdHocCertificates) fetchAdHocCertificates(true);
        } catch (error) {
            console.error("Bulk process failed:", error);
            toast.error("A critical error interrupted the bulk generation loop.");
        } finally {
            setIsBulkGenerating(false);
            setBulkData([]);
            setBulkSettings(null);
            setBulkProgress({ current: 0, total: 0, status: '' });
            resetForm();
            setView('folders');
        }
    };

    const canvasBackdrop: React.CSSProperties = {
        backgroundColor: 'var(--do-ink-deep)',
        backgroundImage: 'radial-gradient(rgba(148,163,184,0.28) 1px, transparent 1px)',
        backgroundSize: '22px 22px',
        backgroundPosition: `${pan.x}px ${pan.y}px`
    };

    const totalCerts = myAdHocCertificates.length;
    const emailedCount = myAdHocCertificates.filter((c: any) => c.isEmailed).length;
    const anchoredCount = myAdHocCertificates.filter((c: any) => c.blockchainStatus === 'anchored').length;
    const emailedPct = totalCerts > 0 ? Math.round((emailedCount / totalCerts) * 100) : 0;
    const anchoredPct = totalCerts > 0 ? Math.round((anchoredCount / totalCerts) * 100) : 0;

    return (
        <div
            ref={rootRef}
            className="do-page do-reg-page"
            style={{
                display: 'flex',
                flexDirection: 'column',
                padding: 0,
                height: rootHeight ? `${rootHeight}px` : '100%',
                maxHeight: rootHeight ? `${rootHeight}px` : undefined,
                minHeight: 0,
                overflow: 'hidden',
                position: 'relative'
            }}
        >
            <ToastContainer toasts={toast.toasts} onClose={toast.closeToast} />

            {folderToDelete && (
                <div style={{ position: 'relative', zIndex: 999999 }}>
                    <StatusModal
                        type="warning"
                        title="Delete Workspace Folder"
                        message={`Are you sure you want to delete the folder "${folderToDelete.name}"?\n\nDon't worry! All certificates currently inside this folder will be safely preserved and moved back to the General Certificates workspace.`}
                        confirmText="Yes, Delete Folder"
                        onClose={executeDeleteFolder}
                        onCancel={() => setFolderToDelete(null)}
                    />
                </div>
            )}

            {shareModalConfig.isOpen && (
                <ShareModal
                    isOpen={shareModalConfig.isOpen}
                    onClose={() => setShareModalConfig({ ...shareModalConfig, isOpen: false })}
                    targetId={shareModalConfig.targetId}
                    targetType={shareModalConfig.targetType}
                    targetName={shareModalConfig.targetName}
                    initialCollaborators={shareModalConfig.collaborators}
                    verifyUrl={shareModalConfig.verifyUrl}
                    onSave={handleSaveCollaborators}
                />
            )}

            {/* ZIP EXPORT OVERLAY */}
            {isExportingZip && (
                <div style={{ position: 'absolute', inset: 0, background: 'rgba(244,247,248,0.95)', zIndex: 9999, display: 'flex', flexDirection: 'column', alignItems: 'center', justifyContent: 'center', gap: 12 }}>
                    <div className="do-card__icon" style={{ width: 52, height: 52 }}><Loader2 size={24} className="spin" /></div>
                    <h2 style={{ fontFamily: 'var(--font-heading)', color: 'var(--do-ink)', fontSize: '1.25rem', margin: 0, textTransform: 'uppercase', letterSpacing: '0.06em' }}>
                        Creating Folder ZIP Archive
                    </h2>
                    <p style={{ color: 'var(--do-muted)', fontSize: '0.9rem', margin: 0 }}>
                        Downloading & Bundling <strong style={{ color: 'var(--do-accent-deep)' }}>{zipProgress.current}</strong> of {zipProgress.total} PDFs…
                    </p>
                </div>
            )}

            {/* BULK PROCESSING LIVE PROGRESS OVERLAY */}
            {isBulkGenerating && createPortal(
                <div style={{ position: 'fixed', inset: 0, width: '100vw', height: '100vh', background: 'rgba(244,247,248,0.96)', zIndex: 999999, display: 'flex', flexDirection: 'column', alignItems: 'center', justifyContent: 'center', gap: 12 }}>
                    <div className="do-card__icon" style={{ width: 56, height: 56 }}><Loader2 size={26} className="spin" /></div>
                    <h2 style={{ fontFamily: 'var(--font-heading)', color: 'var(--do-ink)', fontSize: '1.35rem', margin: 0, textTransform: 'uppercase', letterSpacing: '0.06em' }}>
                        Generating Batch Certificates
                    </h2>
                    <p style={{ color: 'var(--do-muted)', fontSize: '0.95rem', margin: 0 }}>
                        Processing <strong style={{ color: 'var(--do-ink)', fontSize: '1.15rem' }}>{bulkProgress.current}</strong> of {bulkProgress.total}…
                    </p>
                    <div className="do-chip" style={{ padding: '6px 14px', fontSize: '0.72rem' }}>
                        {bulkProgress.status || 'Initializing…'}
                    </div>
                    {bulkSettings?.mintToBlockchain && (
                        <span className="do-status do-t-ok">
                            <ShieldCheck size={13} /> Minting to Blockchain Enabled ({bulkProgress.current} / {bulkProgress.total})
                        </span>
                    )}
                    <p style={{ marginTop: 12, fontSize: '0.75rem', color: '#dc2626', fontWeight: 700, textTransform: 'uppercase', letterSpacing: '0.06em' }}>
                        Do not close this tab or switch windows.
                    </p>
                </div>,
                document.body
            )}

            {showBulkModal && (
                <BulkGeneratorModal
                    certificateGroups={myCertificateGroups}
                    courses={systemCourses}
                    onClose={() => setShowBulkModal(false)}
                    onStart={handleStartBulkReview}
                    onCreateFolder={async (name) => {
                        try {
                            const newDocRef = await addDoc(collection(db, 'certificate_groups'), {
                                name: name,
                                createdAt: serverTimestamp(),
                                createdBy: user?.uid || 'Admin',
                                collaborators: []
                            });
                            if (fetchCertificateGroups) await fetchCertificateGroups(true);
                            toast.success("Folder created successfully!");
                            return newDocRef.id;
                        } catch {
                            toast.error("Failed to create folder");
                            return null;
                        }
                    }}
                />
            )}

            {/* ── LAYER 1 · HERO HEADER ── */}
            {view !== 'bulk-review' && (
                <header
                    className="do-hero"
                    style={{
                        flexShrink: 0,
                        paddingBottom: view === 'folders' && studioLandingTab === 'adhoc' ? '3.35rem' : '1.5rem',
                        marginBottom: view === 'folders' && studioLandingTab === 'adhoc' ? 0 : '1rem'
                    }}
                >
                    <div className="do-hero__left">
                        <div className="do-hero__icon"><Award size={28} /></div>
                        <div>
                            <div style={{ display: 'flex', alignItems: 'center', gap: 10, marginBottom: 4 }}>
                                {view === 'inside-folder' && (
                                    <button type="button" className="do-hero__back" onClick={() => setView('folders')}>
                                        <ArrowLeft size={13} /> Back to Folders
                                    </button>
                                )}
                                {view === 'studio' && (
                                    <button
                                        type="button"
                                        className="do-hero__back"
                                        onClick={() => { resetForm(); navigate('/admin?tab=studio', { replace: true, state: {} }); setView('folders'); }}
                                    >
                                        <ChevronLeft size={13} /> Cancel Design
                                    </button>
                                )}
                                <span className="do-hero__eyebrow" style={{ margin: 0 }}>
                                    Credentials & Verifiable Awards
                                </span>
                            </div>
                            <h1 className="do-hero__title">
                                {view === 'folders' ? 'Certificate Studio' : view === 'inside-folder' ? activeFolder?.name : 'Design Certificate'}
                            </h1>
                            <p className="do-hero__sub">
                                {targetLearner
                                    ? `Issuing Official Certificate for ${targetLearner.fullName}`
                                    : 'Design custom ad-hoc awards, reusable course templates, and blockchain-anchored credentials.'}
                            </p>
                        </div>
                    </div>

                    <div className="do-hero__right">
                        <span className="do-pill is-ok">
                            <ShieldCheck size={12} /> {anchoredCount} Blockchain Anchored
                        </span>

                        <div style={{ display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap', justifyContent: 'flex-end' }}>
                            {view === 'folders' && studioLandingTab === 'adhoc' && (
                                <>
                                    <button type="button" className="do-btn do-btn--hero-ghost" onClick={() => setShowBulkModal(true)}>
                                        <UploadCloud size={13} /> Import Spreadsheet
                                    </button>
                                    <button type="button" className="do-btn do-btn--accent" onClick={() => { resetForm(); setView('studio'); }}>
                                        <Plus size={13} /> Single Certificate
                                    </button>
                                </>
                            )}
                            {view === 'folders' && studioLandingTab === 'course_templates' && (
                                <button type="button" className="do-btn do-btn--accent" onClick={() => { resetForm(); setView('studio'); }}>
                                    <Plus size={13} /> Create Course Template
                                </button>
                            )}
                            {view === 'inside-folder' && activeFolder && (
                                <>
                                    <button
                                        type="button"
                                        className="do-btn do-btn--hero-ghost"
                                        onClick={() => handleExportFolderZip(activeFolder)}
                                        title="Export all PDF certificates in this folder as a ZIP archive"
                                    >
                                        <Archive size={13} /> Export Folder (ZIP)
                                    </button>
                                    <button
                                        type="button"
                                        className="do-btn do-btn--accent"
                                        onClick={() => { resetForm(); setCertData(prev => ({ ...prev, groupId: activeFolder.id })); setView('studio'); }}
                                    >
                                        <Plus size={13} /> Create in Folder
                                    </button>
                                </>
                            )}
                            {view === 'studio' && (
                                <>
                                    <button
                                        type="button"
                                        className="do-btn do-btn--hero-ghost"
                                        disabled={isSavingTemplate}
                                        onClick={handleSaveAsReusableTemplate}
                                        title="Save this template so it can be selected when launching Cohort Runs"
                                    >
                                        {isSavingTemplate ? <Loader2 className="spin" size={13} /> : <Save size={13} />}
                                        {editingTemplateId ? 'Update Template' : 'Save Template'}
                                    </button>

                                    <button
                                        type="button"
                                        className="do-btn do-btn--hero-ghost"
                                        disabled={isGenerating}
                                        onClick={() => executeGeneration('save')}
                                        title="Save certificate to workspace folder and anchor to blockchain"
                                    >
                                        {isGenerating && actionType === 'save' ? <Loader2 className="spin" size={13} /> : <ShieldCheck size={13} />}
                                        Save & Mint
                                    </button>

                                    <button
                                        type="button"
                                        className="do-btn do-btn--accent"
                                        disabled={isGenerating}
                                        onClick={() => executeGeneration('download')}
                                    >
                                        {isGenerating && actionType === 'download' ? <Loader2 className="spin" size={13} /> : <Download size={13} />}
                                        Download PDF
                                    </button>

                                    <button
                                        type="button"
                                        className="do-btn do-btn--hero-ghost"
                                        disabled={isGenerating || !certData.recipientEmail}
                                        onClick={() => executeGeneration('email')}
                                    >
                                        {isGenerating && actionType === 'email' ? <Loader2 className="spin" size={13} /> : <Mail size={13} />}
                                        Email
                                    </button>
                                </>
                            )}
                        </div>
                    </div>
                </header>
            )}

            {/* ── LAYER 2 · FLOATING KPI CARDS (Ad-Hoc Landing View) ── */}
            {view === 'folders' && studioLandingTab === 'adhoc' && !isLoadingData && (
                <section className="do-actions" aria-label="Certificate Studio Metrics" style={{ flexShrink: 0, marginBottom: '1.15rem' }}>
                    <StudioStatCard
                        index={0}
                        tone="info"
                        icon={<Layers size={18} />}
                        label="Total Folders"
                        status="Workspaces"
                        value={myCertificateGroups.length + 1}
                        pct={100}
                        ofText="active"
                        hint="Shared and private certificate workspaces"
                    />
                    <StudioStatCard
                        index={1}
                        tone="ok"
                        icon={<Award size={18} />}
                        label="Issued Certificates"
                        status={`${anchoredPct}% on-chain`}
                        value={totalCerts}
                        pct={anchoredPct}
                        ofText={`(${anchoredCount} anchored)`}
                        hint="Verifiable PDF & Ethereum Sepolia credentials"
                    />
                    <StudioStatCard
                        index={2}
                        tone="warn"
                        icon={<Mail size={18} />}
                        label="Emailed Successfully"
                        status={`${emailedPct}% dispatched`}
                        value={emailedCount}
                        pct={emailedPct}
                        ofText={`(${totalCerts - emailedCount} download-only)`}
                        hint="Direct recipient email delivery tracking"
                    />
                </section>
            )}

            {/* ── WORKSPACE AREA ── */}
            <div style={{ flex: 1, minHeight: 0, overflow: isStudioView ? 'hidden' : 'auto', display: 'flex', flexDirection: 'column', gap: '1rem' }}>

                {/* DUAL TAB SWITCHER & TOOLBAR */}
                {view === 'folders' && (
                    <div className="do-panel" style={{ flexShrink: 0 }}>
                        <div className="do-att-tabs" role="tablist">
                            <button
                                type="button"
                                className={`do-att-tab ${studioLandingTab === 'adhoc' ? 'is-active' : ''}`}
                                onClick={() => setStudioLandingTab('adhoc')}
                            >
                                <Folder size={14} /> Ad-Hoc & Manual Workspaces <span className="do-chip">{myCertificateGroups.length + 1}</span>
                            </button>

                            <button
                                type="button"
                                className={`do-att-tab ${studioLandingTab === 'course_templates' ? 'is-active' : ''}`}
                                onClick={() => setStudioLandingTab('course_templates')}
                            >
                                <BookOpen size={14} /> Course Assigned Templates <span className="do-chip">{courseTemplates.length}</span>
                            </button>
                        </div>

                        {studioLandingTab === 'adhoc' && !isLoadingData && (
                            <div className="do-toolbar" style={{ borderTop: 'none' }}>
                                <div className="do-toolbar__left" style={{ flex: 1 }}>
                                    <div className="do-field" style={{ flex: '1 1 240px', maxWidth: 340 }}>
                                        <Search size={14} />
                                        <input
                                            type="text"
                                            placeholder="Search folders…"
                                            value={folderSearchQuery}
                                            onChange={e => setFolderSearchQuery(e.target.value)}
                                            style={{ width: '100%' }}
                                        />
                                        {folderSearchQuery && (
                                            <button type="button" onClick={() => setFolderSearchQuery('')} style={{ background: 'none', border: 'none', cursor: 'pointer', display: 'flex', padding: 0 }}>
                                                <X size={13} color="var(--do-muted)" />
                                            </button>
                                        )}
                                    </div>
                                </div>

                                <div className="do-toolbar__right">
                                    {showNewFolderInput ? (
                                        <div style={{ display: 'flex', gap: 6, alignItems: 'center' }}>
                                            <input
                                                className="do-field"
                                                style={{ width: 220, height: 34 }}
                                                value={newFolderName}
                                                onChange={e => setNewFolderName(e.target.value)}
                                                placeholder="Enter folder name…"
                                                autoFocus
                                            />
                                            <button type="button" className="do-btn do-btn--accent" onClick={handleCreateFolder}>Save</button>
                                            <button type="button" className="do-btn do-btn--outline" onClick={() => setShowNewFolderInput(false)}>Cancel</button>
                                        </div>
                                    ) : (
                                        <button type="button" className="do-btn do-btn--ink" onClick={() => setShowNewFolderInput(true)}>
                                            <FolderPlus size={13} /> New Folder
                                        </button>
                                    )}
                                </div>
                            </div>
                        )}

                        {studioLandingTab === 'course_templates' && (
                            <div className="do-toolbar" style={{ borderTop: 'none' }}>
                                <div className="do-toolbar__left" style={{ flex: 1 }}>
                                    <div className="do-field" style={{ flex: '1 1 240px', maxWidth: 340 }}>
                                        <Search size={14} />
                                        <input
                                            type="text"
                                            placeholder="Search course templates…"
                                            value={templateSearchQuery}
                                            onChange={e => setTemplateSearchQuery(e.target.value)}
                                            style={{ width: '100%' }}
                                        />
                                        {templateSearchQuery && (
                                            <button type="button" onClick={() => setTemplateSearchQuery('')} style={{ background: 'none', border: 'none', cursor: 'pointer', display: 'flex', padding: 0 }}>
                                                <X size={13} color="var(--do-muted)" />
                                            </button>
                                        )}
                                    </div>
                                </div>

                                <div className="do-toolbar__right">
                                    <button type="button" className="do-btn do-btn--ink" onClick={() => { resetForm(); setView('studio'); }}>
                                        <Plus size={13} /> Create Course Template
                                    </button>
                                </div>
                            </div>
                        )}
                    </div>
                )}

                {/* INSIDE FOLDER SEARCH TOOLBAR */}
                {view === 'inside-folder' && !isLoadingData && (
                    <div className="do-panel" style={{ flexShrink: 0 }}>
                        <div className="do-toolbar" style={{ borderTop: 'none' }}>
                            <div className="do-toolbar__left" style={{ flex: 1 }}>
                                <div className="do-field" style={{ flex: '1 1 240px', maxWidth: 360 }}>
                                    <Search size={14} />
                                    <input
                                        type="text"
                                        placeholder="Search recipient names or courses…"
                                        value={certSearchQuery}
                                        onChange={e => setCertSearchQuery(e.target.value)}
                                        style={{ width: '100%' }}
                                    />
                                    {certSearchQuery && (
                                        <button type="button" onClick={() => setCertSearchQuery('')} style={{ background: 'none', border: 'none', cursor: 'pointer', display: 'flex', padding: 0 }}>
                                            <X size={13} color="var(--do-muted)" />
                                        </button>
                                    )}
                                </div>
                            </div>
                            <div className="do-toolbar__right">
                                <span className="do-chip">{getCertificatesForActiveFolder().length} Document(s)</span>
                            </div>
                        </div>
                    </div>
                )}

                {/* ── FOLDERS GRID ── */}
                {view === 'folders' && studioLandingTab === 'adhoc' && (
                    isLoadingData ? (
                        <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'center', justifyContent: 'center', height: '100%', gap: '1rem' }}>
                            <Loader message='Loading Workspace...' />
                        </div>
                    ) : (
                        <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(340px, 1fr))', gap: '1.15rem' }}>
                            {showGeneralFolder && (
                                <div className="do-panel do-t-info" style={{ borderTop: '3px solid var(--t)', display: 'flex', flexDirection: 'column', justifyContent: 'space-between' }}>
                                    <div>
                                        <div className="do-panel__head">
                                            <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                                                <Folder size={16} color="var(--do-ink)" />
                                                <h3>General Certificates</h3>
                                            </div>
                                            <span className="do-status do-t-neutral">System Default</span>
                                        </div>
                                        <div className="do-panel__body" style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
                                            <div className="do-modal__subject">
                                                <span>Contents</span>
                                                <strong>{myAdHocCertificates.filter((c: any) => !c.groupId || c.groupId === 'general').length} Documents</strong>
                                            </div>
                                            <div style={{ fontSize: '0.76rem', color: 'var(--do-muted)' }}>
                                                Default workspace for uncategorized or single certificates.
                                            </div>
                                        </div>
                                    </div>
                                    <div style={{ display: 'flex', gap: 8, padding: '0.7rem 1.25rem', background: 'var(--do-canvas)', borderTop: '1px solid var(--do-line)' }}>
                                        <button
                                            type="button"
                                            className="do-btn do-btn--outline"
                                            style={{ flex: 1, justifyContent: 'center' }}
                                            onClick={() => handleExportFolderZip({ id: 'general', name: 'General Certificates' })}
                                        >
                                            <Archive size={12} /> Export ZIP
                                        </button>
                                        <button
                                            type="button"
                                            className="do-btn do-btn--ink"
                                            style={{ flex: 1, justifyContent: 'center' }}
                                            onClick={() => { setActiveFolder({ id: 'general', name: 'General Certificates' }); setView('inside-folder'); }}
                                        >
                                            Open Folder <ArrowRight size={12} />
                                        </button>
                                    </div>
                                </div>
                            )}

                            {filteredFolders.map((group: any) => {
                                const certCount = myAdHocCertificates.filter((c: any) => c.groupId === group.id).length;
                                const isShared = group.collaborators?.length > 0;
                                const createdDate = group.createdAt?.toDate ? new Date(group.createdAt.toDate()).toLocaleDateString('en-ZA') : 'Recently';

                                return (
                                    <div key={group.id} className="do-panel do-t-ok" style={{ borderTop: '3px solid var(--t)', display: 'flex', flexDirection: 'column', justifyContent: 'space-between' }}>
                                        <div>
                                            <div className="do-panel__head" style={{ gap: 8 }}>
                                                {editingFolderId === group.id ? (
                                                    <div style={{ display: 'flex', gap: 6, alignItems: 'center', width: '100%' }}>
                                                        <input
                                                            className="do-field"
                                                            style={{ flex: 1, height: 32 }}
                                                            autoFocus
                                                            value={editFolderName}
                                                            onChange={e => setEditFolderName(e.target.value)}
                                                            onKeyDown={e => { if (e.key === 'Enter') handleRenameFolder(group.id); if (e.key === 'Escape') setEditingFolderId(null); }}
                                                        />
                                                        <button type="button" className="do-btn do-btn--accent do-btn--xs" onClick={() => handleRenameFolder(group.id)}>Save</button>
                                                    </div>
                                                ) : (
                                                    <>
                                                        <div style={{ display: 'flex', alignItems: 'center', gap: 8, minWidth: 0, flex: 1 }}>
                                                            <Folder size={16} color="var(--do-accent-deep)" style={{ flexShrink: 0 }} />
                                                            <h3 style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{group.name}</h3>
                                                        </div>
                                                        <div className="do-act-row" style={{ flexShrink: 0 }}>
                                                            <button type="button" className="do-btn do-btn--outline do-btn--xs" onClick={(e) => { e.stopPropagation(); setEditingFolderId(group.id); setEditFolderName(group.name); }} title="Rename Folder">
                                                                <Edit2 size={11} />
                                                            </button>
                                                            <button type="button" className="do-btn do-btn--crit do-btn--xs" onClick={(e) => triggerDeleteFolder(e, group)} title="Delete Folder">
                                                                <Trash2 size={11} />
                                                            </button>
                                                        </div>
                                                    </>
                                                )}
                                            </div>

                                            {editingFolderId !== group.id && (
                                                <div className="do-panel__body" style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
                                                    <div className="do-modal__subject" style={{ borderLeftColor: 'var(--do-accent-deep)' }}>
                                                        <span>Contents</span>
                                                        <strong>{certCount} Documents</strong>
                                                    </div>
                                                    <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', fontSize: '0.75rem', color: 'var(--do-muted)' }}>
                                                        <span>Created: {createdDate}</span>
                                                        <span className={`do-status ${isShared ? 'do-t-info' : 'do-t-ok'}`}>
                                                            {isShared ? `Shared (${group.collaborators.length})` : 'Private'}
                                                        </span>
                                                    </div>
                                                </div>
                                            )}
                                        </div>

                                        {editingFolderId !== group.id && (
                                            <div style={{ display: 'flex', gap: 6, padding: '0.7rem 1.25rem', background: 'var(--do-canvas)', borderTop: '1px solid var(--do-line)' }}>
                                                <button type="button" className="do-btn do-btn--outline" onClick={(e) => { e.stopPropagation(); handleExportFolderZip(group); }} title="Export ZIP Archive">
                                                    <Archive size={12} /> ZIP
                                                </button>
                                                <button type="button" className="do-btn do-btn--outline" style={{ flex: 1, justifyContent: 'center' }} onClick={(e) => { e.stopPropagation(); setShareModalConfig({ isOpen: true, targetId: group.id, targetType: 'folder', targetName: group.name, collaborators: group.collaborators || [] }); }}>
                                                    <UserPlus size={12} /> Share
                                                </button>
                                                <button type="button" className="do-btn do-btn--ink" style={{ flex: 1, justifyContent: 'center' }} onClick={() => { setActiveFolder(group); setView('inside-folder'); }}>
                                                    Open <ArrowRight size={12} />
                                                </button>
                                            </div>
                                        )}
                                    </div>
                                );
                            })}

                            {filteredFolders.length === 0 && !showGeneralFolder && (
                                <div className="do-panel" style={{ gridColumn: '1 / -1' }}>
                                    <div className="do-empty" style={{ flexDirection: 'column', gap: '0.65rem', padding: '3rem' }}>
                                        <Search size={36} color="var(--do-ink)" />
                                        <strong style={{ fontFamily: 'var(--font-heading)', fontSize: '0.92rem', textTransform: 'uppercase', letterSpacing: '0.08em', color: 'var(--do-ink)', fontStyle: 'normal' }}>No Folders Found</strong>
                                        <span>Create a folder or adjust your search parameters.</span>
                                    </div>
                                </div>
                            )}
                        </div>
                    )
                )}

                {/* ── COURSE ASSIGNED TEMPLATES TAB ── */}
                {view === 'folders' && studioLandingTab === 'course_templates' && (
                    filteredCourseTemplates.length === 0 ? (
                        <div className="do-panel">
                            <div className="do-empty" style={{ flexDirection: 'column', gap: '0.65rem', padding: '3.5rem' }}>
                                <BookOpen size={38} color="var(--do-ink)" />
                                <strong style={{ fontFamily: 'var(--font-heading)', fontSize: '0.92rem', textTransform: 'uppercase', letterSpacing: '0.08em', color: 'var(--do-ink)', fontStyle: 'normal' }}>
                                    No Course Templates Configured
                                </strong>
                                <span>Save a custom template here to make it selectable when launching Cohort Runs.</span>
                            </div>
                        </div>
                    ) : (
                        <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(340px, 1fr))', gap: '1.15rem' }}>
                            {filteredCourseTemplates.map((tmpl: any) => {
                                const matchedCourse = systemCourses.find((c: any) => c.id === tmpl.courseId);
                                const linkedTitle = matchedCourse?.title || matchedCourse?.name || tmpl.programmeName || 'General Course Template';

                                return (
                                    <div key={tmpl.id} className="do-panel do-t-violet" style={{ borderTop: '3px solid var(--t)', display: 'flex', flexDirection: 'column', justifyContent: 'space-between' }}>
                                        <div>
                                            <div className="do-panel__head">
                                                <div style={{ minWidth: 0 }}>
                                                    <span className="do-status do-t-violet" style={{ marginBottom: 4 }}>
                                                        {tmpl.templateVisual ? `${tmpl.templateVisual.toUpperCase()} TEMPLATE` : 'LUXURY TEMPLATE'}
                                                    </span>
                                                    <h3 style={{ marginTop: 4 }}>{tmpl.title || linkedTitle}</h3>
                                                </div>
                                            </div>

                                            <div className="do-panel__body" style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
                                                <div className="do-modal__subject">
                                                    <span>Linked Course</span>
                                                    <strong>{linkedTitle}</strong>
                                                </div>
                                                <div style={{ fontSize: '0.78rem', color: 'var(--do-muted)' }}>
                                                    <strong style={{ color: 'var(--do-ink)' }}>Award:</strong> {tmpl.certType || 'Certificate of Competence'}
                                                </div>
                                                <div style={{ fontSize: '0.78rem', color: 'var(--do-muted)' }}>
                                                    <strong style={{ color: 'var(--do-ink)' }}>Signatory:</strong> {tmpl.signatoryName || 'Zakhele Tinga'} ({tmpl.signatoryTitle || 'Academic Manager'})
                                                </div>
                                            </div>
                                        </div>

                                        <div style={{ display: 'flex', gap: 8, padding: '0.7rem 1.25rem', background: 'var(--do-canvas)', borderTop: '1px solid var(--do-line)' }}>
                                            <button
                                                type="button"
                                                className="do-btn do-btn--ink"
                                                style={{ flex: 1, justifyContent: 'center' }}
                                                onClick={() => handleEditTemplate(tmpl)}
                                            >
                                                <Edit3 size={12} /> Edit Design
                                            </button>
                                            <button
                                                type="button"
                                                className="do-btn do-btn--crit"
                                                onClick={() => handleDeleteTemplate(tmpl.id, tmpl.title || linkedTitle)}
                                                title="Delete Template"
                                            >
                                                <Trash2 size={12} />
                                            </button>
                                        </div>
                                    </div>
                                );
                            })}
                        </div>
                    )
                )}

                {/* ── CERTIFICATES GRID (INSIDE FOLDER) ── */}
                {view === 'inside-folder' && activeFolder && (
                    getCertificatesForActiveFolder().length === 0 ? (
                        <div className="do-panel">
                            <div className="do-empty" style={{ flexDirection: 'column', gap: '0.65rem', padding: '3.5rem' }}>
                                {certSearchQuery ? <Search size={38} color="var(--do-ink)" /> : <FileText size={38} color="var(--do-ink)" />}
                                <strong style={{ fontFamily: 'var(--font-heading)', fontSize: '0.92rem', textTransform: 'uppercase', letterSpacing: '0.08em', color: 'var(--do-ink)', fontStyle: 'normal' }}>
                                    {certSearchQuery ? 'No Results Found' : 'Folder is Empty'}
                                </strong>
                                <span>{certSearchQuery ? `No certificates match "${certSearchQuery}".` : 'No certificates have been saved to this folder yet.'}</span>
                            </div>
                        </div>
                    ) : (
                        <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(340px, 1fr))', gap: '1.15rem' }}>
                            {getCertificatesForActiveFolder().map((cert: any) => {
                                const certVerifyUrl = cert.verifyUrl || `${getBaseUrl()}/verify/${cert.verificationCode}`;
                                const isAnchored = cert.blockchainStatus === 'anchored';

                                return (
                                    <div key={cert.id} className={`do-panel ${isAnchored ? 'do-t-ok' : 'do-t-info'}`} style={{ borderTop: '3px solid var(--t)', display: 'flex', flexDirection: 'column', justifyContent: 'space-between' }}>
                                        <div>
                                            <div className="do-panel__head" style={{ background: 'var(--do-ink)', borderBottom: '2px solid var(--do-accent)' }}>
                                                <div className="do-reg-learner" style={{ minWidth: 0, flex: 1 }}>
                                                    <span className="do-reg-avatar" style={{ background: 'rgba(148,199,61,0.16)', borderColor: 'rgba(148,199,61,0.5)', color: 'var(--do-accent)' }}>
                                                        {(cert.recipientName || 'C').charAt(0).toUpperCase()}
                                                    </span>
                                                    <div className="do-reg-learner__meta" style={{ minWidth: 0 }}>
                                                        <strong style={{ color: 'var(--do-surface)' }}>{cert.recipientName}</strong>
                                                        <span style={{ color: 'rgba(255,255,255,0.7)', fontFamily: 'monospace' }}>
                                                            {cert.verificationCode || 'PDF Credential'}
                                                        </span>
                                                    </div>
                                                </div>
                                                <div style={{ display: 'flex', gap: 4, flexWrap: 'wrap', justifyContent: 'flex-end' }}>
                                                    {isAnchored && (
                                                        <span className="do-status do-t-ok" title={`Tx: ${cert.blockchainTxHash || 'On-chain'}`}>
                                                            <ShieldCheck size={10} /> Anchored
                                                        </span>
                                                    )}
                                                    {cert.emailStatus === 'failed' && (
                                                        <span className="do-status do-t-crit" title={cert.emailError || "Email delivery failed"}>
                                                            <AlertCircle size={10} /> Failed
                                                        </span>
                                                    )}
                                                    {cert.isEmailed && (
                                                        <span className="do-status do-t-info" title={`Emailed to ${cert.recipientEmail}`}>
                                                            <Mail size={10} /> Sent
                                                        </span>
                                                    )}
                                                </div>
                                            </div>

                                            <div className="do-panel__body" style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
                                                <div className="do-modal__subject">
                                                    <span>Course / Qualification</span>
                                                    <strong>{cert.courseName}</strong>
                                                </div>
                                                <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: '0.76rem', color: 'var(--do-muted)' }}>
                                                    <span><strong style={{ color: 'var(--do-ink)' }}>Award:</strong> {cert.type}</span>
                                                    <span><strong style={{ color: 'var(--do-ink)' }}>Issued:</strong> {cert.createdAt ? new Date(cert.createdAt.toDate()).toLocaleDateString() : cert.issueDate}</span>
                                                </div>
                                            </div>
                                        </div>

                                        <div style={{ display: 'flex', flexDirection: 'column', gap: 6, padding: '0.75rem 1.25rem', background: 'var(--do-canvas)', borderTop: '1px solid var(--do-line)' }}>
                                            <div style={{ display: 'flex', gap: 6 }}>
                                                <button
                                                    type="button"
                                                    className="do-btn do-btn--outline"
                                                    style={{ flex: 1, justifyContent: 'center' }}
                                                    onClick={() => setShareModalConfig({
                                                        isOpen: true,
                                                        targetId: cert.id,
                                                        targetType: 'certificate',
                                                        targetName: cert.recipientName,
                                                        collaborators: cert.collaborators || [],
                                                        verifyUrl: certVerifyUrl
                                                    })}
                                                >
                                                    <UserPlus size={12} /> Share
                                                </button>
                                                <button
                                                    type="button"
                                                    className="do-btn do-btn--ink"
                                                    style={{ flex: 1, justifyContent: 'center' }}
                                                    onClick={() => window.open(cert.pdfUrl, '_blank')}
                                                >
                                                    View / Print <ArrowRight size={12} />
                                                </button>
                                            </div>

                                            {!isAnchored ? (
                                                <button
                                                    type="button"
                                                    className="do-btn do-btn--accent"
                                                    style={{ width: '100%', justifyContent: 'center' }}
                                                    disabled={mintingCertId === cert.id}
                                                    onClick={() => handleMintExistingCertificate(cert)}
                                                >
                                                    {mintingCertId === cert.id ? <Loader2 size={12} className="spin" /> : <ShieldCheck size={12} />}
                                                    {mintingCertId === cert.id ? "Anchoring to Blockchain…" : "Issue to Blockchain"}
                                                </button>
                                            ) : (
                                                <div className="do-status do-t-ok" style={{ width: '100%', justifyContent: 'center', padding: '5px 8px' }}>
                                                    <ShieldCheck size={12} /> Secured on Blockchain
                                                </div>
                                            )}
                                        </div>
                                    </div>
                                );
                            })}
                        </div>
                    )
                )}

                {/* ── STUDIO & BULK REVIEW VIEWS ── */}
                {isStudioView && (
                    <div style={{ display: 'flex', gap: '1rem', flex: 1, minHeight: 0, overflow: 'hidden', flexDirection: 'column' }}>

                        {view === 'bulk-review' && (
                            <div className="do-panel" style={{ flexShrink: 0 }}>
                                <div className="do-toolbar" style={{ borderTop: 'none' }}>
                                    <button type="button" className="do-btn do-btn--crit" onClick={() => { setBulkData([]); setView('folders'); }}>
                                        <X size={13} /> Cancel Bulk Operation
                                    </button>

                                    <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
                                        <button
                                            type="button"
                                            className="do-btn do-btn--outline do-btn--xs"
                                            disabled={bulkCurrentIndex === 0}
                                            onClick={() => setBulkCurrentIndex(p => Math.max(0, p - 1))}
                                        >
                                            <ChevronLeft size={14} /> Prev
                                        </button>
                                        <span className="do-chip">
                                            Preview {bulkCurrentIndex + 1} of {bulkData.length}
                                        </span>
                                        <button
                                            type="button"
                                            className="do-btn do-btn--outline do-btn--xs"
                                            disabled={bulkCurrentIndex === bulkData.length - 1}
                                            onClick={() => setBulkCurrentIndex(p => Math.min(bulkData.length - 1, p + 1))}
                                        >
                                            Next <ChevronRight size={14} />
                                        </button>
                                    </div>

                                    <button type="button" className="do-btn do-btn--accent" onClick={executeFinalBulkProcessing}>
                                        {bulkSettings?.mintToBlockchain ? <ShieldCheck size={13} /> : <Send size={13} />}
                                        {bulkSettings?.mintToBlockchain ? `Save & Mint All (${bulkData.length})` : `Approve & Process All (${bulkData.length})`}
                                    </button>
                                </div>
                            </div>
                        )}

                        <div style={{ display: 'flex', gap: '1rem', flex: 1, minHeight: 0, overflow: 'hidden' }}>

                            {/* LEFT PANEL: SCROLLING CONTROLS */}
                            <aside className="do-panel" style={{ width: 360, flexShrink: 0, minHeight: 0, display: 'flex', flexDirection: 'column', overflow: 'hidden' }}>
                                <div className="do-panel__head" style={{ flexShrink: 0 }}>
                                    <h3>
                                        {view === 'bulk-review' ? `Editing ${bulkCurrentIndex + 1} of ${bulkData.length}` : editingTemplateId ? 'Edit Template' : 'Design Settings'}
                                    </h3>
                                    <span className="do-chip">Live preview</span>
                                </div>

                                <div style={{ flex: 1, minHeight: 0, overflowY: 'auto', overscrollBehavior: 'contain', padding: '1.15rem', display: 'flex', flexDirection: 'column', gap: '1.15rem' }}>
                                    {view === 'bulk-review' && (
                                        <div className="do-modal__subject" style={{ borderLeftColor: 'var(--do-ink)' }}>
                                            <label style={{ display: 'flex', alignItems: 'center', gap: 8, cursor: 'pointer', fontWeight: 700, color: 'var(--do-ink)', fontSize: '0.82rem', margin: 0 }}>
                                                <input
                                                    type="checkbox"
                                                    checked={applyBulkEditsToAll}
                                                    onChange={e => setApplyBulkEditsToAll(e.target.checked)}
                                                    style={{ width: 15, height: 15, accentColor: 'var(--do-ink)', cursor: 'pointer' }}
                                                />
                                                Apply edits to ALL certificates
                                            </label>
                                            <span style={{ fontSize: '0.73rem', marginTop: 4 }}>
                                                Updates template, course, or signature across all <strong>{bulkData.length}</strong> certificates.
                                            </span>
                                        </div>
                                    )}

                                    <FormSection title="Design Template" icon={Layers}>
                                        <select className="do-field" style={{ width: '100%' }} value={certData.template} onChange={e => handleChange('template', e.target.value)}>
                                            <option value="luxury">Luxury (Default)</option>
                                            <option value="official">Official Statement (SoR)</option>
                                            <option value="modern">Modern Minimalist</option>
                                        </select>
                                    </FormSection>

                                    <FormSection title="Course & Content Linkage" icon={BookOpen}>
                                        <select
                                            className="do-field"
                                            style={{ width: '100%' }}
                                            value={certData.courseId}
                                            onChange={e => {
                                                const selectedId = e.target.value;
                                                const matchedCourse = systemCourses.find((c: any) => c.id === selectedId);
                                                const nextProgramme = matchedCourse?.title || matchedCourse?.name || certData.programme;
                                                handleChange('courseId', selectedId);
                                                handleChange('programme', nextProgramme);
                                            }}
                                        >
                                            <option value="">-- Custom / Ad-Hoc (No Course Link) --</option>
                                            {(systemCourses || []).map((course: any) => (
                                                <option key={course.id} value={course.id}>{course.title || course.name}</option>
                                            ))}
                                        </select>
                                    </FormSection>

                                    <FormSection title="Folder Assignment" icon={Folder}>
                                        <select className="do-field" style={{ width: '100%' }} value={certData.groupId} onChange={e => handleChange('groupId', e.target.value)}>
                                            <option value="general">General (No Folder)</option>
                                            {(myCertificateGroups || []).map((g: any) => (<option key={g.id} value={g.id}>{g.name}</option>))}
                                        </select>
                                    </FormSection>

                                    <FormSection title="Recipient Details" icon={UserCircle}>
                                        <input className="do-field" style={{ width: '100%' }} placeholder="Full Name *" value={certData.recipientName} onChange={e => handleChange('recipientName', e.target.value)} />
                                        <input className="do-field" style={{ width: '100%' }} type="email" placeholder="Email Address (Optional)" value={certData.recipientEmail} onChange={e => handleChange('recipientEmail', e.target.value)} />
                                    </FormSection>

                                    <FormSection title="Award Details" icon={FileCheck}>
                                        <select className="do-field" style={{ width: '100%' }} value={certData.certType} onChange={e => handleChange('certType', e.target.value)}>
                                            <option value="Achievement">Certificate of Achievement</option>
                                            <option value="Attendance">Certificate of Attendance</option>
                                            <option value="Appreciation">Certificate of Appreciation</option>
                                            <option value="Excellence">Award of Excellence</option>
                                            <option value="Other">Custom Title...</option>
                                        </select>
                                        {certData.certType === 'Other' && <input className="do-field" style={{ width: '100%' }} placeholder="Custom Title" value={certData.customType} onChange={e => handleChange('customType', e.target.value)} />}
                                        <input className="do-field" style={{ width: '100%' }} placeholder="Course / Event Name" value={certData.programme} onChange={e => handleChange('programme', e.target.value)} />
                                        <textarea
                                            style={{ width: '100%', minHeight: 60, padding: '8px 10px', border: '1px solid var(--do-line)', background: 'var(--do-canvas)', color: 'var(--do-ink)', fontSize: '0.82rem', fontFamily: 'var(--font-body)' }}
                                            placeholder="Description..."
                                            value={certData.description}
                                            onChange={e => handleChange('description', e.target.value)}
                                            rows={2}
                                        />
                                    </FormSection>

                                    <FormSection title="Branding & Verification" icon={Building2}>
                                        <input className="do-field" style={{ width: '100%' }} placeholder="Institution Name" value={certData.institutionName} onChange={e => handleChange('institutionName', e.target.value)} />
                                        <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 8 }}>
                                            <input className="do-field" style={{ width: '100%' }} placeholder="Signatory Name" value={certData.signatoryName} onChange={e => handleChange('signatoryName', e.target.value)} />
                                            <input className="do-field" style={{ width: '100%' }} type="date" value={certData.issueDate} onChange={e => handleChange('issueDate', e.target.value)} />
                                        </div>
                                        <input className="do-field" style={{ width: '100%' }} placeholder="Signatory Title" value={certData.signatoryTitle} onChange={e => handleChange('signatoryTitle', e.target.value)} />

                                        <label style={{ display: 'flex', alignItems: 'center', gap: 8, cursor: 'pointer', fontWeight: 700, color: 'var(--do-ink)', fontSize: '0.78rem', background: 'var(--do-canvas)', padding: '8px 10px', border: '1px solid var(--do-line)' }}>
                                            <input
                                                type="checkbox"
                                                checked={certData.showQrCode !== false}
                                                onChange={e => handleChange('showQrCode', e.target.checked)}
                                                style={{ width: 15, height: 15, accentColor: 'var(--do-ink)', cursor: 'pointer' }}
                                            />
                                            <QrCode size={14} color="var(--do-accent-deep)" /> Include Verification QR Code
                                        </label>

                                        <div style={{ display: 'flex', gap: 8, marginTop: 4 }}>
                                            <label className="do-btn do-btn--outline do-btn--xs" style={{ flex: 1, justifyContent: 'center', cursor: 'pointer' }}>
                                                <ImageIcon size={12} /> Change Logo
                                                <input type="file" accept="image/*" style={{ display: 'none' }} onChange={e => handleImageUpload(e, 'logoUrl')} />
                                            </label>
                                            <label className="do-btn do-btn--outline do-btn--xs" style={{ flex: 1, justifyContent: 'center', cursor: 'pointer' }}>
                                                <ImageIcon size={12} /> Change Sig
                                                <input type="file" accept="image/*" style={{ display: 'none' }} onChange={e => handleImageUpload(e, 'sigUrl')} />
                                            </label>
                                        </div>
                                    </FormSection>
                                </div>
                            </aside>

                            {/* RIGHT: INTERACTIVE CANVAS PLAYGROUND */}
                            <div
                                ref={previewContainerRef}
                                onMouseDown={handleCanvasMouseDown}
                                onMouseMove={handleCanvasMouseMove}
                                onMouseUp={handleCanvasMouseUp}
                                onMouseLeave={handleCanvasMouseUp}
                                style={{
                                    flex: 1,
                                    minHeight: 0,
                                    minWidth: 0,
                                    position: 'relative',
                                    border: '1px solid var(--do-line)',
                                    borderTop: '3px solid var(--do-ink)',
                                    overflow: 'hidden',
                                    cursor: isPanning ? 'grabbing' : 'grab',
                                    userSelect: 'none',
                                    overscrollBehavior: 'contain',
                                    touchAction: 'none',
                                    ...canvasBackdrop
                                }}
                            >
                                {/* Floating zoom bar */}
                                <div
                                    onMouseDown={stopCanvasEvent}
                                    onMouseMove={stopCanvasEvent}
                                    style={{ position: 'absolute', bottom: '1rem', left: '50%', transform: 'translateX(-50%)', display: 'flex', alignItems: 'center', gap: 6, background: 'var(--do-surface)', border: '1px solid var(--do-line)', borderTop: '2px solid var(--do-ink)', padding: '5px 10px', boxShadow: 'var(--do-sh-2)', zIndex: 100, cursor: 'default' }}
                                >
                                    <button type="button" className="do-btn do-btn--outline do-btn--xs" onClick={handleZoomOut} disabled={isBulkGenerating} title="Zoom out (Ctrl + scroll down)">
                                        <ZoomOut size={13} />
                                    </button>
                                    <span style={{ minWidth: 46, textAlign: 'center', fontFamily: 'monospace', fontWeight: 800, fontSize: '0.78rem', color: 'var(--do-ink)' }}>
                                        {Math.round(zoom * 100)}%
                                    </span>
                                    <button type="button" className="do-btn do-btn--outline do-btn--xs" onClick={handleZoomIn} disabled={isBulkGenerating} title="Zoom in (Ctrl + scroll up)">
                                        <ZoomIn size={13} />
                                    </button>
                                    <button type="button" className="do-btn do-btn--outline do-btn--xs" onClick={handleFitToScreen} disabled={isBulkGenerating} title="Fit to screen">
                                        <Maximize2 size={13} />
                                    </button>
                                    <button type="button" className="do-btn do-btn--outline do-btn--xs" onClick={handleResetViewport} disabled={isBulkGenerating} title="Actual size (100%)">
                                        <RotateCcw size={13} />
                                    </button>
                                </div>

                                {/* Gesture hint */}
                                <div style={{ position: 'absolute', top: '0.85rem', right: '0.85rem', display: 'flex', alignItems: 'center', gap: 6, background: 'rgba(15, 23, 42, 0.82)', color: '#cbd5e1', border: '1px solid rgba(255,255,255,0.16)', padding: '5px 10px', fontSize: '0.7rem', fontWeight: 600, zIndex: 100, pointerEvents: 'none' }}>
                                    <Move size={11} color="var(--do-accent)" /> Drag or scroll to pan · Ctrl + scroll to zoom
                                </div>

                                {view === 'bulk-review' && certData.recipientEmail && bulkSendEmails && (
                                    <div style={{ position: 'absolute', top: '0.85rem', left: '0.85rem', zIndex: 100, pointerEvents: 'none' }}>
                                        <span className="do-status do-t-ok">
                                            <Mail size={12} /> Will be emailed to: {certData.recipientEmail}
                                        </span>
                                    </div>
                                )}

                                <div
                                    data-cert-canvas="true"
                                    className="cert-canvas"
                                    ref={certRef}
                                    style={{
                                        position: 'absolute',
                                        left: '50%',
                                        top: '50%',
                                        width: `${CERT_WIDTH}px`,
                                        height: `${CERT_HEIGHT}px`,
                                        marginLeft: `${-CERT_WIDTH / 2}px`,
                                        marginTop: `${-CERT_HEIGHT / 2}px`,
                                        flex: 'none',
                                        transform: `translate(${pan.x}px, ${pan.y}px) scale(${zoom})`,
                                        transformOrigin: 'center center',
                                        transition: isPanning ? 'none' : 'transform 0.12s ease-out',
                                        boxShadow: '0 25px 50px -12px rgba(0,0,0,0.55)',
                                        backgroundColor: '#fff',
                                        overflow: 'hidden',
                                        willChange: 'transform'
                                    }}
                                >
                                    {certData.template === 'luxury' && <LuxuryTemplate data={certData} finalType={finalCertType} />}
                                    {certData.template === 'official' && <OfficialTemplate data={certData} finalType={finalCertType} />}
                                    {certData.template === 'modern' && <ModernTemplate data={certData} finalType={finalCertType} />}
                                </div>
                            </div>
                        </div>
                    </div>
                )}
            </div>
        </div>
    );
};
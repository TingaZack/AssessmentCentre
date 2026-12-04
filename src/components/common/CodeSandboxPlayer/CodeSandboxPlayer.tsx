// src/components/common/CodeSandboxPlayer/CodeSandboxPlayer.tsx

import React, { useState, useEffect, useLayoutEffect, useRef, useMemo, useCallback } from 'react';
import {
    Play, Loader2, Trash2, Pencil, FilePlus, Download, Github,
    RefreshCw, AlertTriangle, ScrollText, SquareTerminal,
    ShieldAlert, CloudUpload, WifiOff, Cpu, Cloud, Files, Search, GitBranch,
    ChevronRight, ChevronDown, ChevronUp, FolderPlus, FileJson, FileImage,
    FileText, FileType2, FileLock, FileCog, Folder, FolderOpen, X, Wifi,
    CheckCircle2, Smartphone, Tablet, Monitor, RotateCw,
    Copy, Maximize2, Minimize2, Maximize, Minimize, PackagePlus, HelpCircle,
    QrCode, ExternalLink, Terminal as TerminalIcon,
} from 'lucide-react';
import {
    SandpackProvider, SandpackCodeEditor, useSandpack,
} from "@codesandbox/sandpack-react";
import { useToast } from '../Toast/Toast';
import JSZip from 'jszip';
import { Terminal } from 'xterm';
import { FitAddon } from 'xterm-addon-fit';
import 'xterm/css/xterm.css';
import { getWebContainer } from './webcontainerManager';
import type { FileSystemTree, WebContainer, WebContainerProcess } from '@webcontainer/api';
import { createPortal } from 'react-dom';
import { collection, addDoc, serverTimestamp } from 'firebase/firestore';
import { getAnalytics, logEvent } from 'firebase/analytics';
import { trace } from 'firebase/performance';
import { getStorage, ref as fbStorageRef, getBytes, uploadBytes } from 'firebase/storage';
import { getFunctions, httpsCallable } from 'firebase/functions';
import { db, perf } from '../../../lib/firebase';

// ════════════════════════════════════════════════════════════════════════════
// TYPES
// ════════════════════════════════════════════════════════════════════════════
export interface SandboxFileMap { [path: string]: string; }
export interface SandboxBlock {
    id: string; title?: string; template?: string; question?: string;
    initialFiles?: SandboxFileMap; initialFilesStoragePath?: string;
}
export interface SandboxAnswerPayload {
    snapshot?: string | SandboxFileMap;
    dependencies?: Record<string, string>;
    immediate?: boolean; lastSavedAt?: string; storagePath?: string;
}
export interface CodeSandboxPlayerProps {
    block: SandboxBlock;
    learnerAns: SandboxAnswerPayload | null | undefined;
    onChange?: (answer: SandboxAnswerPayload) => void | Promise<void>;
    readOnly?: boolean;
    portalTarget?: HTMLElement;
    submissionId?: string;
    /** Height of the inline (non-maximized) IDE. Default 750px. */
    height?: number | string;
}
type ExecutionEngine = 'local-browser' | 'webcontainer' | 'daytona';
type MobileFramework = 'expo' | 'bare-rn' | null;

const MAX_LAYER = 2147483647;

// ════════════════════════════════════════════════════════════════════════════
// INDEXEDDB OFFLINE DRAFT STORE
// ════════════════════════════════════════════════════════════════════════════
const IDB_NAME = 'mlab_offline_sandboxes';
const IDB_STORE = 'drafts';
const openDraftDb = (): Promise<IDBDatabase | null> =>
    new Promise((resolve) => {
        if (typeof indexedDB === 'undefined') return resolve(null);
        try {
            const req = indexedDB.open(IDB_NAME, 1);
            req.onupgradeneeded = () => {
                if (!req.result.objectStoreNames.contains(IDB_STORE)) req.result.createObjectStore(IDB_STORE);
            };
            req.onsuccess = () => resolve(req.result);
            req.onerror = () => resolve(null);
        } catch { resolve(null); }
    });
const saveOfflineDraft = async (key: string, payload: { files: Record<string, string>; dirty: boolean; updatedAt: string }): Promise<void> => {
    const idb = await openDraftDb(); if (!idb) return;
    return new Promise((resolve) => {
        try {
            const tx = idb.transaction(IDB_STORE, 'readwrite');
            tx.objectStore(IDB_STORE).put(payload, key);
            tx.oncomplete = () => { idb.close(); resolve(); };
            tx.onerror = () => { idb.close(); resolve(); };
            tx.onabort = () => { idb.close(); resolve(); };
        } catch { resolve(); }
    });
};
const loadOfflineDraft = async (key: string): Promise<{ files: Record<string, string>; dirty: boolean; updatedAt: string } | null> => {
    const idb = await openDraftDb(); if (!idb) return null;
    return new Promise((resolve) => {
        try {
            const tx = idb.transaction(IDB_STORE, 'readonly');
            const req = tx.objectStore(IDB_STORE).get(key);
            req.onsuccess = () => { idb.close(); resolve(req.result || null); };
            req.onerror = () => { idb.close(); resolve(null); };
        } catch { resolve(null); }
    });
};

// ════════════════════════════════════════════════════════════════════════════
// TELEMETRY (best-effort, rate-limited so a crash loop can't flood Firestore)
// ════════════════════════════════════════════════════════════════════════════
let crashReportsThisSession = 0;
const MAX_CRASH_REPORTS = 25;
const reportSandboxCrash = async (errorName: string, errorMessage: string, errorStack?: string, extraCtx?: Record<string, any>) => {
    if (crashReportsThisSession++ >= MAX_CRASH_REPORTS) return;
    try { const analytics = getAnalytics(); logEvent(analytics, 'exception', { description: `[CodeSandbox:${errorName}] ${errorMessage}`.substring(0, 100), fatal: false }); } catch { }
    try {
        await addDoc(collection(db, 'system_crashes'), {
            errorName: `CodeSandboxPlayer: ${errorName}`, errorMessage: errorMessage || 'Unknown IDE Exception',
            errorStack: errorStack || '', componentStack: 'CodeSandboxPlayer Component', url: window.location.href,
            userAgent: navigator.userAgent, extraContext: extraCtx || {}, timestamp: serverTimestamp(),
            createdAt: new Date().toISOString(),
        });
    } catch { /* telemetry is best-effort */ }
};
const measurePerformance = async <T,>(traceName: string, asyncFn: () => Promise<T>, attributes?: Record<string, string>): Promise<T> => {
    if (!perf) return await asyncFn();
    let customTrace: ReturnType<typeof trace> | null = null;
    try {
        customTrace = trace(perf, traceName);
        if (attributes) Object.entries(attributes).forEach(([k, v]) => { if (v !== undefined && v !== null) customTrace!.putAttribute(k, String(v).slice(0, 100)); });
        customTrace.start();
    } catch { customTrace = null; }
    try { const r = await asyncFn(); try { customTrace?.stop(); } catch { } return r; }
    catch (e: any) { try { customTrace?.putAttribute('has_error', 'true'); customTrace?.stop(); } catch { } throw e; }
};

// ════════════════════════════════════════════════════════════════════════════
// UTILITIES, MOBILE DETECTION, ASSET OPTIMIZERS & IN-MEMORY PLACEHOLDERS
// ════════════════════════════════════════════════════════════════════════════
const sanitizeBlockId = (id: string | undefined): string => {
    const clean = String(id || '').replace(/[^a-zA-Z0-9_-]/g, '');
    return clean || 'mlab-default';
};
const isSensitivePath = (relPath: string) => {
    const fn = relPath.split('/').filter(Boolean).pop() || '';
    return fn === '.env' || fn.startsWith('.env.');
};
const envConsentKey = (blockId: string, path: string) => `mlab_env_consent_${blockId}_${path}`;
const envContentKey = (blockId: string, path: string) => `mlab_env_local_${blockId}_${path}`;
const loadLocalOnlyEnvFiles = (blockId: string): Record<string, string> => {
    const out: Record<string, string> = {};
    try {
        const prefix = `mlab_env_local_${blockId}_`;
        for (let i = 0; i < localStorage.length; i++) {
            const key = localStorage.key(i)!;
            if (key.startsWith(prefix)) { const p = key.slice(prefix.length); const v = localStorage.getItem(key); if (v !== null) out[p] = v; }
        }
    } catch { }
    return out;
};

const SYNC_IGNORE_SEGMENTS = ['node_modules', '.git', 'dist', '.next', '.bin', '.vite', '.cache', '.npm-cache', '__MACOSX'];
const SYNC_IGNORE_FILES = ['package-lock.json', 'yarn.lock', 'pnpm-lock.yaml', '.DS_Store', 'Thumbs.db'];
const SYNC_IGNORE_EXTS = ['.psd', '.ai', '.xd', '.sketch', '.fig', '.zip', '.rar', '.tar', '.gz', '.7z'];
const ZIP_BAD_SEGMENTS = new Set(['__MACOSX', 'node_modules', '.git', 'dist', '.next', '.vite', '.cache']);

const shouldIgnorePath = (relPath: string) => {
    const parts = relPath.split('/').filter(Boolean);
    if (parts.some(p => SYNC_IGNORE_SEGMENTS.includes(p))) return true;
    const fn = parts[parts.length - 1] || '';
    if (fn.startsWith('._')) return true;
    if (SYNC_IGNORE_FILES.includes(fn)) return true;
    if (SYNC_IGNORE_EXTS.some(ext => fn.toLowerCase().endsWith(ext))) return true;
    return false;
};

const makeWellFormed = (str: string): string => {
    if (typeof (str as any).toWellFormed === 'function') return (str as any).toWellFormed();
    return str.replace(/[\uD800-\uDBFF](?![\uDC00-\uDFFF])|([^\uD800-\uDBFF]|^)[\uDC00-\uDFFF]/g, '$1\uFFFD');
};

const BINARY_EXTS = [
    '.png', '.jpg', '.jpeg', '.gif', '.ico', '.webp', '.bmp', '.avif', '.tiff',
    '.woff', '.woff2', '.ttf', '.otf', '.eot',
    '.mp3', '.wav', '.ogg', '.oga', '.opus', '.m4a', '.aac', '.flac', '.weba',
    '.mp4', '.mov', '.webm', '.pdf', '.wasm',
    '.docx', '.xlsx', '.pptx', '.docm', '.xlsm', '.pptm', '.doc', '.xls', '.ppt', '.odt', '.ods', '.odp',
];
const BASE64_PREFIX = '__mlab_base64__';

// ── Mobile Framework Detection (Expo vs. Bare React Native) ──
const detectMobileFramework = (files: Record<string, string>, templateHint?: string): MobileFramework => {
    const hint = String(templateHint || '').toLowerCase();
    if (hint === 'expo') return 'expo';
    if (hint === 'react-native' || hint === 'bare-rn') return 'bare-rn';

    const keys = Object.keys(files);
    const hasNativeDirs = keys.some(k => k.startsWith('/android/') || k.startsWith('/ios/'));
    const hasAppConfig = keys.some(k => /^\/app\.(json|config\.js|config\.ts)$/i.test(k));

    let hasExpoDep = false;
    let hasRnDep = false;
    const pkgRaw = files['/package.json'];
    if (pkgRaw) {
        try {
            const pkg = JSON.parse(pkgRaw);
            const allDeps = { ...(pkg.dependencies || {}), ...(pkg.devDependencies || {}) };
            hasExpoDep = Boolean(allDeps.expo || allDeps['expo-router'] || allDeps['expo-status-bar']);
            hasRnDep = Boolean(allDeps['react-native']);
        } catch { /* ignore */ }
    }

    if (hasExpoDep || (hasAppConfig && hasRnDep && !hasNativeDirs)) return 'expo';
    if (hasRnDep || hasNativeDirs) return 'bare-rn';
    return null;
};

const extractExpoTunnelUrl = (text: string): string | null => {
    if (!text) return null;
    // Strip ANSI escape codes first
    const clean = text.replace(/\x1b\[[0-9;]*m/g, '');
    const match = clean.match(/(exp:\/\/[^\s"'<>]+|https?:\/\/[a-zA-Z0-9.-]+\.exp\.direct[^\s"'<>]*)/i);
    return match ? match[1] : null;
};

// ── Import & Snapshot Budgets ──
const MAX_TEXT_BYTES = 1 * 1024 * 1024;       // 1 MB per text file
const MAX_BINARY_BYTES = 8 * 1024 * 1024;     // 8 MB raw per binary after optimization
const MAX_TOTAL_BYTES = 20 * 1024 * 1024;     // 20 MB raw total workspace
const MAX_TEXT_CHARS = 500_000;
const MAX_BINARY_CHARS = 11_000_000;          // ~8 MB raw encoded as base64

const decodeBase64ToBytes = (b64: string): Uint8Array => {
    const s = atob(b64);
    const arr = new Uint8Array(s.length);
    for (let j = 0; j < s.length; j++) arr[j] = s.charCodeAt(j);
    return arr;
};

const bytesToBase64 = (bytes: Uint8Array): string => {
    const chunk = 0x8000;
    const parts: string[] = [];
    for (let i = 0; i < bytes.length; i += chunk) {
        parts.push(String.fromCharCode.apply(null, Array.from(bytes.subarray(i, i + chunk))));
    }
    return btoa(parts.join(''));
};

// ── Image Compression (~500 KB target, preserves MIME & PNG alpha) ──
const COMPRESSIBLE_MIME: Record<string, string> = {
    '.png': 'image/png',
    '.jpg': 'image/jpeg',
    '.jpeg': 'image/jpeg',
    '.webp': 'image/webp',
};
const IMAGE_TARGET_BYTES = 500 * 1024;
const IMAGE_MAX_DIMENSION = 2000;
const IMAGE_MIN_DIMENSION = 600;

const getCompressMime = (path: string): string | null => {
    const lower = path.toLowerCase();
    const ext = Object.keys(COMPRESSIBLE_MIME).find(e => lower.endsWith(e));
    return ext ? COMPRESSIBLE_MIME[ext] : null;
};

const compressImage = async (
    bytes: Uint8Array,
    mime: string,
    targetBytes = IMAGE_TARGET_BYTES,
    maxDim = IMAGE_MAX_DIMENSION
): Promise<Uint8Array | null> => {
    if (typeof createImageBitmap === 'undefined') return null;
    let bitmap: ImageBitmap;
    try {
        bitmap = await createImageBitmap(new Blob([bytes as unknown as BlobPart], { type: mime }));
    } catch {
        return null;
    }
    try {
        let scale = Math.min(1, maxDim / Math.max(bitmap.width, bitmap.height));
        let quality = 0.85;
        let best: Blob | null = null;

        for (let attempt = 0; attempt < 10; attempt++) {
            const w = Math.max(1, Math.round(bitmap.width * scale));
            const h = Math.max(1, Math.round(bitmap.height * scale));
            const canvas = document.createElement('canvas');
            canvas.width = w;
            canvas.height = h;
            const ctx = canvas.getContext('2d');
            if (!ctx) return null;

            if (mime === 'image/jpeg') {
                ctx.fillStyle = '#ffffff';
                ctx.fillRect(0, 0, w, h);
            }
            ctx.drawImage(bitmap, 0, 0, w, h);

            const blob = await new Promise<Blob | null>(res => canvas.toBlob(res, mime, quality));
            if (!blob) return null;
            best = blob;
            if (blob.size <= targetBytes) break;

            if (mime !== 'image/png' && quality > 0.6) {
                quality = Math.max(0.6, quality - 0.1);
            } else if (Math.max(w, h) * 0.8 >= IMAGE_MIN_DIMENSION) {
                scale *= 0.8;
            } else {
                break;
            }
        }
        if (!best || best.size >= bytes.length) return null;
        return new Uint8Array(await best.arrayBuffer());
    } finally {
        bitmap.close();
    }
};

// ── Audio Shortening (~500 KB target, header-safe WAV + frame-safe MP3/OGG) ──
const AUDIO_TARGET_BYTES = 500 * 1024;
const isAudioPath = (p: string) => /\.(mp3|wav|ogg|oga|opus|m4a|aac|flac|weba)$/i.test(p);
const isVideoPath = (p: string) => /\.(mp4|mov|webm)$/i.test(p);

const truncateWav = (b: Uint8Array, max: number): Uint8Array | null => {
    const tag = (o: number) => String.fromCharCode(b[o], b[o + 1], b[o + 2], b[o + 3]);
    if (b.length < 44 || tag(0) !== 'RIFF' || tag(8) !== 'WAVE') return null;
    const dv = new DataView(b.buffer, b.byteOffset, b.byteLength);
    let o = 12, blockAlign = 4, dataStart = -1;
    while (o + 8 <= b.length) {
        const id = tag(o), size = dv.getUint32(o + 4, true);
        if (id === 'fmt ') blockAlign = dv.getUint16(o + 20, true) || 4;
        if (id === 'data') { dataStart = o + 8; break; }
        o += 8 + size + (size & 1);
    }
    if (dataStart < 0) return null;
    const dataLen = Math.floor((max - dataStart) / blockAlign) * blockAlign;
    if (dataLen <= 0) return null;
    const out = b.slice(0, dataStart + dataLen);
    const odv = new DataView(out.buffer);
    odv.setUint32(4, out.length - 8, true);
    odv.setUint32(dataStart - 4, dataLen, true);
    return out;
};

const shrinkAudio = (bytes: Uint8Array, path: string): Uint8Array | null => {
    if (bytes.length <= AUDIO_TARGET_BYTES) return bytes;
    const p = path.toLowerCase();
    if (p.endsWith('.mp3') || p.endsWith('.ogg') || p.endsWith('.oga') || p.endsWith('.opus')) {
        return bytes.slice(0, AUDIO_TARGET_BYTES);
    }
    if (p.endsWith('.wav')) return truncateWav(bytes, AUDIO_TARGET_BYTES);
    return null;
};

// ── Document & CSV Optimization + Safe In-Memory / Static Placeholders ──
const DOC_TRIGGER_BYTES = 500 * 1024;
const DOC_MAX_BYTES = 2 * 1024 * 1024;
const DOC_IMAGE_TARGET = 150 * 1024;
const DOC_IMAGE_MAX_DIM = 1600;
const VIDEO_KEEP_BYTES = 3 * 1024 * 1024;

const isPdfPath = (p: string) => /\.pdf$/i.test(p);
const isOoxmlPath = (p: string) => /\.(docx|xlsx|pptx|docm|xlsm|pptm)$/i.test(p);
const isDocPath = (p: string) => isPdfPath(p) || /\.(docx?|xlsx?|pptx?|docm|xlsm|pptm|odt|ods|odp)$/i.test(p);
const isCsvPath = (p: string) => /\.(csv|tsv)$/i.test(p);

const compressOoxml = async (bytes: Uint8Array, yieldFn: () => Promise<void>): Promise<Uint8Array | null> => {
    let zip: JSZip;
    try { zip = await JSZip.loadAsync(bytes); } catch { return null; }
    for (const name of Object.keys(zip.files)) {
        const entry = zip.files[name];
        if (entry.dir || !/(^|\/)media\/[^/]+\.(png|jpe?g|webp)$/i.test(name)) continue;
        const img = await entry.async('uint8array');
        if (img.length < 100 * 1024) continue;
        const mime = /\.png$/i.test(name) ? 'image/png' : /\.webp$/i.test(name) ? 'image/webp' : 'image/jpeg';
        const smaller = await compressImage(img, mime, DOC_IMAGE_TARGET, DOC_IMAGE_MAX_DIM);
        if (smaller) zip.file(name, smaller);
        await yieldFn();
    }
    const out = await zip.generateAsync({
        type: 'uint8array',
        compression: 'DEFLATE',
        compressionOptions: { level: 9 },
    });
    return out.length < bytes.length ? out : null;
};

/** Optional PDF rasterizer — uses @vite-ignore so missing optional packages never break Vite builds. */
const rasterizePdf = async (bytes: Uint8Array, yieldFn: () => Promise<void>, maxPages = 15): Promise<Uint8Array | null> => {
    try {
        const pdfjsPkg = 'pdfjs-dist';
        const pdfWorkerPkg = 'pdfjs-dist/build/pdf.worker.min.mjs?url';
        const pdfLibPkg = 'pdf-lib';
        const pdfjs: any = await import(/* @vite-ignore */ pdfjsPkg);
        const workerUrl = (await import(/* @vite-ignore */ pdfWorkerPkg)).default;
        pdfjs.GlobalWorkerOptions.workerSrc = workerUrl;
        const { PDFDocument }: any = await import(/* @vite-ignore */ pdfLibPkg);

        const src = await pdfjs.getDocument({ data: bytes.slice() }).promise;
        const passes = [{ scale: 1.2, q: 0.55 }, { scale: 0.8, q: 0.45 }];
        for (const { scale, q } of passes) {
            const out = await PDFDocument.create();
            const n = Math.min(src.numPages, maxPages);
            for (let i = 1; i <= n; i++) {
                const page = await src.getPage(i);
                const base = page.getViewport({ scale: 1 });
                const vp = page.getViewport({ scale });
                const canvas = document.createElement('canvas');
                canvas.width = Math.round(vp.width);
                canvas.height = Math.round(vp.height);
                const ctx = canvas.getContext('2d')!;
                ctx.fillStyle = '#ffffff';
                ctx.fillRect(0, 0, canvas.width, canvas.height);
                await page.render({ canvasContext: ctx, viewport: vp }).promise;
                const blob = await new Promise<Blob | null>(r => canvas.toBlob(r, 'image/jpeg', q));
                if (!blob) return null;
                const jpg = await out.embedJpg(new Uint8Array(await blob.arrayBuffer()));
                out.addPage([base.width, base.height]).drawImage(jpg, { x: 0, y: 0, width: base.width, height: base.height });
                await yieldFn();
            }
            const result: Uint8Array = await out.save({ useObjectStreams: true });
            if (result.length <= DOC_MAX_BYTES && result.length < bytes.length) return result;
        }
        return null;
    } catch {
        return null;
    }
};

const makePlaceholderPdf = (name: string, originalKb: number): Uint8Array => {
    const msg = `Assessment placeholder: ${name} (${originalKb} KB). See repository for original.`;
    const esc = msg.replace(/[^\x20-\x7e]/g, '?').replace(/([\\()])/g, '\\$1');
    const stream = `BT /F1 12 Tf 40 750 Td (${esc}) Tj ET`;
    const objs = [
        '<< /Type /Catalog /Pages 2 0 R >>',
        '<< /Type /Pages /Kids [3 0 R] /Count 1 >>',
        '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Contents 4 0 R /Resources << /Font << /F1 5 0 R >> >> >>',
        `<< /Length ${stream.length} >>\nstream\n${stream}\nendstream`,
        '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>',
    ];
    let pdf = '%PDF-1.4\n';
    const offs: number[] = [];
    objs.forEach((o, i) => { offs.push(pdf.length); pdf += `${i + 1} 0 obj\n${o}\nendobj\n`; });
    const xref = pdf.length;
    pdf += `xref\n0 ${objs.length + 1}\n0000000000 65535 f \n` + offs.map(o => `${String(o).padStart(10, '0')} 00000 n \n`).join('');
    pdf += `trailer\n<< /Size ${objs.length + 1} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF`;
    return new TextEncoder().encode(pdf);
};

/** Generates valid minimal OOXML (.docx / .xlsx) in-memory via JSZip so placeholders work without static files. */
const makePlaceholderOoxml = async (path: string, name: string, originalKb: number): Promise<Uint8Array | null> => {
    const lower = path.toLowerCase();
    const note = `Assessment placeholder for ${name} (${originalKb} KB). See original repository.`;
    const zip = new JSZip();

    if (lower.endsWith('.docx') || lower.endsWith('.docm')) {
        zip.file('[Content_Types].xml', `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/></Types>`);
        zip.file('_rels/.rels', `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/></Relationships>`);
        zip.file('word/document.xml', `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body><w:p><w:r><w:t>${note.replace(/[<>&]/g, '')}</w:t></w:r></w:p></w:body></w:document>`);
        return zip.generateAsync({ type: 'uint8array', compression: 'DEFLATE' });
    }

    if (lower.endsWith('.xlsx') || lower.endsWith('.xlsm')) {
        zip.file('[Content_Types].xml', `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/><Override PartName="/xl/worksheets/sheet1.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/></Types>`);
        zip.file('_rels/.rels', `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/></Relationships>`);
        zip.file('xl/workbook.xml', `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><sheets><sheet name="Placeholder" sheetId="1" r:id="rId1"/></sheets></workbook>`);
        zip.file('xl/_rels/workbook.xml.rels', `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/package/2006/relationships/worksheet" Target="worksheets/sheet1.xml"/></Relationships>`);
        zip.file('xl/worksheets/sheet1.xml', `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><sheetData><row r="1"><c r="A1" t="inlineStr"><is><t>${note.replace(/[<>&]/g, '')}</t></is></c></row></sheetData></worksheet>`);
        return zip.generateAsync({ type: 'uint8array', compression: 'DEFLATE' });
    }

    return null;
};

const makeSilentWav = (): Uint8Array => {
    const sampleRate = 8000, numSamples = 800;
    const buf = new ArrayBuffer(44 + numSamples * 2);
    const dv = new DataView(buf);
    const w = (off: number, s: string) => { for (let i = 0; i < s.length; i++) dv.setUint8(off + i, s.charCodeAt(i)); };
    w(0, 'RIFF'); dv.setUint32(4, 36 + numSamples * 2, true); w(8, 'WAVE');
    w(12, 'fmt '); dv.setUint32(16, 16, true); dv.setUint16(20, 1, true); dv.setUint16(22, 1, true);
    dv.setUint32(24, sampleRate, true); dv.setUint32(28, sampleRate * 2, true); dv.setUint16(32, 2, true); dv.setUint16(34, 16, true);
    w(36, 'data'); dv.setUint32(40, numSamples * 2, true);
    return new Uint8Array(buf);
};

const PLACEHOLDER_URLS: Record<string, string> = {
    '.mp4': '/placeholders/placeholder.mp4',
    '.mov': '/placeholders/placeholder.mp4',
    '.webm': '/placeholders/placeholder.webm',
    '.m4a': '/placeholders/placeholder.m4a',
    '.aac': '/placeholders/placeholder.m4a',
    '.docx': '/placeholders/placeholder.docx',
    '.docm': '/placeholders/placeholder.docx',
    '.doc': '/placeholders/placeholder.doc',
    '.xlsx': '/placeholders/placeholder.xlsx',
    '.xlsm': '/placeholders/placeholder.xlsx',
    '.xls': '/placeholders/placeholder.xls',
    '.pptx': '/placeholders/placeholder.pptx',
    '.pptm': '/placeholders/placeholder.pptx',
    '.ppt': '/placeholders/placeholder.ppt',
};

const getPlaceholder = async (path: string, originalKb = 0): Promise<Uint8Array | null> => {
    const lower = path.toLowerCase();
    const name = path.split('/').pop() || path;
    const ext = Object.keys(PLACEHOLDER_URLS).find(e => lower.endsWith(e));
    if (ext) {
        try {
            const r = await fetch(PLACEHOLDER_URLS[ext]);
            // Guard against SPA fallback returning index.html with 200 OK
            const ct = (r.headers.get('content-type') || '').toLowerCase();
            if (r.ok && !ct.includes('text/html')) {
                return new Uint8Array(await r.arrayBuffer());
            }
        } catch { /* fall through to in-memory generators */ }
    }
    if (isOoxmlPath(lower)) {
        const memOoxml = await makePlaceholderOoxml(lower, name, originalKb);
        if (memOoxml) return memOoxml;
    }
    if (isAudioPath(lower)) return makeSilentWav();
    return null;
};

const truncateCsv = (txt: string, maxChars: number): string => {
    if (txt.length <= maxChars) return txt;
    const cut = txt.lastIndexOf('\n', maxChars);
    return txt.slice(0, cut > 0 ? cut : maxChars);
};

const ASSET_REF_RE = /(?:from\s+|import\s+|import\(\s*|url\(\s*|src=["']|href=["'])(\.{1,2}\/[^'")\s]+\.(?:png|jpe?g|gif|webp|avif|bmp|svg|ico|mp3|wav|ogg|opus|m4a|aac|flac|mp4|webm|mov|pdf|docx?|xlsx?|pptx?|woff2?|ttf|otf))['")]?/gi;

const findMissingAssets = (files: Record<string, string>): string[] => {
    const missing = new Set<string>();
    for (const [fp, code] of Object.entries(files)) {
        if (!/\.(jsx?|tsx?|css|scss|html)$/i.test(fp) || code.startsWith(BASE64_PREFIX)) continue;
        const dir = fp.split('/').filter(Boolean).slice(0, -1);
        ASSET_REF_RE.lastIndex = 0;
        let m: RegExpExecArray | null;
        while ((m = ASSET_REF_RE.exec(code))) {
            const parts = [...dir];
            for (const seg of decodeURIComponent(m[1]).split('/')) {
                if (!seg || seg === '.') continue;
                if (seg === '..') parts.pop();
                else parts.push(seg);
            }
            const target = '/' + parts.join('/');
            if (files[target] === undefined) {
                missing.add(`${target.split('/').pop()} (in ${fp})`);
            }
        }
    }
    return [...missing];
};

export const sanitizeProjectFiles = (rawFiles: Record<string, string>): Record<string, string> => {
    if (!rawFiles || typeof rawFiles !== 'object') return {};
    const cleanMap: Record<string, string> = {};
    const validPaths: string[] = [];
    Object.keys(rawFiles).forEach((path) => {
        const normalized = '/' + path.replace(/^\/+/, '').replace(/\/+/g, '/');
        if (shouldIgnorePath(normalized)) return;
        cleanMap[normalized] = rawFiles[path];
        validPaths.push(normalized);
    });
    if (validPaths.length === 0) return {};
    const rootSegments = new Set(validPaths.map((p) => p.split('/').filter(Boolean)[0]));
    let prefixToStrip = '';
    if (rootSegments.size === 1) {
        const single = Array.from(rootSegments)[0];
        const allHaveSub = validPaths.every((p) => { const parts = p.split('/').filter(Boolean); return parts.length > 1 && parts[0] === single; });
        if (allHaveSub) prefixToStrip = `/${single}`;
    }
    const finalMap: Record<string, string> = {};
    Object.keys(cleanMap).forEach((path) => {
        let np = path;
        if (prefixToStrip && np.startsWith(prefixToStrip)) np = np.slice(prefixToStrip.length);
        np = '/' + np.replace(/^\/+/, '').replace(/\/+/g, '/');
        finalMap[np] = cleanMap[path];
    });
    return finalMap;
};

const getRelativePath = (fromFile: string, toFile: string): string => {
    const fromParts = fromFile.split('/').filter(Boolean).slice(0, -1);
    const toParts = toFile.split('/').filter(Boolean);
    while (fromParts.length > 0 && toParts.length > 0 && fromParts[0] === toParts[0]) { fromParts.shift(); toParts.shift(); }
    const up = fromParts.map(() => '..');
    const rel = [...up, ...toParts].join('/');
    return rel.startsWith('.') ? rel : `./${rel}`;
};
const NODE_BUILTINS = new Set(['fs', 'path', 'crypto', 'http', 'https', 'events', 'os', 'util', 'stream', 'url', 'child_process', 'buffer', 'zlib', 'net', 'tls', 'readline', 'assert', 'vm', 'worker_threads', 'process', 'querystring', 'timers', 'dns', 'cluster']);
const discoverPackageDependencies = (files: Record<string, string>): Record<string, string> => {
    const detected: Record<string, string> = {};
    const importRegex = /(?:import|from|require)\s*\(?\s*['"]([^'"\.\/][^'"]*)['"]\s*\)?/g;
    Object.entries(files).forEach(([path, code]) => {
        if (path.includes('.config.') || path.includes('eslint') || path.includes('tailwind') || path.includes('postcss') || path.endsWith('.d.ts')) return;
        if (!/\.(jsx?|tsx?|mjs)$/i.test(path)) return;
        let match: RegExpExecArray | null;
        importRegex.lastIndex = 0;
        while ((match = importRegex.exec(code)) !== null) {
            let pkg = match[1];
            if (pkg.startsWith('@/') || pkg.startsWith('~') || pkg.startsWith('#') || pkg.startsWith('node:')) continue;
            if (pkg.startsWith('@')) pkg = pkg.split('/').slice(0, 2).join('/');
            else pkg = pkg.split('/')[0];
            if (pkg && pkg !== '@' && !NODE_BUILTINS.has(pkg) && !['react', 'react-dom'].includes(pkg)) detected[pkg] = '*';
        }
    });
    return detected;
};
const IMPORT_EXTS = ['', '.js', '.jsx', '.ts', '.tsx', '.mjs', '.json', '.css', '/index.js', '/index.jsx', '/index.ts', '/index.tsx'];
const repairRelativeImports = (files: Record<string, string>): void => {
    const fileKeys = Object.keys(files);
    const exists = (target: string) => IMPORT_EXTS.some(ext => files[target + ext] !== undefined);
    fileKeys.forEach((filePath) => {
        if (!/\.(jsx?|tsx?|html|css)$/i.test(filePath)) return;
        const importRegex = /(import\s+(?:[\s\S]*?\s+from\s+)?['"]|src=["'])(\.\/[^'"]+|\.\.\/[^'"]+)(['"])/g;
        files[filePath] = files[filePath].replace(importRegex, (full, prefix, relPath, suffix) => {
            const currentDir = filePath.split('/').filter(Boolean).slice(0, -1);
            const relParts = relPath.split('/');
            const resolved = [...currentDir];
            for (const part of relParts) { if (part === '.') continue; if (part === '..') resolved.pop(); else resolved.push(part); }
            const target = '/' + resolved.filter(Boolean).join('/');
            if (exists(target)) return full;
            const base = relPath.split('/').pop() || '';
            const onDisk = fileKeys.find(k => k.endsWith('/' + base) || k === '/' + base);
            if (onDisk) return `${prefix}${getRelativePath(filePath, onDisk)}${suffix}`;
            return full;
        });
    });
};
const repairHtmlEntryPoint = (files: Record<string, string>): void => {
    const htmlKey = Object.keys(files).find(p => p.toLowerCase().endsWith('/index.html') || p.toLowerCase() === '/index.html');
    if (!htmlKey || !files[htmlKey]) return;
    const html = files[htmlKey];
    const m = html.match(/<script[^>]+src=["']([^"']+)["']/i);
    if (!m) return;
    const rawSrc = m[1];
    if (/^https?:\/\//i.test(rawSrc)) return;
    const norm = '/' + rawSrc.replace(/^\/+/, '');
    if (files[norm]) return;
    const candidates = Object.keys(files).filter(p => /\.(jsx?|tsx?)$/i.test(p));
    const best = candidates.find(p => { const c = files[p] || ''; return c.includes('createRoot') || c.includes('ReactDOM') || c.includes('render('); })
        || candidates.find(p => p.includes('main') || p.includes('index')) || candidates[0];
    if (best) files[htmlKey] = html.replace(rawSrc, getRelativePath(htmlKey, best));
};
const createSafeSnapshot = (files: Record<string, string>, consentMap: Record<string, 'saved' | 'local'> = {}, onDropped?: (path: string) => void) => {
    const safe: Record<string, string> = {};
    for (const [path, content] of Object.entries(files)) {
        if (shouldIgnorePath(path)) continue;
        if (isSensitivePath(path) && consentMap[path] !== 'saved') continue;
        const limit = content.startsWith(BASE64_PREFIX) ? MAX_BINARY_CHARS : MAX_TEXT_CHARS;
        if (content.length > limit) { onDropped?.(path); continue; }
        safe[path] = content;
    }
    return JSON.stringify(safe);
};
const isValidSnapshot = (obj: unknown): obj is SandboxFileMap => {
    if (!obj || typeof obj !== 'object' || Array.isArray(obj)) return false;
    return Object.entries(obj as Record<string, unknown>).every(([p, c]) => typeof p === 'string' && p.length < 500 && typeof c === 'string');
};
export const safeParseSnapshot = (raw: string): SandboxFileMap | null => {
    try { const p = JSON.parse(raw); return isValidSnapshot(p) ? p : null; } catch { return null; }
};
export const parseAndRepairLearnerSnapshot = (raw: any, blockTemplate?: string): SandboxFileMap | null => {
    if (!raw) return null;
    if (typeof raw === 'string' && raw.trim().length > 0) {
        try {
            const parsed = JSON.parse(raw);
            if (parsed && typeof parsed === 'object') return parseAndRepairLearnerSnapshot(parsed, blockTemplate);
        } catch {
            const isHtml = raw.includes('<html') || raw.includes('<!DOCTYPE') || raw.includes('</body>');
            return { [isHtml ? '/index.html' : '/index.js']: raw };
        }
    }
    if (typeof raw === 'object' && !Array.isArray(raw)) {
        if (raw.snapshot) return parseAndRepairLearnerSnapshot(raw.snapshot, blockTemplate);
        if (raw.codeData) return parseAndRepairLearnerSnapshot(raw.codeData, blockTemplate);
        const safe: SandboxFileMap = {};
        let hasFiles = false;
        const ignore = ['lastSavedAt', 'storagePath', 'dependencies', 'snapshot', 'codeData', 'immediate'];
        for (const [k, v] of Object.entries(raw)) {
            if (ignore.includes(k)) continue;
            if (typeof k === 'string' && typeof v === 'string') {
                safe[k.startsWith('/') ? k : `/${k}`] = v; hasFiles = true;
            }
        }
        if (hasFiles) return safe;
        if (typeof raw.code === 'string' && raw.code.trim().length > 0) {
            const isHtml = blockTemplate === 'html' || raw.code.includes('<html') || raw.code.includes('<!DOCTYPE');
            return { [isHtml ? '/index.html' : '/index.js']: raw.code };
        }
    }
    return null;
};
const convertToTree = (files: Record<string, string>): FileSystemTree => {
    const tree: FileSystemTree = {};
    for (const [path, content] of Object.entries(files)) {
        const parts = path.split('/').filter(Boolean);
        let cur = tree;
        for (let i = 0; i < parts.length; i++) {
            const part = parts[i];
            if (i === parts.length - 1) {
                let fc: string | Uint8Array = content;
                if (typeof content === 'string') {
                    if (content.startsWith(BASE64_PREFIX)) fc = decodeBase64ToBytes(content.substring(BASE64_PREFIX.length));
                    else fc = makeWellFormed(content);
                }
                cur[part] = { file: { contents: fc } };
            } else {
                if (!cur[part]) cur[part] = { directory: {} };
                cur = (cur[part] as any).directory;
            }
        }
    }
    return tree;
};
const getEffectiveTemplate = (files: Record<string, string>, fallback: string | undefined): string => {
    const mobile = detectMobileFramework(files, fallback);
    if (mobile === 'expo') return 'expo';
    if (mobile === 'bare-rn') return 'react-native';
    const e = fallback?.toLowerCase();
    if (e === 'javascript' || e === 'html' || e === 'vanilla') return 'vanilla';
    if (e === 'typescript' || e === 'vanilla-ts') return 'vanilla-ts';
    if (e === 'node') return 'node';
    if (e === 'vite-react' || e === 'create-react-app' || e === 'react') return 'vite-react';
    if (e === 'python') return 'python';
    if (e === 'sql') return 'sql';
    const hasReact = Object.keys(files).some(p => p.endsWith('.jsx') || p.endsWith('.tsx'));
    return hasReact ? 'vite-react' : 'vanilla';
};
const resolveSandpackTemplate = (t?: string): any => {
    if (!t) return 'vanilla';
    const map: Record<string, string> = {
        javascript: 'vanilla', html: 'vanilla', typescript: 'vanilla-ts',
        'create-react-app': 'react', 'vite-react': 'vite-react', 'vite-react-ts': 'vite-react-ts',
        node: 'node', python: 'vanilla', sql: 'vanilla',
        expo: 'vanilla-ts', 'react-native': 'vanilla-ts',
    };
    return map[t] || t;
};
const mapToDaytonaTemplate = (raw?: string, mobileFramework?: MobileFramework): string => {
    if (mobileFramework === 'expo') return 'expo';
    if (mobileFramework === 'bare-rn') return 'react-native';
    const t = String(raw || '').toLowerCase();
    if (t === 'expo') return 'expo';
    if (t.includes('react')) return 'vite-react';
    if (t === 'node') return 'node';
    if (t === 'python') return 'python';
    if (t === 'sql') return 'sql';
    if (t === 'html') return 'html';
    return 'vanilla';
};
const buildLocalHtmlBundle = (files: Record<string, string>, blockId: string): string => {
    const htmlKey = Object.keys(files).find((p) => p.toLowerCase().endsWith('.html'));
    const rawHtml = htmlKey ? files[htmlKey] : '<div id="app"></div>';
    const stripped = rawHtml
        .replace(/<link[^>]+href=["'](?!https?:)[^"']+["'][^>]*>/gi, '')
        .replace(/<script[^>]+src=["'](?!https?:)[^"']+["'][^>]*>\s*<\/script>/gi, '');
    const css = Object.entries(files).filter(([k]) => k.endsWith('.css')).map(([, v]) => v).join('\n').replace(/<\/style/gi, '<\\/style');
    const js = Object.entries(files)
        .filter(([k]) => k.endsWith('.js') && !k.endsWith('.config.js'))
        .map(([, v]) =>
            v
                .replace(/^\s*import\s+(?:[\s\S]*?\s+from\s+)?['"]\.\/[^'"]+['"]\s*;?\s*$/gm, '')
                .replace(/^\s*export\s+(default\s+)?/gm, '')
        )
        .join('\n')
        .replace(/<\/script/gi, '<\\/script');
    const shim = `<script>(function(){const o={...console};['log','warn','error','info'].forEach(m=>{console[m]=(...a)=>{o[m](...a);try{window.parent.postMessage({source:'preview-console',blockId:'${blockId}',m,p:a.map(x=>typeof x==='object'?JSON.stringify(x):String(x)).join(' ')},'*')}catch(e){}}});window.addEventListener('error',e=>window.parent.postMessage({source:'preview-console',blockId:'${blockId}',m:'error',p:e.message},'*'));})();</script>`;
    const head = `<style>${css}</style>${shim}`;
    const script = js.trim() ? `<script>${js}</script>` : '';
    if (/<html/i.test(stripped)) {
        let out = /<\/head>/i.test(stripped) ? stripped.replace(/<\/head>/i, `${head}</head>`) : stripped.replace(/<html[^>]*>/i, (m) => `${m}<head>${head}</head>`);
        out = /<\/body>/i.test(out) ? out.replace(/<\/body>/i, `${script}</body>`) : `${out}${script}`;
        return out;
    }
    return `<!DOCTYPE html><html><head><meta charset="UTF-8">${head}</head><body>${stripped}${script}</body></html>`;
};

const CORE_KEEP_DEPS = new Set(['react', 'react-dom', 'react-router-dom', 'lucide-react', 'clsx', 'tailwind-merge']);

const processProjectData = (rawFiles: Record<string, string>, targetPort: number, templateType: string, blockId: string): Record<string, string> => {
    const out = sanitizeProjectFiles(rawFiles);
    repairRelativeImports(out);
    repairHtmlEntryPoint(out);

    // Mobile projects (Expo / Bare React Native): preserve their native structure untouched
    const mobileFw = detectMobileFramework(out, templateType);
    if (mobileFw) {
        return out;
    }

    // 1. Normalize Lovable / SWC Vite configs so WebContainer doesn't crash on native SWC binaries or lovable-tagger
    const viteConfigKey = Object.keys(out).find(p => /^\/vite\.config\.(js|ts|mjs)$/i.test(p));
    if (viteConfigKey && out[viteConfigKey]) {
        const cfg = out[viteConfigKey];
        if (cfg.includes('@vitejs/plugin-react-swc') || cfg.includes('lovable-tagger')) {
            out[viteConfigKey] = cfg
                .replace(/['"]@vitejs\/plugin-react-swc['"]/g, "'@vitejs/plugin-react'")
                .replace(/^\s*import\s+.*['"]lovable-tagger['"]\s*;?\s*$/gm, '')
                .replace(/,?\s*mode\s*===\s*['"]development['"]\s*&&\s*componentTagger\(\)\s*,?/g, '');
        }
    }

    // 2. Inject React import in JSX/TSX files if missing
    Object.keys(out).forEach(fp => {
        if (/\.(jsx|tsx)$/i.test(fp)) {
            if (!out[fp].includes("from 'react'") && !out[fp].includes('from "react"')) {
                out[fp] = `import React from 'react';\n${out[fp]}`;
            }
        }
    });

    // 3. Purge root-level Sandpack starter ghosts when a /src app exists
    const hasSrcApp = Object.keys(out).some(p => p.startsWith('/src/App.') || p.startsWith('/src/main.') || p.startsWith('/src/index.'));
    if (hasSrcApp) {
        ['/App.js', '/App.jsx', '/App.ts', '/App.tsx', '/index.js', '/index.jsx', '/index.ts', '/index.tsx', '/styles.css', '/style.css'].forEach(g => {
            if (out[g]) delete out[g];
        });
    }

    // 4. Discover imported packages & prune unused boilerplate deps so local WebContainer npm install stays fast & low-RAM
    const discovered = discoverPackageDependencies(out);
    if (!out['/package.json']) out['/package.json'] = JSON.stringify({ name: 'mlab-workspace-project', type: 'module' }, null, 2);

    try {
        const pkg = JSON.parse(out['/package.json']);
        pkg.type = pkg.type || 'module';
        pkg.dependencies = pkg.dependencies || {};
        pkg.devDependencies = pkg.devDependencies || {};
        pkg.scripts = pkg.scripts || {};

        Object.keys(pkg.dependencies).forEach(dep => {
            if (!discovered[dep] && !CORE_KEEP_DEPS.has(dep)) {
                delete pkg.dependencies[dep];
            }
        });

        Object.keys(discovered).forEach(dep => {
            if (!pkg.dependencies[dep] && !pkg.devDependencies[dep]) pkg.dependencies[dep] = '*';
        });

        if (!pkg.scripts.dev && !pkg.scripts.start) {
            if (templateType === 'node') pkg.scripts.dev = 'node index.js';
            else {
                pkg.scripts.dev = `vite --port ${targetPort}`;
                pkg.devDependencies.vite = pkg.devDependencies.vite || '^4.5.3';
            }
        } else if (pkg.scripts.dev) {
            if (pkg.scripts.dev.includes('next dev')) {
                pkg.scripts.dev = pkg.scripts.dev
                    .replace(/--turbopack|--turbo/g, '')
                    .trim();
                if (!pkg.scripts.dev.includes('--webpack')) {
                    pkg.scripts.dev = `${pkg.scripts.dev} --webpack`;
                }
            } else if (pkg.scripts.dev.includes('vite') && !pkg.scripts.dev.includes('--port')) {
                pkg.scripts.dev = `${pkg.scripts.dev} --port ${targetPort}`;
            }
        }

        const hasVite = pkg.devDependencies.vite || pkg.dependencies.vite || out['/vite.config.js'] || out['/vite.config.ts'] || out['/vite.config.mjs'];
        const hasReact = pkg.dependencies.react || pkg.devDependencies.react || templateType.includes('react') || discovered.react || Object.keys(out).some(p => /\.(jsx|tsx)$/i.test(p));

        if (hasVite && hasReact) {
            pkg.dependencies.react = pkg.dependencies.react || '*';
            pkg.dependencies['react-dom'] = pkg.dependencies['react-dom'] || '*';
            pkg.devDependencies['@vitejs/plugin-react'] = pkg.devDependencies['@vitejs/plugin-react'] || '^4.2.1';
            delete pkg.devDependencies['@vitejs/plugin-react-swc'];
            delete pkg.dependencies['@vitejs/plugin-react-swc'];
            delete pkg.devDependencies['lovable-tagger'];
            delete pkg.dependencies['lovable-tagger'];
        }

        delete pkg.engines;
        delete pkg.packageManager;
        out['/package.json'] = JSON.stringify(pkg, null, 2);
    } catch { }

    // 5. Generate a default vite.config.js (with @/ alias support) if none exists
    const hasConfig = Object.keys(out).some(p => p.includes('.config.') || p.endsWith('rc') || p.endsWith('rc.js') || p.endsWith('rc.json'));
    if (!hasConfig && out['/package.json']?.includes('vite')) {
        const hasReact = out['/package.json']?.includes('react');
        out['/vite.config.js'] = hasReact
            ? `import { defineConfig } from 'vite';\nimport react from '@vitejs/plugin-react';\nimport path from 'path';\nexport default defineConfig({ plugins: [react()], resolve: { alias: { '@': path.resolve(__dirname, './src') } }, esbuild: { jsx: 'automatic' }, server: { port: ${targetPort}, hmr: { clientPort: 443 } } });\n`
            : `import { defineConfig } from 'vite';\nimport path from 'path';\nexport default defineConfig({ resolve: { alias: { '@': path.resolve(__dirname, './src') } }, server: { port: ${targetPort}, hmr: { clientPort: 443 } } });\n`;
    }

    // 6. Inject console interceptor into index.html
    const interceptor = `\n<script>\n(function(){var o={...console};['log','warn','error','info'].forEach(function(m){console[m]=function(){var a=[].slice.call(arguments);o[m].apply(console,a);try{window.parent.postMessage({source:'preview-console',blockId:'${blockId}',m:m,p:a.map(function(x){return typeof x==='object'?JSON.stringify(x):String(x)}).join(' ')},'*')}catch(e){}}});window.addEventListener('error',function(e){window.parent.postMessage({source:'preview-console',blockId:'${blockId}',m:'error',p:e.message},'*')});})();\n</script>\n`;
    const htmlKey = Object.keys(out).find(p => p.toLowerCase().endsWith('/index.html') || p.toLowerCase() === '/index.html');
    if (htmlKey && out[htmlKey]) {
        let html = out[htmlKey];
        if (!html.includes('</body>') && !html.includes('</html>')) {
            html = `<!DOCTYPE html>\n<html lang="en">\n<head>\n<meta charset="UTF-8"><title>App</title>\n</head>\n<body>\n<div id="root">\n${html}\n</div>\n</body>\n</html>`;
        }

        if (!html.includes("preview-console")) {
            out[htmlKey] = html.includes('<head>') ? html.replace('<head>', `<head>${interceptor}`) : `${interceptor}${html}`;
        } else {
            out[htmlKey] = html;
        }
    }

    return out;
};

const GIT_SHIM_SCRIPT = `#!/usr/bin/env node\nconsole.log("\\n\\x1b[1;33m⚠️  Git runs on the cloud container when you click 'Push'.\\x1b[0m");\nconsole.log("  • Commit & Build: Click Push in the top bar.");\nconsole.log("  • Auto-Save: IndexedDB + Firestore.");\nconsole.log("  • Export: Click ZIP in the toolbar.\\n");\n`;

const printShellWelcomeGuide = (term: Terminal, mode: 'hybrid' | 'webcontainer', mobileFramework: MobileFramework = null) => {
    term.writeln('\x1b[1;36m╔════════════════════════════════════════════════════════════════╗\x1b[0m');
    term.writeln('\x1b[1;36m║\x1b[0m  \x1b[1;37mmLab Workspace Terminal — Quick Start & Command Guide\x1b[0m         \x1b[1;36m║\x1b[0m');
    term.writeln('\x1b[1;36m╚════════════════════════════════════════════════════════════════╝\x1b[0m');
    if (mobileFramework === 'expo') {
        term.writeln('  \x1b[1;35m📱 Expo Mobile Project Detected\x1b[0m');
        term.writeln('  \x1b[1;32m• Start Expo Tunnel :\x1b[0m Click \x1b[1;33mRun\x1b[0m (or type \x1b[1;33mexpo start\x1b[0m) to launch in Daytona Cloud & get a QR code');
        term.writeln('  \x1b[1;32m• Test on Phone     :\x1b[0m Scan the QR code in the Preview pane with \x1b[1;36mExpo Go\x1b[0m');
        term.writeln('  \x1b[1;32m• Install packages  :\x1b[0m \x1b[1;33mnpm install <package>\x1b[0m  |  \x1b[1;33mls\x1b[0m  |  \x1b[1;33mcat <file>\x1b[0m\r\n');
    } else if (mobileFramework === 'bare-rn') {
        term.writeln('  \x1b[1;33m📱 Bare React Native Project Detected\x1b[0m');
        term.writeln('  \x1b[1;31m• Native Emulators  :\x1b[0m Android Studio (Gradle) & Xcode cannot run inside a web browser.');
        term.writeln('  \x1b[1;32m• Local Testing     :\x1b[0m Clone the linked GitHub repo and run \x1b[1;33mnpx react-native run-android / run-ios\x1b[0m');
        term.writeln('  \x1b[1;32m• Inspect files     :\x1b[0m \x1b[1;33mls\x1b[0m  |  \x1b[1;33mcat <file>\x1b[0m  |  \x1b[1;33mclear\x1b[0m\r\n');
    } else if (mode === 'webcontainer') {
        term.writeln('  \x1b[1;32m• Install packages :\x1b[0m \x1b[1;33mnpm install <package>\x1b[0m  (e.g. npm install axios)');
        term.writeln('  \x1b[1;32m• Start dev server :\x1b[0m \x1b[1;33mnpm run dev\x1b[0m          (auto-starts on boot)');
        term.writeln('  \x1b[1;32m• Stop a process   :\x1b[0m \x1b[1;33mCtrl + C\x1b[0m');
        term.writeln('  \x1b[1;32m• Sync to Cloud    :\x1b[0m Click \x1b[1;36mPush\x1b[0m in the top bar to save & build in Linux\r\n');
    } else {
        term.writeln('  \x1b[1;32m• Install packages :\x1b[0m \x1b[1;33mnpm install <package>\x1b[0m  (adds to package.json & syncs)');
        term.writeln('  \x1b[1;32m• Start / Run code :\x1b[0m \x1b[1;33mnpm run dev\x1b[0m  or  \x1b[1;33mrun\x1b[0m  (or press Ctrl+Enter)');
        term.writeln('  \x1b[1;32m• Push to Daytona  :\x1b[0m \x1b[1;33mpush\x1b[0m                 (commits & runs in Linux VM)');
        term.writeln('  \x1b[1;32m• Inspect files    :\x1b[0m \x1b[1;33mls\x1b[0m  |  \x1b[1;33mcat <file>\x1b[0m  |  \x1b[1;33mhelp\x1b[0m  |  \x1b[1;33mclear\x1b[0m\r\n');
    }
};

// ════════════════════════════════════════════════════════════════════════════
// RESIZABLE PANEL HOOK  (pixel based, pointer-captured, VS Code style)
// ════════════════════════════════════════════════════════════════════════════
type Axis = 'x' | 'y';
interface UseResizableOptions {
    axis: Axis;
    initial: number;
    min: number;
    max: number;
    reverse?: boolean;
    storageKey?: string;
    reserve?: number;
    collapseAt?: number;
}
interface ResizableState { size: number; collapsed: boolean; }
const readStoredPanel = (key: string | undefined, min: number, max: number): ResizableState | null => {
    if (!key || typeof window === 'undefined') return null;
    try {
        const raw = localStorage.getItem(key); if (!raw) return null;
        const p = JSON.parse(raw);
        if (typeof p?.size === 'number' && Number.isFinite(p.size) && p.size >= min && p.size <= max) return { size: p.size, collapsed: Boolean(p.collapsed) };
    } catch { }
    return null;
};
function useResizable({ axis, initial, min, max, reverse = false, storageKey, reserve = 0, collapseAt }: UseResizableOptions) {
    const [state, setState] = useState<ResizableState>(() => readStoredPanel(storageKey, min, max) ?? { size: initial, collapsed: false });
    const [dragging, setDragging] = useState(false);
    const containerRef = useRef<HTMLDivElement | null>(null);
    const stateRef = useRef(state); stateRef.current = state;
    const drag = useRef<{ startPos: number; startSize: number; pointerId: number } | null>(null);
    const raf = useRef<number | null>(null);
    const pending = useRef<number | null>(null);

    const clamp = useCallback((v: number) => {
        let hi = max;
        const el = containerRef.current;
        if (el) {
            const total = axis === 'x' ? el.clientWidth : el.clientHeight;
            if (total > 0) hi = Math.min(hi, Math.max(min, total - reserve));
        }
        return Math.round(Math.max(min, Math.min(hi, v)));
    }, [axis, max, min, reserve]);

    useEffect(() => {
        if (!storageKey || dragging) return;
        try { localStorage.setItem(storageKey, JSON.stringify(state)); } catch { }
    }, [state, storageKey, dragging]);

    const applyRaw = useCallback((raw: number) => {
        if (collapseAt != null && raw < collapseAt) setState((s) => (s.collapsed ? s : { ...s, collapsed: true }));
        else setState({ size: clamp(raw), collapsed: false });
    }, [clamp, collapseAt]);

    const resetBodyStyles = () => { document.body.style.cursor = ''; document.body.style.userSelect = ''; };

    const endDrag = useCallback((e?: React.PointerEvent<HTMLElement>) => {
        const d = drag.current; if (!d) return;
        if (raf.current != null) { cancelAnimationFrame(raf.current); raf.current = null; }
        if (pending.current != null) { applyRaw(pending.current); pending.current = null; }
        if (e) { try { e.currentTarget.releasePointerCapture(d.pointerId); } catch { } }
        drag.current = null;
        setDragging(false);
        resetBodyStyles();
    }, [applyRaw]);

    const onPointerDown = useCallback((e: React.PointerEvent<HTMLElement>) => {
        if (e.pointerType === 'mouse' && e.button !== 0) return;
        e.preventDefault();
        try { e.currentTarget.setPointerCapture(e.pointerId); } catch { }
        const s = stateRef.current;
        drag.current = { startPos: axis === 'x' ? e.clientX : e.clientY, startSize: s.collapsed ? 0 : s.size, pointerId: e.pointerId };
        setDragging(true);
        document.body.style.cursor = axis === 'x' ? 'col-resize' : 'row-resize';
        document.body.style.userSelect = 'none';
    }, [axis]);

    const onPointerMove = useCallback((e: React.PointerEvent<HTMLElement>) => {
        const d = drag.current; if (!d || e.pointerId !== d.pointerId) return;
        const pos = axis === 'x' ? e.clientX : e.clientY;
        pending.current = d.startSize + (pos - d.startPos) * (reverse ? -1 : 1);
        if (raf.current == null) {
            raf.current = requestAnimationFrame(() => {
                raf.current = null;
                if (pending.current != null) { applyRaw(pending.current); pending.current = null; }
            });
        }
    }, [axis, reverse, applyRaw]);

    const setSize = useCallback((v: number | ((s: number) => number)) => {
        setState((s) => ({ size: clamp(typeof v === 'function' ? v(s.size) : v), collapsed: false }));
    }, [clamp]);
    const setCollapsed = useCallback((c: boolean) => setState((s) => (s.collapsed === c ? s : { ...s, collapsed: c })), []);
    const toggleCollapsed = useCallback(() => setState((s) => ({ ...s, collapsed: !s.collapsed })), []);
    const reset = useCallback(() => setState({ size: clamp(initial), collapsed: false }), [clamp, initial]);

    const onKeyDown = useCallback((e: React.KeyboardEvent<HTMLElement>) => {
        const fwd = axis === 'x' ? 'ArrowRight' : 'ArrowDown';
        const back = axis === 'x' ? 'ArrowLeft' : 'ArrowUp';
        const step = e.shiftKey ? 64 : 16;
        if (e.key === fwd || e.key === back) {
            e.preventDefault();
            const dir = (e.key === fwd ? 1 : -1) * (reverse ? -1 : 1);
            const cur = stateRef.current.collapsed ? 0 : stateRef.current.size;
            applyRaw(cur + dir * step);
        } else if (e.key === 'Home') { e.preventDefault(); setSize(min); }
        else if (e.key === 'End') { e.preventDefault(); setSize(max); }
        else if (e.key === 'Enter') { e.preventDefault(); toggleCollapsed(); }
    }, [axis, reverse, applyRaw, setSize, min, max, toggleCollapsed]);

    useEffect(() => () => {
        if (raf.current != null) cancelAnimationFrame(raf.current);
        if (drag.current) resetBodyStyles();
    }, []);

    const handleProps = useMemo(() => ({
        onPointerDown, onPointerMove,
        onPointerUp: endDrag, onPointerCancel: endDrag, onLostPointerCapture: endDrag,
        onDoubleClick: reset, onKeyDown,
        tabIndex: 0, role: 'separator' as const,
        'aria-orientation': (axis === 'x' ? 'vertical' : 'horizontal') as 'vertical' | 'horizontal',
        'aria-valuenow': state.collapsed ? 0 : state.size, 'aria-valuemin': 0, 'aria-valuemax': max,
    }), [onPointerDown, onPointerMove, endDrag, reset, onKeyDown, axis, state, max]);

    return { size: state.size, collapsed: state.collapsed, dragging, setSize, setCollapsed, toggleCollapsed, reset, handleProps, containerRef };
}

/** A thin 1px sash with a generous invisible hit area (see .mlab-sash CSS). */
const Sash: React.FC<{ axis: Axis; dragging: boolean; handleProps: React.HTMLAttributes<HTMLDivElement>; label: string; }> = ({ axis, dragging, handleProps, label }) => (
    <div {...handleProps} aria-label={label} title="Drag to resize · Double-click to reset"
        className={`mlab-sash mlab-sash-${axis}${dragging ? ' active' : ''}`} />
);

// ════════════════════════════════════════════════════════════════════════════
// FILE TREE BUILDER
// ════════════════════════════════════════════════════════════════════════════
interface FileNode { name: string; path: string; type: 'file' | 'folder'; children?: FileNode[]; }
function buildFileTree(files: Record<string, string>): FileNode[] {
    const root: Record<string, any> = {};
    for (const rawPath of Object.keys(files)) {
        const parts = rawPath.split('/').filter(Boolean);
        let cur = root;
        parts.forEach((part, idx) => {
            if (!cur[part]) cur[part] = idx === parts.length - 1 ? { __file: true, __path: '/' + parts.join('/') } : {};
            cur = cur[part];
        });
    }
    const walk = (obj: Record<string, any>, parent = ''): FileNode[] =>
        Object.entries(obj).filter(([k]) => !k.startsWith('__')).map(([name, val]: [string, any]) => {
            const fullPath = parent + '/' + name;
            if (val.__file) return { name, path: fullPath, type: 'file' as const };
            return { name, path: fullPath, type: 'folder' as const, children: walk(val, fullPath) };
        }).sort((a, b) => a.type !== b.type ? (a.type === 'folder' ? -1 : 1) : a.name.localeCompare(b.name));
    return walk(root);
}
function splitParent(path: string): { parent: string; name: string } {
    const clean = path.startsWith('/') ? path : `/${path}`;
    const parts = clean.split('/').filter(Boolean);
    const name = parts.pop() || '';
    return { parent: '/' + parts.join('/'), name };
}
const joinPath = (dir: string, name: string) => (dir === '/' ? `/${name}` : `${dir}/${name}`);
const validateEntryName = (name: string): string | null => {
    const n = name.trim();
    if (!n) return 'Name cannot be empty.';
    if (n.includes('\\')) return 'Name cannot contain backslashes.';
    const segs = n.split('/');
    if (segs.some(s => s === '' || s === '.' || s === '..')) return 'Invalid path.';
    if (n.length > 200) return 'Name is too long.';
    return null;
};

// ════════════════════════════════════════════════════════════════════════════
// FILE ICONS
// ════════════════════════════════════════════════════════════════════════════
const FILE_ICON_MAP: Record<string, { Icon: any; color: string }> = {
    js: { Icon: FileText, color: '#f1e05a' }, mjs: { Icon: FileText, color: '#f1e05a' }, cjs: { Icon: FileText, color: '#f1e05a' },
    jsx: { Icon: FileText, color: '#61dafb' }, ts: { Icon: FileText, color: '#3178c6' }, tsx: { Icon: FileText, color: '#61dafb' },
    json: { Icon: FileJson, color: '#cbcb41' }, html: { Icon: FileText, color: '#e34c26' }, htm: { Icon: FileText, color: '#e34c26' },
    css: { Icon: FileText, color: '#42a5f5' }, scss: { Icon: FileText, color: '#c6538c' }, sass: { Icon: FileText, color: '#c6538c' },
    md: { Icon: FileText, color: '#9e9e9e' }, txt: { Icon: FileText, color: '#9e9e9e' },
    png: { Icon: FileImage, color: '#a855f7' }, jpg: { Icon: FileImage, color: '#a855f7' }, jpeg: { Icon: FileImage, color: '#a855f7' },
    gif: { Icon: FileImage, color: '#a855f7' }, svg: { Icon: FileImage, color: '#a855f7' }, webp: { Icon: FileImage, color: '#a855f7' },
    avif: { Icon: FileImage, color: '#a855f7' }, bmp: { Icon: FileImage, color: '#a855f7' },
    env: { Icon: FileLock, color: '#f87171' }, yml: { Icon: FileCog, color: '#8dd6f9' }, yaml: { Icon: FileCog, color: '#8dd6f9' },
    toml: { Icon: FileCog, color: '#8dd6f9' }, py: { Icon: FileText, color: '#3776ab' }, sql: { Icon: FileType2, color: '#f97316' },
};
function getFileIcon(name: string) {
    const ext = name.split('.').pop()?.toLowerCase() ?? '';
    return FILE_ICON_MAP[ext] ?? { Icon: FileText, color: '#94a3b8' };
}

// ════════════════════════════════════════════════════════════════════════════
// VS CODE COLOR TOKENS
// ════════════════════════════════════════════════════════════════════════════
const VS = {
    activityBg: '#333333', sidebarBg: '#252526', editorBg: '#1e1e1e',
    tabBg: '#2d2d2d', tabActiveBg: '#1e1e1e', menubarBg: '#3c3c3c',
    statusBg: '#007acc', border: '#2d2d2d', borderStrong: '#3c3c3c',
    text: '#cccccc', textDim: '#969696', textBright: '#ffffff',
    accent: '#007acc', hover: '#2a2d2e', selection: '#094771',
};

// ════════════════════════════════════════════════════════════════════════════
// ACTIVITY BAR
// ════════════════════════════════════════════════════════════════════════════
type ActivityView = 'explorer' | 'search' | 'scm' | 'run';
const ACTIVITY_ITEMS: Array<{ id: ActivityView; icon: any; label: string }> = [
    { id: 'explorer', icon: Files, label: 'Explorer' },
    { id: 'search', icon: Search, label: 'Search' },
    { id: 'scm', icon: GitBranch, label: 'Source Control' },
    { id: 'run', icon: Play, label: 'Run' },
];
const ActivityBar: React.FC<{ active: ActivityView; panelOpen: boolean; onChange: (v: ActivityView) => void }> = ({ active, panelOpen, onChange }) => (
    <div style={{ width: 48, flexShrink: 0, background: VS.activityBg, display: 'flex', flexDirection: 'column', alignItems: 'center' }}>
        {ACTIVITY_ITEMS.map(({ id, icon: Icon, label }) => {
            const on = active === id && panelOpen;
            return (
                <button key={id} title={label} aria-label={label} aria-pressed={on} onClick={() => onChange(id)}
                    style={{ width: 48, height: 48, background: 'transparent', border: 'none', borderLeft: `2px solid ${on ? '#ffffff' : 'transparent'}`, color: on ? '#ffffff' : '#858585', cursor: 'pointer', display: 'flex', alignItems: 'center', justifyContent: 'center' }}>
                    <Icon size={22} strokeWidth={1.6} />
                </button>
            );
        })}
    </div>
);

// ════════════════════════════════════════════════════════════════════════════
// EXPLORER
// ════════════════════════════════════════════════════════════════════════════
interface ExplorerProps {
    readOnly: boolean;
    activeFile: string | null;
    onOpen: (path: string) => void;
    onAddTab: (path: string) => void;
    onRemoveTab: (path: string) => void;
    onRenameTab: (from: string, to: string) => void;
    onFileOpsNotify: (op: 'add' | 'remove' | 'rename', path: string, oldPath?: string) => void;
    onSensitiveFileDetected?: (path: string, content: string) => void;
    notify: (type: 'error' | 'info', message: string) => void;
}
const ROW_H = 22; const INDENT = 12;
const Explorer: React.FC<ExplorerProps> = ({ readOnly, activeFile, onOpen, onAddTab, onRemoveTab, onRenameTab, onFileOpsNotify, onSensitiveFileDetected, notify }) => {
    const { sandpack } = useSandpack();
    const files: Record<string, string> = useMemo(() => {
        const f: Record<string, string> = {};
        for (const [k, v] of Object.entries(sandpack.files)) {
            const p = k.startsWith('/') ? k : `/${k}`;
            f[p] = v.code;
        }
        return f;
    }, [sandpack.files]);
    const tree = useMemo(() => buildFileTree(files), [files]);
    const [expanded, setExpanded] = useState<Set<string>>(() => new Set());
    const [pending, setPending] = useState<null | { type: 'file' | 'folder'; parentPath: string }>(null);
    const [renamePath, setRenamePath] = useState<string | null>(null);
    const [draft, setDraft] = useState('');
    const [dragSrc, setDragSrc] = useState<string | null>(null);
    const [dropTarget, setDropTarget] = useState<string | null>(null);
    const [ctx, setCtx] = useState<{ x: number; y: number; node: FileNode } | null>(null);
    const inputRef = useRef<HTMLInputElement>(null);
    const settledRef = useRef(false);

    const isDir = (path: string) => Object.keys(files).some((p) => p.startsWith(path + '/'));
    const writeSandpackFile = (path: string, content: string) => {
        if (sandpack.addFile) sandpack.addFile(path, content);
        else sandpack.updateFile(path, content);
    };
    const deleteSandpackFile = (path: string) => { sandpack.deleteFile?.(path); };

    useEffect(() => {
        settledRef.current = false;
        if ((pending || renamePath) && inputRef.current) { inputRef.current.focus(); inputRef.current.select?.(); }
    }, [pending, renamePath]);
    useEffect(() => {
        if (!activeFile) return;
        setExpanded((prev) => {
            const next = new Set(prev); let acc = '';
            const parts = activeFile.split('/').filter(Boolean);
            for (let i = 0; i < parts.length - 1; i++) { acc += '/' + parts[i]; next.add(acc); }
            return next;
        });
    }, [activeFile]);
    useEffect(() => {
        if (!ctx) return;
        const close = () => setCtx(null);
        const esc = (e: KeyboardEvent) => { if (e.key === 'Escape') close(); };
        window.addEventListener('click', close); window.addEventListener('scroll', close, true); window.addEventListener('keydown', esc);
        return () => { window.removeEventListener('click', close); window.removeEventListener('scroll', close, true); window.removeEventListener('keydown', esc); };
    }, [ctx]);

    const toggleFolder = (path: string) => setExpanded((prev) => { const n = new Set(prev); n.has(path) ? n.delete(path) : n.add(path); return n; });
    const beginCreate = (type: 'file' | 'folder', parentPath: string) => {
        setRenamePath(null); setDraft('');
        setExpanded((prev) => new Set(prev).add(parentPath));
        setPending({ type, parentPath });
    };
    const beginRename = (node: FileNode) => { setPending(null); setRenamePath(node.path); setDraft(node.name); };

    const moveEntry = (oldPath: string, newPath: string): boolean => {
        if (oldPath === newPath) return true;
        const dir = isDir(oldPath);
        if (dir && newPath.startsWith(oldPath + '/')) { notify('error', "A folder can't be moved into itself."); return false; }
        const pairs: Array<[string, string]> = dir
            ? Object.keys(files).filter((p) => p.startsWith(oldPath + '/')).map((p) => [p, newPath + p.slice(oldPath.length)] as [string, string])
            : [[oldPath, newPath]];
        if (isDir(newPath) || pairs.some(([, to]) => files[to] !== undefined)) { notify('error', 'A file or folder with this name already exists.'); return false; }
        pairs.forEach(([from, to]) => writeSandpackFile(to, files[from]));
        pairs.forEach(([from]) => deleteSandpackFile(from));
        pairs.forEach(([from, to]) => { onFileOpsNotify('rename', to, from); onRenameTab(from, to); });
        if (dir) setExpanded((prev) => new Set(Array.from(prev).map((p) => (p === oldPath || p.startsWith(oldPath + '/')) ? newPath + p.slice(oldPath.length) : p)));
        return true;
    };

    const commitCreate = (fromBlur = false) => {
        if (settledRef.current) return;
        if (!pending) return;
        const name = draft.trim();
        if (!name) { settledRef.current = true; setPending(null); setDraft(''); return; }
        const err = validateEntryName(name);
        const full = joinPath(pending.parentPath, name);
        const exists = files[full] !== undefined || isDir(full);
        if (err || exists) {
            notify('error', err || 'A file or folder with this name already exists.');
            if (fromBlur) { settledRef.current = true; setPending(null); setDraft(''); }
            return;
        }
        settledRef.current = true;
        if (pending.type === 'folder') {
            const placeholder = `${full}/.gitkeep`;
            writeSandpackFile(placeholder, '');
            onFileOpsNotify('add', placeholder);
            setExpanded((prev) => new Set(prev).add(full));
        } else {
            const content = getDefaultContent(full);
            writeSandpackFile(full, content);
            onFileOpsNotify('add', full);
            if (isSensitivePath(full)) onSensitiveFileDetected?.(full, content);
            onAddTab(full); onOpen(full);
        }
        setExpanded((prev) => new Set(prev).add(pending.parentPath));
        setPending(null); setDraft('');
    };

    const commitRename = (fromBlur = false) => {
        if (settledRef.current) return;
        if (!renamePath) return;
        const name = draft.trim();
        if (!name || name === splitParent(renamePath).name) { settledRef.current = true; setRenamePath(null); return; }
        const err = validateEntryName(name);
        if (err) {
            notify('error', err);
            if (fromBlur) { settledRef.current = true; setRenamePath(null); }
            return;
        }
        const next = joinPath(splitParent(renamePath).parent, name);
        const ok = moveEntry(renamePath, next);
        if (ok || fromBlur) { settledRef.current = true; setRenamePath(null); }
    };

    const deleteNode = (path: string) => {
        if (isDir(path)) {
            Object.keys(files).forEach((p) => {
                if (p === path || p.startsWith(path + '/')) { deleteSandpackFile(p); onFileOpsNotify('remove', p); onRemoveTab(p); }
            });
        } else { deleteSandpackFile(path); onFileOpsNotify('remove', path); onRemoveTab(path); }
    };

    const duplicateFile = (path: string) => {
        const base = path.replace(/\.[^.]+$/, ''); const ext = path.slice(base.length);
        let copy = `${base}-copy${ext}`; let i = 1;
        while (files[copy] !== undefined) { i++; copy = `${base}-copy${i}${ext}`; }
        writeSandpackFile(copy, files[path]);
        onFileOpsNotify('add', copy); onAddTab(copy); onOpen(copy);
    };

    const handleDrop = (targetDir: string) => {
        const src = dragSrc;
        setDragSrc(null); setDropTarget(null);
        if (!src) return;
        const name = splitParent(src).name;
        const final = joinPath(targetDir, name);
        if (final === src) return;
        if (moveEntry(src, final)) setExpanded((prev) => new Set(prev).add(targetDir));
    };

    const renderInlineInput = (onCommit: (fromBlur: boolean) => void, onCancel: () => void, placeholder?: string) => (
        <input ref={inputRef} value={draft} onChange={(e) => setDraft(e.target.value)} placeholder={placeholder}
            onBlur={() => onCommit(true)} onClick={(e) => e.stopPropagation()}
            onKeyDown={(e) => {
                if (e.key === 'Enter') onCommit(false);
                if (e.key === 'Escape') { settledRef.current = true; onCancel(); }
            }}
            style={{ flex: 1, minWidth: 0, background: VS.editorBg, color: '#fff', border: `1px solid ${VS.accent}`, outline: 'none', fontSize: 12, padding: '2px 4px', borderRadius: 2 }} />
    );

    const renderRow = (node: FileNode, depth: number): React.ReactNode => {
        const isFolder = node.type === 'folder';
        const isOpen = expanded.has(node.path);
        const isActive = activeFile === node.path;
        const isRenaming = renamePath === node.path;
        const dropDir = isFolder ? node.path : splitParent(node.path).parent;
        const isDrop = dropTarget === node.path;
        const { Icon, color } = isFolder ? { Icon: Folder, color: '#94a3b8' } : getFileIcon(node.name);
        return (
            <React.Fragment key={node.path}>
                <div
                    draggable={!readOnly && !isRenaming}
                    onDragStart={(e) => { e.dataTransfer.effectAllowed = 'move'; try { e.dataTransfer.setData('text/plain', node.path); } catch { } setDragSrc(node.path); }}
                    onDragEnd={() => { setDragSrc(null); setDropTarget(null); }}
                    onDragOver={(e) => { if (!dragSrc) return; e.preventDefault(); e.stopPropagation(); setDropTarget(isFolder ? node.path : dropDir); }}
                    onDragLeave={() => setDropTarget((t) => (t === node.path || t === dropDir ? null : t))}
                    onDrop={(e) => { e.preventDefault(); e.stopPropagation(); handleDrop(dropDir); }}
                    onClick={() => (isFolder ? toggleFolder(node.path) : onOpen(node.path))}
                    onContextMenu={(e) => { e.preventDefault(); if (!readOnly) setCtx({ x: e.clientX, y: e.clientY, node }); }}
                    title={node.path}
                    style={{
                        display: 'flex', alignItems: 'center', height: ROW_H, paddingLeft: 8 + depth * INDENT, paddingRight: 8,
                        background: isActive ? '#37373d' : isDrop ? VS.selection : 'transparent',
                        color: VS.text, fontSize: 12.5, cursor: 'pointer', userSelect: 'none', whiteSpace: 'nowrap', overflow: 'hidden',
                    }}
                    onMouseEnter={(e) => { if (!isActive && !isDrop) (e.currentTarget as HTMLDivElement).style.background = VS.hover; }}
                    onMouseLeave={(e) => { if (!isActive && !isDrop) (e.currentTarget as HTMLDivElement).style.background = 'transparent'; }}
                >
                    {isFolder ? (<span style={{ width: 14, display: 'flex', alignItems: 'center' }}>{isOpen ? <ChevronDown size={12} /> : <ChevronRight size={12} />}</span>) : (<span style={{ width: 14 }} />)}
                    {isFolder && isOpen ? <FolderOpen size={14} color={color} style={{ marginRight: 6, flexShrink: 0 }} /> : <Icon size={14} color={color} style={{ marginRight: 6, flexShrink: 0 }} />}
                    {isRenaming ? renderInlineInput(commitRename, () => setRenamePath(null))
                        : (<span style={{ overflow: 'hidden', textOverflow: 'ellipsis' }}>{node.name}</span>)}
                </div>
                {isFolder && isOpen && pending?.parentPath === node.path && (
                    <div style={{ paddingLeft: 8 + (depth + 1) * INDENT, height: ROW_H, display: 'flex', alignItems: 'center' }}>
                        {renderInlineInput(commitCreate, () => setPending(null), pending.type === 'folder' ? 'folder name' : 'file name')}
                    </div>
                )}
                {isFolder && isOpen && node.children?.map((c) => renderRow(c, depth + 1))}
            </React.Fragment>
        );
    };

    const ctxItems = ctx ? [
        { label: 'New File…', icon: FilePlus, action: () => beginCreate('file', ctx.node.type === 'folder' ? ctx.node.path : splitParent(ctx.node.path).parent) },
        { label: 'New Folder…', icon: FolderPlus, action: () => beginCreate('folder', ctx.node.type === 'folder' ? ctx.node.path : splitParent(ctx.node.path).parent) },
        { label: 'Rename…', icon: Pencil, action: () => beginRename(ctx.node) },
        { label: 'Duplicate', icon: Copy, action: () => ctx.node.type === 'file' && duplicateFile(ctx.node.path), disabled: ctx.node.type !== 'file' },
        { label: 'Delete', icon: Trash2, action: () => { if (confirm(`Delete ${ctx.node.path}?`)) deleteNode(ctx.node.path); }, danger: true },
    ] : [];

    return (
        <div style={{ display: 'flex', flexDirection: 'column', height: '100%', background: VS.sidebarBg, color: VS.text, fontSize: 12 }}>
            <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', padding: '6px 10px', textTransform: 'uppercase', fontSize: 11, letterSpacing: '0.5px', color: '#bbbbbb' }}>
                <span>Explorer</span>
                {!readOnly && (
                    <div style={{ display: 'flex', gap: 4 }}>
                        <button title="New File" aria-label="New File" onClick={() => beginCreate('file', '/')} style={miniBtn}><FilePlus size={14} /></button>
                        <button title="New Folder" aria-label="New Folder" onClick={() => beginCreate('folder', '/')} style={miniBtn}><FolderPlus size={14} /></button>
                    </div>
                )}
            </div>
            <div style={{ flex: 1, overflow: 'auto', background: dropTarget === '/' ? 'rgba(9,71,113,0.35)' : 'transparent' }}
                onDragOver={(e) => { if (!dragSrc) return; e.preventDefault(); setDropTarget('/'); }}
                onDragLeave={(e) => { if (e.currentTarget === e.target) setDropTarget((t) => (t === '/' ? null : t)); }}
                onDrop={(e) => { e.preventDefault(); handleDrop('/'); }}>
                {pending?.parentPath === '/' && (
                    <div style={{ paddingLeft: 8, height: ROW_H, display: 'flex', alignItems: 'center' }}>
                        {renderInlineInput(commitCreate, () => setPending(null), pending.type === 'folder' ? 'folder name' : 'file name')}
                    </div>
                )}
                {tree.map((n) => renderRow(n, 0))}
            </div>
            {ctx && createPortal(
                <div style={{ position: 'fixed', top: Math.min(ctx.y, window.innerHeight - 190), left: Math.min(ctx.x, window.innerWidth - 200), zIndex: MAX_LAYER, background: '#252526', border: '1px solid #454545', borderRadius: 4, boxShadow: '0 4px 16px rgba(0,0,0,0.5)', minWidth: 180, padding: '4px 0' }} onClick={(e) => e.stopPropagation()}>
                    {ctxItems.map((item, i) => (
                        <div key={i} onClick={() => { if (!(item as any).disabled) { item.action(); setCtx(null); } }}
                            style={{ padding: '6px 12px', cursor: (item as any).disabled ? 'not-allowed' : 'pointer', color: (item as any).disabled ? '#5a5a5a' : ((item as any).danger ? '#f87171' : VS.text), display: 'flex', alignItems: 'center', gap: 8, fontSize: 12.5 }}
                            onMouseEnter={(e) => !(item as any).disabled && (e.currentTarget.style.background = VS.selection)}
                            onMouseLeave={(e) => (e.currentTarget.style.background = 'transparent')}>
                            <item.icon size={14} /> {item.label}
                        </div>
                    ))}
                </div>, document.body)}
        </div>
    );
};
const miniBtn: React.CSSProperties = { background: 'transparent', border: 'none', color: VS.text, cursor: 'pointer', padding: 2, borderRadius: 3, display: 'flex', alignItems: 'center' };
function getDefaultContent(path: string): string {
    if (path.endsWith('.json')) return '{}\n';
    if (path.endsWith('.md')) return `# ${path.split('/').pop()}\n`;
    if (path.endsWith('.css')) return '/* styles */\n';
    if (path.endsWith('.html')) return '<!DOCTYPE html>\n<html>\n<head></head>\n<body></body>\n</html>\n';
    return '// new file\n';
}

// ════════════════════════════════════════════════════════════════════════════
// SEARCH VIEW
// ════════════════════════════════════════════════════════════════════════════
const SearchView: React.FC<{ onOpen: (p: string) => void }> = ({ onOpen }) => {
    const { sandpack } = useSandpack();
    const [q, setQ] = useState('');
    const results = useMemo(() => {
        if (!q.trim()) return [];
        const needle = q.toLowerCase();
        const out: Array<{ path: string; line: number; text: string }> = [];
        for (const [path, obj] of Object.entries(sandpack.files)) {
            if (typeof obj.code !== 'string' || obj.code.startsWith(BASE64_PREFIX)) continue;
            const lines = obj.code.split('\n');
            for (let i = 0; i < lines.length; i++) {
                if (lines[i].toLowerCase().includes(needle)) out.push({ path: path.startsWith('/') ? path : '/' + path, line: i + 1, text: lines[i].trim().slice(0, 120) });
                if (out.length >= 200) return out;
            }
        }
        return out;
    }, [q, sandpack.files]);
    return (
        <div style={{ display: 'flex', flexDirection: 'column', height: '100%', background: VS.sidebarBg }}>
            <div style={{ padding: '8px 10px', textTransform: 'uppercase', fontSize: 11, letterSpacing: '0.5px', color: '#bbbbbb', fontWeight: 600 }}>Search</div>
            <input value={q} onChange={(e) => setQ(e.target.value)} placeholder="Search files…" aria-label="Search files"
                style={{ margin: '0 10px 8px', padding: '5px 8px', background: VS.editorBg, color: '#fff', border: `1px solid ${VS.borderStrong}`, outline: 'none', borderRadius: 3, fontSize: 12 }} />
            <div style={{ flex: 1, overflow: 'auto', fontSize: 12 }}>
                {q && <div style={{ padding: '4px 10px', color: VS.textDim }}>{results.length}{results.length >= 200 ? '+' : ''} results</div>}
                {results.map((r, i) => (
                    <div key={i} onClick={() => onOpen(r.path)}
                        style={{ padding: '4px 10px', cursor: 'pointer', color: VS.text }}
                        onMouseEnter={(e) => (e.currentTarget.style.background = VS.hover)}
                        onMouseLeave={(e) => (e.currentTarget.style.background = 'transparent')}>
                        <div style={{ fontSize: 11, color: VS.textDim }}>{r.path}:{r.line}</div>
                        <div style={{ fontSize: 12, whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>{r.text}</div>
                    </div>
                ))}
            </div>
        </div>
    );
};

// ════════════════════════════════════════════════════════════════════════════
// SCM / RUN VIEWS
// ════════════════════════════════════════════════════════════════════════════
const SCMView: React.FC<{ onPush: () => void; isPushing: boolean }> = ({ onPush, isPushing }) => (
    <div style={{ display: 'flex', flexDirection: 'column', height: '100%', background: VS.sidebarBg, padding: 16 }}>
        <div style={{ textTransform: 'uppercase', fontSize: 11, letterSpacing: '0.5px', color: '#bbbbbb', fontWeight: 600, marginBottom: 12 }}>Source Control</div>
        <div style={{ color: VS.textDim, fontSize: 12, marginBottom: 16 }}>Commit & push your workspace to Daytona Cloud.</div>
        <button onClick={onPush} disabled={isPushing} style={{ padding: '8px 12px', background: VS.accent, color: '#fff', border: 'none', borderRadius: 3, cursor: isPushing ? 'wait' : 'pointer', fontWeight: 600, fontSize: 12, display: 'flex', alignItems: 'center', gap: 6, justifyContent: 'center' }}>
            {isPushing ? <Loader2 size={13} className="mlab-spin" /> : <CloudUpload size={13} />} {isPushing ? 'Pushing…' : 'Push to Cloud'}
        </button>
    </div>
);

const RunView: React.FC<{ onRun: () => void; onShowTerminal: () => void; mobileFramework?: MobileFramework }> = ({ onRun, onShowTerminal, mobileFramework }) => (
    <div style={{ display: 'flex', flexDirection: 'column', height: '100%', background: VS.sidebarBg, padding: 16 }}>
        <div style={{ textTransform: 'uppercase', fontSize: 11, letterSpacing: '0.5px', color: '#bbbbbb', fontWeight: 600, marginBottom: 12 }}>Run</div>
        <div style={{ color: VS.textDim, fontSize: 12, marginBottom: 16 }}>
            {mobileFramework === 'expo'
                ? 'Launch an Expo Tunnel in Daytona Cloud to generate a scannable Expo Go QR code.'
                : mobileFramework === 'bare-rn'
                    ? 'Bare React Native requires Android Studio or Xcode locally to compile native builds.'
                    : 'Execute your code or open the terminal to install dependencies.'}
        </div>
        <button onClick={onRun} style={{ padding: '8px 12px', background: '#94c73d', color: '#073f4e', border: 'none', borderRadius: 3, cursor: 'pointer', fontWeight: 800, fontSize: 12, display: 'flex', alignItems: 'center', gap: 6, justifyContent: 'center', marginBottom: 10 }}>
            <Play size={13} fill="#073f4e" /> {mobileFramework === 'expo' ? 'Start Expo Tunnel' : mobileFramework === 'bare-rn' ? 'Show Mobile Info' : 'Run Code'}
        </button>
        <button onClick={onShowTerminal} style={{ padding: '8px 12px', background: VS.borderStrong, color: '#fff', border: 'none', borderRadius: 3, cursor: 'pointer', fontWeight: 600, fontSize: 12, display: 'flex', alignItems: 'center', gap: 6, justifyContent: 'center' }}>
            <SquareTerminal size={13} /> Show Terminal
        </button>
    </div>
);

// ════════════════════════════════════════════════════════════════════════════
// BINARY ASSET VIEWER + EDITOR TABS + BREADCRUMBS
// ════════════════════════════════════════════════════════════════════════════
const BinaryAssetViewer: React.FC<{ path: string }> = ({ path }) => {
    const { sandpack } = useSandpack();
    const raw = sandpack.files[path]?.code || sandpack.files[path.replace(/^\/+/, '')]?.code || '';
    if (!raw.startsWith(BASE64_PREFIX)) return null;

    const b64 = raw.slice(BASE64_PREFIX.length);
    const sizeKb = Math.round((b64.length * 0.75) / 1024);
    const lower = path.toLowerCase();
    const imgMime =
        getCompressMime(lower) ||
        (lower.endsWith('.gif') ? 'image/gif' : lower.endsWith('.ico') ? 'image/x-icon' : lower.endsWith('.bmp') ? 'image/bmp' : lower.endsWith('.avif') ? 'image/avif' : null);
    const isAud = isAudioPath(lower);

    return (
        <div style={{ height: '100%', width: '100%', display: 'flex', flexDirection: 'column', alignItems: 'center', justifyContent: 'center', gap: 12, padding: 24, boxSizing: 'border-box', background: VS.editorBg, color: VS.text, overflow: 'auto' }}>
            {imgMime ? (
                <img
                    src={`data:${imgMime};base64,${b64}`}
                    alt={path}
                    style={{ maxWidth: '100%', maxHeight: '75%', objectFit: 'contain', borderRadius: 4, background: 'repeating-conic-gradient(#2d2d2d 0% 25%, #1e1e1e 0% 50%) 50% / 16px 16px' }}
                />
            ) : isAud ? (
                <audio controls src={`data:audio/${lower.endsWith('.wav') ? 'wav' : lower.endsWith('.ogg') || lower.endsWith('.opus') ? 'ogg' : 'mpeg'};base64,${b64}`} />
            ) : (
                <FileImage size={40} color="#94a3b8" />
            )}
            <div style={{ fontSize: 12, color: VS.textDim }}>
                {path.split('/').pop()} · Binary Asset ({sizeKb} KB in sandbox)
            </div>
        </div>
    );
};

const ActiveEditorSurface: React.FC<{ activeTab: string; readOnly: boolean }> = ({ activeTab, readOnly }) => {
    const { sandpack } = useSandpack();
    const code = sandpack.files[activeTab]?.code ?? sandpack.files[activeTab.replace(/^\/+/, '')]?.code ?? '';
    if (typeof code === 'string' && code.startsWith(BASE64_PREFIX)) {
        return <BinaryAssetViewer path={activeTab} />;
    }
    return <SandpackCodeEditor showTabs={false} style={{ height: '100%', width: '100%', minWidth: 0 }} readOnly={readOnly} />;
};

const EditorTabs: React.FC<{ open: string[]; active: string | null; onSelect: (p: string) => void; onClose: (p: string) => void; }> = ({ open, active, onSelect, onClose }) => {
    const activeRef = useRef<HTMLDivElement | null>(null);
    useEffect(() => { activeRef.current?.scrollIntoView?.({ block: 'nearest', inline: 'nearest' }); }, [active, open.length]);
    return (
        <div style={{ display: 'flex', background: VS.tabBg, borderBottom: `1px solid ${VS.editorBg}`, overflowX: 'auto', overflowY: 'hidden', flexShrink: 0, minHeight: 34, width: '100%', maxWidth: '100%' }}>
            {open.map((p) => {
                const name = p.split('/').pop() || p;
                const isActive = p === active;
                const { Icon, color } = getFileIcon(name);
                return (
                    <div key={p} ref={isActive ? activeRef : undefined} className="mlab-tab" title={p}
                        onClick={() => onSelect(p)}
                        onAuxClick={(e) => { if (e.button === 1) { e.preventDefault(); onClose(p); } }}
                        style={{ display: 'flex', alignItems: 'center', gap: 6, padding: '0 10px', height: 34, flexShrink: 0, background: isActive ? VS.tabActiveBg : VS.tabBg, color: isActive ? VS.textBright : VS.textDim, borderRight: `1px solid ${VS.editorBg}`, borderTop: `1px solid ${isActive ? VS.accent : 'transparent'}`, cursor: 'pointer', fontSize: 12.5, whiteSpace: 'nowrap' }}>
                        <Icon size={13} color={color} />
                        <span>{name}</span>
                        <button className="mlab-tab-close" onClick={(e) => { e.stopPropagation(); onClose(p); }} title="Close" aria-label={`Close ${name}`}
                            style={{ background: 'transparent', border: 'none', color: 'inherit', cursor: 'pointer', padding: 0, display: 'flex', opacity: isActive ? 1 : 0 }}>
                            <X size={13} />
                        </button>
                    </div>
                );
            })}
        </div>
    );
};
const Breadcrumbs: React.FC<{ path: string | null }> = ({ path }) => {
    if (!path) return <div style={{ height: 22, background: VS.editorBg }} />;
    const parts = path.split('/').filter(Boolean);
    return (
        <div style={{ height: 22, display: 'flex', alignItems: 'center', padding: '0 12px', fontSize: 11.5, color: VS.textDim, background: VS.editorBg, borderBottom: `1px solid ${VS.tabBg}`, overflow: 'hidden', flexShrink: 0, width: '100%' }}>
            {parts.map((p, i) => (
                <React.Fragment key={i}>
                    <span style={{ color: i === parts.length - 1 ? '#d4d4d4' : VS.textDim, whiteSpace: 'nowrap' }}>{p}</span>
                    {i < parts.length - 1 && <ChevronRight size={12} style={{ margin: '0 2px', flexShrink: 0 }} />}
                </React.Fragment>
            ))}
        </div>
    );
};

// ════════════════════════════════════════════════════════════════════════════
// MOBILE PREVIEW PANEL (EXPO QR CODE + BARE REACT NATIVE NOTICE)
// ════════════════════════════════════════════════════════════════════════════
interface MobilePreviewCardProps {
    framework: Exclude<MobileFramework, null>;
    readOnly: boolean;
    expoTunnelUrl: string | null;
    webPreviewUrl: string | null;
    isRunning: boolean;
    onStartExpo: () => void;
    onCopyText: (txt: string, label: string) => void;
    webIframeNode?: React.ReactNode;
}
const MobilePreviewCard: React.FC<MobilePreviewCardProps> = ({
    framework, readOnly, expoTunnelUrl, webPreviewUrl, isRunning, onStartExpo, onCopyText, webIframeNode,
}) => {
    const [viewMode, setViewMode] = useState<'qr' | 'web'>('qr');

    if (framework === 'bare-rn') {
        return (
            <div style={{ flex: 1, display: 'flex', flexDirection: 'column', alignItems: 'center', justifyContent: 'center', padding: 24, background: '#0f172a', color: '#e2e8f0', textAlign: 'center', overflow: 'auto', gap: 14 }}>
                <div style={{ width: 52, height: 52, borderRadius: 12, background: 'rgba(245, 158, 11, 0.14)', border: '1px solid rgba(245, 158, 11, 0.4)', display: 'flex', alignItems: 'center', justifyContent: 'center' }}>
                    <Smartphone size={26} color="#fbbf24" />
                </div>
                <div>
                    <div style={{ fontSize: 11, fontWeight: 700, letterSpacing: '0.08em', color: '#fbbf24', textTransform: 'uppercase' }}>
                        Bare React Native Project
                    </div>
                    <h4 style={{ margin: '4px 0 0', fontSize: 16, color: '#ffffff' }}>
                        Native Build Required (Android Studio / Xcode)
                    </h4>
                </div>
                <p style={{ margin: 0, fontSize: 12.5, color: '#94a3b8', maxWidth: 380, lineHeight: 1.55 }}>
                    {readOnly
                        ? 'Native compilation (Gradle / Xcode) is disabled in the browser sandbox. Inspect the source code in the Explorer, or clone the learner’s linked GitHub repository to build locally.'
                        : 'Bare React Native projects require Android Studio or Xcode to compile native binaries. Your source code is saved here for grading—attach your GitHub repository link if your assessor needs to build the APK/IPA locally.'}
                </p>
                <div style={{ width: '100%', maxWidth: 360, background: '#1e293b', border: '1px solid #334155', borderRadius: 6, padding: 12, textAlign: 'left', fontSize: 11.5 }}>
                    <div style={{ color: '#94a3b8', fontWeight: 600, marginBottom: 6, display: 'flex', alignItems: 'center', gap: 6 }}>
                        <TerminalIcon size={12} color="#38bdf8" /> Local Machine Commands
                    </div>
                    <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', background: '#0f172a', padding: '6px 8px', borderRadius: 4, fontFamily: 'monospace', color: '#38bdf8', marginBottom: 6 }}>
                        <span>npx react-native run-android</span>
                        <button onClick={() => onCopyText('npx react-native run-android', 'Android command')} style={miniBtn} title="Copy"><Copy size={12} /></button>
                    </div>
                    <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', background: '#0f172a', padding: '6px 8px', borderRadius: 4, fontFamily: 'monospace', color: '#38bdf8' }}>
                        <span>npx react-native run-ios</span>
                        <button onClick={() => onCopyText('npx react-native run-ios', 'iOS command')} style={miniBtn} title="Copy"><Copy size={12} /></button>
                    </div>
                </div>
            </div>
        );
    }

    // Expo Managed / Router Project
    const qrImgUrl = expoTunnelUrl
        ? `https://api.qrserver.com/v1/create-qr-code/?size=220x220&margin=10&data=${encodeURIComponent(expoTunnelUrl)}`
        : null;

    return (
        <div style={{ flex: 1, display: 'flex', flexDirection: 'column', background: '#0f172a', color: '#e2e8f0', overflow: 'hidden', minHeight: 0 }}>
            {/* Mode Switcher Bar when web preview URL is also available */}
            {webPreviewUrl && (
                <div style={{ display: 'flex', gap: 6, padding: '6px 10px', background: '#1e293b', borderBottom: '1px solid #334155', justifyContent: 'center', flexShrink: 0 }}>
                    <button
                        onClick={() => setViewMode('qr')}
                        style={{ padding: '4px 10px', borderRadius: 4, border: 'none', cursor: 'pointer', fontSize: 11.5, fontWeight: 700, background: viewMode === 'qr' ? '#94c73d' : 'transparent', color: viewMode === 'qr' ? '#073f4e' : '#cbd5e1', display: 'flex', alignItems: 'center', gap: 5 }}
                    >
                        <QrCode size={13} /> Expo Go QR
                    </button>
                    <button
                        onClick={() => setViewMode('web')}
                        style={{ padding: '4px 10px', borderRadius: 4, border: 'none', cursor: 'pointer', fontSize: 11.5, fontWeight: 700, background: viewMode === 'web' ? '#94c73d' : 'transparent', color: viewMode === 'web' ? '#073f4e' : '#cbd5e1', display: 'flex', alignItems: 'center', gap: 5 }}
                    >
                        <Monitor size={13} /> Web Preview
                    </button>
                </div>
            )}

            {viewMode === 'web' && webPreviewUrl && webIframeNode ? (
                <div style={{ flex: 1, minHeight: 0 }}>{webIframeNode}</div>
            ) : (
                <div style={{ flex: 1, display: 'flex', flexDirection: 'column', alignItems: 'center', justifyContent: 'center', padding: 24, textAlign: 'center', overflow: 'auto', gap: 14 }}>
                    <div style={{ display: 'inline-flex', alignItems: 'center', gap: 6, padding: '4px 10px', borderRadius: 999, background: 'rgba(56, 189, 248, 0.14)', border: '1px solid rgba(56, 189, 248, 0.35)', color: '#38bdf8', fontSize: 11, fontWeight: 700, letterSpacing: '0.06em', textTransform: 'uppercase' }}>
                        <Smartphone size={13} /> Expo Mobile Runtime
                    </div>

                    {qrImgUrl && expoTunnelUrl ? (
                        <>
                            <h4 style={{ margin: 0, fontSize: 16, color: '#ffffff' }}>Scan with Expo Go on Your Phone</h4>
                            <div style={{ background: '#ffffff', padding: 10, borderRadius: 10, boxShadow: '0 10px 30px rgba(0,0,0,0.45)' }}>
                                <img src={qrImgUrl} alt="Expo Go QR Code" style={{ width: 190, height: 190, display: 'block' }} />
                            </div>
                            <div style={{ display: 'flex', alignItems: 'center', gap: 6, background: '#1e293b', border: '1px solid #334155', borderRadius: 6, padding: '6px 10px', maxWidth: 360, width: '100%' }}>
                                <span style={{ flex: 1, fontFamily: 'monospace', fontSize: 11.5, color: '#94c73d', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', textAlign: 'left' }}>
                                    {expoTunnelUrl}
                                </span>
                                <button onClick={() => onCopyText(expoTunnelUrl, 'Expo URL')} style={miniBtn} title="Copy Expo URL">
                                    <Copy size={13} />
                                </button>
                                <a href={expoTunnelUrl} target="_blank" rel="noreferrer" style={{ ...miniBtn, color: '#38bdf8' }} title="Open URI">
                                    <ExternalLink size={13} />
                                </a>
                            </div>
                            <p style={{ margin: 0, fontSize: 11.5, color: '#94a3b8', maxWidth: 360, lineHeight: 1.5 }}>
                                {readOnly
                                    ? 'Scan this QR code with the Expo Go app (iOS / Android) to test the learner’s live app. Custom native modules outside Expo Go require a local dev build.'
                                    : 'Open Expo Go on your iOS or Android device and scan the QR code above. Changes pushed to Daytona will reload on your phone.'}
                            </p>
                        </>
                    ) : (
                        <>
                            <h4 style={{ margin: 0, fontSize: 16, color: '#ffffff' }}>
                                {isRunning ? 'Starting Expo Tunnel in Cloud…' : 'Ready to Launch Expo Go QR'}
                            </h4>
                            <p style={{ margin: 0, fontSize: 12.5, color: '#94a3b8', maxWidth: 370, lineHeight: 1.55 }}>
                                {readOnly
                                    ? 'Expo projects run via a Daytona Cloud tunnel so you can scan a QR code with Expo Go on your phone—or inspect the source files in the Explorer.'
                                    : 'Local browser sandboxes do not expose a LAN IP for Expo Go. Click below to boot an Expo Tunnel in Daytona Cloud and generate a scannable QR code for your phone.'}
                            </p>
                            {!readOnly && (
                                <button
                                    onClick={onStartExpo}
                                    disabled={isRunning}
                                    style={{ padding: '9px 16px', background: '#94c73d', color: '#073f4e', border: 'none', borderRadius: 6, fontWeight: 800, fontSize: 12.5, cursor: isRunning ? 'wait' : 'pointer', display: 'flex', alignItems: 'center', gap: 7 }}
                                >
                                    {isRunning ? <Loader2 size={15} className="mlab-spin" /> : <QrCode size={15} />}
                                    {isRunning ? 'Starting Expo Tunnel…' : 'Start Expo Tunnel & QR Code'}
                                </button>
                            )}
                        </>
                    )}
                </div>
            )}
        </div>
    );
};

// ════════════════════════════════════════════════════════════════════════════
// PREVIEW PANEL
// ════════════════════════════════════════════════════════════════════════════
type Device = 'fit' | 'mobile' | 'tablet' | 'desktop';
const DEVICES: Record<Exclude<Device, 'fit'>, { w: number; h: number; label: string; icon: any }> = {
    mobile: { w: 375, h: 667, label: 'Mobile', icon: Smartphone },
    tablet: { w: 768, h: 1024, label: 'Tablet', icon: Tablet },
    desktop: { w: 1280, h: 800, label: 'Desktop', icon: Monitor },
};
interface Rect { x: number; y: number; w: number; h: number; }
const FS_MIN_W = 320; const FS_MIN_H = 240;
const clampNum = (v: number, lo: number, hi: number) => Math.max(lo, Math.min(hi, v));

interface PreviewPanelProps {
    src?: string | null;
    srcDoc?: string;
    title?: string;
    reloadKey?: number;
    onRefresh?: () => void;
    onRun?: () => void;
    isRunning?: boolean;
    statusText?: string;
    onFullscreenChange?: (fs: boolean) => void;
    header?: React.ReactNode;
    mobileFramework?: MobileFramework;
    readOnly?: boolean;
    expoTunnelUrl?: string | null;
    onCopyText?: (txt: string, label: string) => void;
}
const PreviewPanel: React.FC<PreviewPanelProps> = ({
    src, srcDoc, title = 'Preview', reloadKey = 0, onRefresh, onRun, isRunning, statusText,
    onFullscreenChange, header, mobileFramework = null, readOnly = false, expoTunnelUrl = null, onCopyText,
}) => {
    const [fullscreen, setFullscreen] = useState(false);
    const [device, setDevice] = useState<Device>('fit');
    const [rotated, setRotated] = useState(false);
    const [rect, setRect] = useState<Rect | null>(null);
    const [interacting, setInteracting] = useState(false);
    const [boxEl, setBoxEl] = useState<HTMLDivElement | null>(null);
    const [box, setBox] = useState({ w: 0, h: 0 });
    const areaRef = useRef<HTMLDivElement | null>(null);
    const interaction = useRef<null | { mode: 'move' | 'resize'; dir: string; sx: number; sy: number; r0: Rect; pointerId: number }>(null);

    useEffect(() => { onFullscreenChange?.(fullscreen); }, [fullscreen, onFullscreenChange]);

    useEffect(() => {
        if (!boxEl) return;
        const measure = () => setBox({ w: boxEl.clientWidth, h: boxEl.clientHeight });
        measure();
        const ro = new ResizeObserver(measure);
        ro.observe(boxEl);
        return () => ro.disconnect();
    }, [boxEl]);

    useLayoutEffect(() => {
        if (!fullscreen || rect || !areaRef.current) return;
        const aw = areaRef.current.clientWidth; const ah = areaRef.current.clientHeight;
        const w = Math.min(1100, Math.round(aw * 0.9)); const h = Math.min(780, Math.round(ah * 0.92));
        setRect({ x: Math.round((aw - w) / 2), y: Math.round((ah - h) / 2), w, h });
    }, [fullscreen, rect]);

    useEffect(() => {
        if (!fullscreen) return;
        const onResize = () => {
            const a = areaRef.current; if (!a) return;
            setRect((r) => {
                if (!r) return r;
                const w = Math.min(r.w, a.clientWidth); const h = Math.min(r.h, a.clientHeight);
                return { w, h, x: clampNum(r.x, 0, Math.max(0, a.clientWidth - w)), y: clampNum(r.y, 0, Math.max(0, a.clientHeight - h)) };
            });
        };
        const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') setFullscreen(false); };
        window.addEventListener('resize', onResize); window.addEventListener('keydown', onKey);
        return () => { window.removeEventListener('resize', onResize); window.removeEventListener('keydown', onKey); };
    }, [fullscreen]);

    const begin = (mode: 'move' | 'resize', dir: string) => (e: React.PointerEvent<HTMLElement>) => {
        if (!rect) return;
        if (e.pointerType === 'mouse' && e.button !== 0) return;
        e.preventDefault(); e.stopPropagation();
        try { e.currentTarget.setPointerCapture(e.pointerId); } catch { }
        interaction.current = { mode, dir, sx: e.clientX, sy: e.clientY, r0: { ...rect }, pointerId: e.pointerId };
        setInteracting(true);
        document.body.style.userSelect = 'none';
    };
    const onMove = (e: React.PointerEvent<HTMLElement>) => {
        const it = interaction.current; const area = areaRef.current;
        if (!it || !area || e.pointerId !== it.pointerId) return;
        const bw = area.clientWidth; const bh = area.clientHeight;
        const dx = e.clientX - it.sx; const dy = e.clientY - it.sy;
        let { x, y, w, h } = it.r0;
        if (it.mode === 'move') {
            x = clampNum(x + dx, 0, Math.max(0, bw - w)); y = clampNum(y + dy, 0, Math.max(0, bh - h));
        } else {
            const d = it.dir;
            if (d.includes('e')) w = it.r0.w + dx;
            if (d.includes('s')) h = it.r0.h + dy;
            if (d.includes('w')) { w = it.r0.w - dx; x = it.r0.x + dx; }
            if (d.includes('n')) { h = it.r0.h - dy; y = it.r0.y + dy; }
            if (d.includes('e')) w = Math.min(w, bw - x);
            if (d.includes('s')) h = Math.min(h, bh - y);
            if (d.includes('w') && x < 0) { w += x; x = 0; }
            if (d.includes('n') && y < 0) { h += y; y = 0; }
            if (w < FS_MIN_W) { if (d.includes('w')) x -= (FS_MIN_W - w); w = FS_MIN_W; }
            if (h < FS_MIN_H) { if (d.includes('n')) y -= (FS_MIN_H - h); h = FS_MIN_H; }
        }
        setRect({ x, y, w, h });
    };
    const onEnd = (e: React.PointerEvent<HTMLElement>) => {
        const it = interaction.current; if (!it) return;
        try { e.currentTarget.releasePointerCapture(it.pointerId); } catch { }
        interaction.current = null; setInteracting(false);
        document.body.style.userSelect = '';
    };
    useEffect(() => () => { document.body.style.userSelect = ''; }, []);

    const cycleDevice = (k: Exclude<Device, 'fit'>) => { setDevice((d) => (d === k ? 'fit' : k)); setRotated(false); };

    const dims = device === 'fit' ? null : (rotated ? { w: DEVICES[device].h, h: DEVICES[device].w } : { w: DEVICES[device].w, h: DEVICES[device].h });
    const scale = dims && box.w > 0 && box.h > 0 ? Math.min(1, (box.w - 16) / dims.w, (box.h - 16) / dims.h) : 1;
    const sandboxAttr = srcDoc !== undefined && !src
        ? 'allow-scripts allow-modals allow-forms allow-popups'
        : 'allow-scripts allow-same-origin allow-modals allow-forms allow-popups';

    const iframeEl = (
        <iframe key={reloadKey} src={src || undefined} srcDoc={src ? undefined : srcDoc} title="Preview" sandbox={sandboxAttr}
            style={{ width: '100%', height: '100%', border: 'none', display: 'block', background: '#fff', pointerEvents: interacting ? 'none' : 'auto' }} />
    );

    const toolbar = (
        <div style={{ display: 'flex', alignItems: 'center', gap: 6, background: VS.editorBg, borderBottom: `1px solid ${VS.border}`, padding: '4px 8px', flexShrink: 0, height: 34, minWidth: 0, width: '100%', boxSizing: 'border-box', overflow: 'hidden' }}>
            <div onPointerDown={fullscreen ? begin('move', '') : undefined} onPointerMove={fullscreen ? onMove : undefined} onPointerUp={fullscreen ? onEnd : undefined} onPointerCancel={fullscreen ? onEnd : undefined}
                style={{ flex: 1, minWidth: 0, height: '100%', display: 'flex', alignItems: 'center', gap: 8, cursor: fullscreen ? 'move' : 'default', touchAction: 'none' }}>
                <span style={{ color: VS.text, fontSize: 12, fontWeight: 600, flexShrink: 0 }}>
                    {mobileFramework === 'expo' ? 'Expo Mobile' : mobileFramework === 'bare-rn' ? 'React Native' : title}
                </span>
                {dims && !mobileFramework && <span style={{ color: VS.textDim, fontSize: 11, whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>{dims.w}×{dims.h}{scale < 1 ? ` · ${Math.round(scale * 100)}%` : ''}</span>}
            </div>
            {fullscreen && onRun && (
                <button onClick={onRun} disabled={isRunning} title="Run Code (Ctrl+Enter)"
                    style={{ background: '#94c73d', border: 'none', color: '#073f4e', cursor: isRunning ? 'wait' : 'pointer', padding: '4px 10px', borderRadius: 3, fontSize: 11.5, fontWeight: 800, display: 'flex', alignItems: 'center', gap: 5, flexShrink: 0 }}>
                    {isRunning ? <Loader2 size={12} className="mlab-spin" /> : <Play size={12} fill="#073f4e" />}
                    {isRunning ? 'Running…' : 'Run'}
                </button>
            )}
            {fullscreen && onRun && <div style={{ width: 1, height: 16, background: VS.borderStrong, margin: '0 4px', flexShrink: 0 }} />}
            {!mobileFramework && (Object.keys(DEVICES) as Array<Exclude<Device, 'fit'>>).map((k) => {
                const D = DEVICES[k];
                const on = device === k;
                return (
                    <button key={k} title={`${D.label} (${D.w}×${D.h}) — click again to fit`} aria-label={D.label} aria-pressed={on} onClick={() => cycleDevice(k)}
                        style={{ background: on ? '#0e639c' : 'transparent', border: 'none', color: on ? '#fff' : VS.text, padding: 4, borderRadius: 3, cursor: 'pointer', display: 'flex', alignItems: 'center', flexShrink: 0 }}>
                        <D.icon size={14} />
                    </button>
                );
            })}
            {!mobileFramework && (
                <>
                    <div style={{ width: 1, height: 16, background: VS.borderStrong, margin: '0 4px', flexShrink: 0 }} />
                    <button title="Rotate" aria-label="Rotate" disabled={device === 'fit'} onClick={() => setRotated((r) => !r)} style={{ ...tbBtn, opacity: device === 'fit' ? 0.4 : 1, cursor: device === 'fit' ? 'not-allowed' : 'pointer' }}><RotateCw size={14} /></button>
                </>
            )}
            <button title="Reload" aria-label="Reload" onClick={onRefresh} style={tbBtn}><RefreshCw size={14} /></button>
            <button title={fullscreen ? 'Exit fullscreen (Esc)' : 'Fullscreen preview'} aria-label="Toggle fullscreen preview" onClick={() => setFullscreen((v) => !v)} style={tbBtn}>
                {fullscreen ? <Minimize2 size={14} /> : <Maximize2 size={14} />}
            </button>
        </div>
    );

    const iframeBox = mobileFramework ? (
        <MobilePreviewCard
            framework={mobileFramework}
            readOnly={readOnly}
            expoTunnelUrl={expoTunnelUrl}
            webPreviewUrl={src || null}
            isRunning={Boolean(isRunning)}
            onStartExpo={() => onRun?.()}
            onCopyText={(t, lbl) => onCopyText?.(t, lbl)}
            webIframeNode={src ? iframeEl : undefined}
        />
    ) : (
        <div ref={setBoxEl} style={{ flex: 1, display: 'flex', alignItems: 'center', justifyContent: 'center', background: device === 'fit' ? '#fff' : '#111', overflow: 'hidden', minHeight: 0, minWidth: 0, position: 'relative' }}>
            {(src || srcDoc) ? (
                dims ? (
                    <div style={{ width: dims.w * scale, height: dims.h * scale, flexShrink: 0, boxShadow: '0 0 0 1px #3c3c3c', overflow: 'hidden' }}>
                        <div style={{ width: dims.w, height: dims.h, transform: `scale(${scale})`, transformOrigin: '0 0' }}>{iframeEl}</div>
                    </div>
                ) : (<div style={{ width: '100%', height: '100%' }}>{iframeEl}</div>)
            ) : isRunning ? (
                <div style={{ color: '#e2e8f0', fontSize: 12.5, textAlign: 'center', padding: 16, margin: 'auto', background: VS.editorBg, width: '100%', height: '100%', display: 'flex', flexDirection: 'column', alignItems: 'center', justifyContent: 'center', gap: 10 }}>
                    <Loader2 size={28} className="mlab-spin" color="#94c73d" />
                    <div style={{ fontWeight: 600 }}>{statusText || 'Booting local runtime & dev server…'}</div>
                    <div style={{ color: VS.textDim, fontSize: 11.5 }}>Installing packages and starting preview server</div>
                </div>
            ) : (
                <div style={{ color: '#666', fontSize: 12, textAlign: 'center', padding: 16, margin: 'auto', background: VS.editorBg, width: '100%', height: '100%', display: 'flex', alignItems: 'center', justifyContent: 'center' }}>
                    <span>Preview not ready — press <b>Run Code</b>.</span>
                </div>
            )}
        </div>
    );

    if (fullscreen) {
        const dirs = ['n', 's', 'e', 'w', 'ne', 'nw', 'se', 'sw'];
        return createPortal(
            <div style={{ position: 'fixed', inset: 0, zIndex: MAX_LAYER, background: 'rgba(0,0,0,0.55)', display: 'flex', flexDirection: 'column' }}>
                {header && <div style={{ flexShrink: 0, background: VS.editorBg }}>{header}</div>}
                <div ref={areaRef} style={{ flex: 1, position: 'relative', minHeight: 0, overflow: 'hidden' }}>
                    {rect && (
                        <div style={{ position: 'absolute', left: rect.x, top: rect.y, width: rect.w, height: rect.h, background: VS.editorBg, display: 'flex', flexDirection: 'column', border: `1px solid ${VS.borderStrong}`, boxShadow: '0 24px 64px rgba(0,0,0,0.6)', boxSizing: 'border-box' }}>
                            {toolbar}{iframeBox}
                            {dirs.map((dir) => (
                                <div key={dir} onPointerDown={begin('resize', dir)} onPointerMove={onMove} onPointerUp={onEnd} onPointerCancel={onEnd} style={handleStyle(dir)} />
                            ))}
                        </div>
                    )}
                </div>
            </div>,
            document.body
        );
    }
    return (
        <div style={{ display: 'flex', flexDirection: 'column', width: '100%', height: '100%', background: VS.editorBg, minHeight: 0, minWidth: 0, overflow: 'hidden' }}>
            {toolbar}{iframeBox}
        </div>
    );
};
const tbBtn: React.CSSProperties = { background: 'transparent', border: 'none', color: VS.text, padding: 4, borderRadius: 3, cursor: 'pointer', display: 'flex', alignItems: 'center', flexShrink: 0 };
function handleStyle(dir: string): React.CSSProperties {
    const edge = 8; const corner = 16;
    const isN = dir.includes('n'), isS = dir.includes('s'), isE = dir.includes('e'), isW = dir.includes('w');
    const isCorner = dir.length === 2;
    const cursor = ((isN && isW) || (isS && isE)) ? 'nwse-resize' : ((isN && isE) || (isS && isW)) ? 'nesw-resize' : (isN || isS) ? 'ns-resize' : 'ew-resize';
    const s: React.CSSProperties = { position: 'absolute', background: 'transparent', cursor, zIndex: isCorner ? 12 : 11, touchAction: 'none' };
    if (isCorner) {
        s.width = corner; s.height = corner;
        if (isN) s.top = -corner / 2; if (isS) s.bottom = -corner / 2;
        if (isW) s.left = -corner / 2; if (isE) s.right = -corner / 2;
    } else if (isN || isS) {
        s.height = edge; s.left = corner / 2; s.right = corner / 2;
        if (isN) s.top = -edge / 2; else s.bottom = -edge / 2;
    } else {
        s.width = edge; s.top = corner / 2; s.bottom = corner / 2;
        if (isW) s.left = -edge / 2; else s.right = -edge / 2;
    }
    return s;
}

// ════════════════════════════════════════════════════════════════════════════
// STATUS BAR
// ════════════════════════════════════════════════════════════════════════════
interface StatusBarProps {
    engine: ExecutionEngine;
    mobileFramework?: MobileFramework;
    online: boolean;
    bootComplete?: boolean;
    loadingCloud?: boolean;
    saving?: boolean;
    saved?: boolean;
    dirty?: boolean;
    port?: number;
    branch?: string;
    files?: number;
    isTerminalOpen?: boolean;
    onToggleTerminal?: () => void;
}
const StatusBar: React.FC<StatusBarProps> = ({ engine, mobileFramework, online, bootComplete = true, loadingCloud, saving, saved, dirty, port, branch = 'main', files, isTerminalOpen, onToggleTerminal }) => (
    <div style={{ height: 22, background: VS.statusBg, color: '#ffffff', display: 'flex', alignItems: 'center', fontSize: 11.5, padding: '0 10px', gap: 14, flexShrink: 0, width: '100%', boxSizing: 'border-box', overflow: 'hidden', whiteSpace: 'nowrap' }}>
        <span style={{ display: 'flex', alignItems: 'center', gap: 4, flexShrink: 0 }}><GitBranch size={12} /> {branch}</span>
        <span style={{ display: 'flex', alignItems: 'center', gap: 4, opacity: 0.9, flexShrink: 0 }}>
            {mobileFramework ? <Smartphone size={12} /> : engine === 'daytona' ? <Cloud size={12} /> : <Cpu size={12} />}
            {mobileFramework === 'expo'
                ? 'Expo (Daytona Tunnel)'
                : mobileFramework === 'bare-rn'
                    ? 'Bare React Native'
                    : engine === 'daytona'
                        ? 'Daytona Cloud'
                        : engine === 'webcontainer'
                            ? 'WebContainer'
                            : 'Local Sandbox'}
        </span>
        {files != null && <span style={{ opacity: 0.9, flexShrink: 0 }}>{files} files</span>}
        <div style={{ flex: 1, minWidth: 0 }} />
        {!bootComplete && <span style={{ display: 'flex', alignItems: 'center', gap: 4, flexShrink: 0 }}><Loader2 size={11} className="mlab-spin" /> Loading project…</span>}
        {bootComplete && loadingCloud && <span style={{ display: 'flex', alignItems: 'center', gap: 4, flexShrink: 0 }}><Loader2 size={11} className="mlab-spin" /> Loading saved files…</span>}
        {bootComplete && !loadingCloud && saving && <span style={{ display: 'flex', alignItems: 'center', gap: 4, flexShrink: 0 }}><Loader2 size={11} className="mlab-spin" /> Saving…</span>}
        {bootComplete && !loadingCloud && !saving && dirty && <span style={{ opacity: 0.9, flexShrink: 0 }}>Unsaved…</span>}
        {bootComplete && !loadingCloud && !saving && !dirty && saved && <span style={{ display: 'flex', alignItems: 'center', gap: 4, flexShrink: 0 }}><CheckCircle2 size={11} /> Saved</span>}
        <span style={{ display: 'flex', alignItems: 'center', gap: 4, flexShrink: 0 }}>{online ? <Wifi size={11} /> : <WifiOff size={11} />} {online ? 'Online' : 'Offline draft'}</span>
        {port != null && !mobileFramework && <span style={{ flexShrink: 0 }}>Port {port}</span>}
        <span style={{ flexShrink: 0 }}>UTF-8</span><span style={{ flexShrink: 0 }}>LF</span>
        {onToggleTerminal && (
            <button onClick={onToggleTerminal} style={{ background: 'rgba(255,255,255,0.14)', border: 'none', color: '#fff', cursor: 'pointer', display: 'flex', alignItems: 'center', gap: 4, flexShrink: 0, padding: '1px 7px', borderRadius: 3, fontWeight: 600 }} title="Toggle Terminal (Ctrl+`)">
                <SquareTerminal size={12} /> {isTerminalOpen ? 'Hide Terminal' : 'Show Terminal'}
            </button>
        )}
    </div>
);

// ════════════════════════════════════════════════════════════════════════════
// COMMAND PALETTE
// ════════════════════════════════════════════════════════════════════════════
interface PaletteCmd { id: string; label: string; category?: string; shortcut?: string; run: () => void; }
const CommandPalette: React.FC<{ open: boolean; commands: PaletteCmd[]; onClose: () => void; }> = ({ open, commands, onClose }) => {
    const [q, setQ] = useState(''); const [idx, setIdx] = useState(0);
    const inputRef = useRef<HTMLInputElement>(null);
    const listRef = useRef<HTMLDivElement>(null);
    useEffect(() => { if (open) { setQ(''); setIdx(0); setTimeout(() => inputRef.current?.focus(), 20); } }, [open]);
    const filtered = useMemo(() => { const n = q.toLowerCase().trim(); if (!n) return commands; return commands.filter(c => c.label.toLowerCase().includes(n) || (c.category || '').toLowerCase().includes(n)); }, [q, commands]);
    useEffect(() => { (listRef.current?.children[idx] as HTMLElement | undefined)?.scrollIntoView?.({ block: 'nearest' }); }, [idx]);
    if (!open) return null;
    return createPortal(
        <div onClick={onClose} style={{ position: 'fixed', inset: 0, zIndex: MAX_LAYER, background: 'rgba(0,0,0,0.35)', display: 'flex', justifyContent: 'center', alignItems: 'flex-start', paddingTop: '10vh' }}>
            <div onClick={(e) => e.stopPropagation()} role="dialog" aria-label="Command palette" style={{ width: 'min(600px, 90vw)', background: VS.sidebarBg, border: '1px solid #454545', borderRadius: 4, boxShadow: '0 20px 60px rgba(0,0,0,0.6)', overflow: 'hidden' }}>
                <input ref={inputRef} value={q} onChange={(e) => { setQ(e.target.value); setIdx(0); }} placeholder="Type a command…"
                    onKeyDown={(e) => {
                        if (e.key === 'Escape') onClose();
                        if (e.key === 'ArrowDown') { e.preventDefault(); setIdx(i => Math.min(filtered.length - 1, i + 1)); }
                        if (e.key === 'ArrowUp') { e.preventDefault(); setIdx(i => Math.max(0, i - 1)); }
                        if (e.key === 'Enter') { const c = filtered[idx]; if (c) { onClose(); c.run(); } }
                    }}
                    style={{ width: '100%', border: 'none', outline: 'none', background: VS.borderStrong, color: VS.textBright, fontSize: 14, padding: '10px 12px', boxSizing: 'border-box' }} />
                <div ref={listRef} style={{ maxHeight: 320, overflow: 'auto' }}>
                    {filtered.length === 0 && <div style={{ padding: 16, color: '#858585', fontSize: 12 }}>No matching commands.</div>}
                    {filtered.map((c, i) => (
                        <div key={c.id} onMouseEnter={() => setIdx(i)} onClick={() => { onClose(); c.run(); }}
                            style={{ padding: '8px 12px', cursor: 'pointer', background: i === idx ? VS.selection : 'transparent', color: i === idx ? VS.textBright : VS.text, display: 'flex', justifyContent: 'space-between', fontSize: 13 }}>
                            <span>{c.category && <span style={{ color: '#858585', marginRight: 6 }}>{c.category}:</span>}{c.label}</span>
                            {c.shortcut && <span style={{ color: '#858585', fontSize: 11 }}>{c.shortcut}</span>}
                        </div>
                    ))}
                </div>
            </div>
        </div>,
        document.body
    );
};

// ════════════════════════════════════════════════════════════════════════════
// MENUBAR
// ════════════════════════════════════════════════════════════════════════════
interface MenuItem { label: string; shortcut?: string; onClick: () => void; disabled?: boolean; }
interface MenuDef { label: string; items: MenuItem[]; }
const Menubar: React.FC<{ menus: MenuDef[]; onCommandPalette: () => void; rightSlot?: React.ReactNode; }> = ({ menus, onCommandPalette, rightSlot }) => {
    const [openIdx, setOpenIdx] = useState<number | null>(null);
    useEffect(() => {
        if (openIdx === null) return;
        const close = () => setOpenIdx(null);
        const esc = (e: KeyboardEvent) => { if (e.key === 'Escape') close(); };
        window.addEventListener('click', close); window.addEventListener('keydown', esc);
        return () => { window.removeEventListener('click', close); window.removeEventListener('keydown', esc); };
    }, [openIdx]);
    return (
        <div style={{ display: 'flex', alignItems: 'center', background: VS.menubarBg, color: VS.text, padding: '0 8px', height: 30, borderBottom: `1px solid ${VS.editorBg}`, flexShrink: 0, fontSize: 12.5, width: '100%', boxSizing: 'border-box', position: 'relative', zIndex: 50 }}>
            <div style={{ display: 'flex', alignItems: 'center', gap: 2, position: 'relative', flexShrink: 0 }}>
                {menus.map((m, i) => (
                    <div key={m.label} style={{ position: 'relative' }}>
                        <button onClick={(e) => { e.stopPropagation(); setOpenIdx(openIdx === i ? null : i); }}
                            onMouseEnter={() => { if (openIdx !== null) setOpenIdx(i); }}
                            style={{ background: openIdx === i ? VS.selection : 'transparent', border: 'none', color: VS.text, padding: '4px 8px', cursor: 'pointer', fontSize: 12.5, borderRadius: 3 }}>
                            {m.label}
                        </button>
                        {openIdx === i && (
                            <div style={{ position: 'absolute', top: '100%', left: 0, marginTop: 2, background: VS.sidebarBg, border: `1px solid ${VS.borderStrong}`, borderRadius: 4, minWidth: 240, boxShadow: '0 6px 24px rgba(0,0,0,0.5)', zIndex: 100, padding: '4px 0' }}>
                                {m.items.map((it, j) => (
                                    <div key={j} onClick={() => { if (!it.disabled) { setOpenIdx(null); it.onClick(); } }}
                                        style={{ padding: '6px 16px', cursor: it.disabled ? 'not-allowed' : 'pointer', color: it.disabled ? '#5a5a5a' : VS.text, display: 'flex', justifyContent: 'space-between', gap: 24, whiteSpace: 'nowrap' }}
                                        onMouseEnter={(e) => !it.disabled && (e.currentTarget.style.background = VS.selection)}
                                        onMouseLeave={(e) => (e.currentTarget.style.background = 'transparent')}>
                                        <span>{it.label}</span>{it.shortcut && <span style={{ color: '#858585', fontSize: 11 }}>{it.shortcut}</span>}
                                    </div>
                                ))}
                            </div>
                        )}
                    </div>
                ))}
            </div>
            <div style={{ flex: 1, display: 'flex', justifyContent: 'center', minWidth: 0, padding: '0 16px' }}>
                <button onClick={onCommandPalette}
                    style={{ background: 'rgba(255,255,255,0.1)', border: '1px solid rgba(255,255,255,0.15)', color: VS.text, padding: '3px 12px', fontSize: 11.5, borderRadius: 12, cursor: 'pointer', display: 'flex', alignItems: 'center', gap: 6, width: '100%', maxWidth: 400, justifyContent: 'center', minWidth: 0 }}>
                    <Search size={11} style={{ flexShrink: 0 }} />
                    <span style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>Search commands (Ctrl+Shift+P)</span>
                </button>
            </div>
            <div style={{ display: 'flex', gap: 6, alignItems: 'center', flexShrink: 0 }}>
                {rightSlot}
            </div>
        </div>
    );
};

// ════════════════════════════════════════════════════════════════════════════
// KEYBOARD SHORTCUTS HOOK
// ════════════════════════════════════════════════════════════════════════════
interface ShortcutHandlers { onSave?: () => void; onRun?: () => void; onPush?: () => void; onPalette?: () => void; onToggleTerminal?: () => void; onToggleSidebar?: () => void; }
function useKeyboardShortcuts(targetRef: React.RefObject<HTMLElement | null>, handlers: ShortcutHandlers) {
    const h = useRef(handlers); h.current = handlers;
    useEffect(() => {
        const el = targetRef.current; if (!el) return;
        const onKey = (e: KeyboardEvent) => {
            const mod = e.ctrlKey || e.metaKey;
            if (!mod) return;
            const k = e.key.toLowerCase();
            let fn: (() => void) | undefined;
            if (k === 's' && !e.shiftKey) fn = h.current.onSave;
            else if (e.key === 'Enter') fn = h.current.onRun;
            else if (k === 'p' && e.shiftKey) fn = h.current.onPalette;
            else if (k === 'g' && e.shiftKey) fn = h.current.onPush;
            else if (e.key === '`') fn = h.current.onToggleTerminal;
            else if (k === 'b' && !e.shiftKey) fn = h.current.onToggleSidebar;
            if (fn) { e.preventDefault(); e.stopPropagation(); fn(); }
        };
        el.addEventListener('keydown', onKey, true);
        return () => el.removeEventListener('keydown', onKey, true);
    }, [targetRef]);
}

// ════════════════════════════════════════════════════════════════════════════
// ACTIVE FILE & PACKAGE INSTALL BRIDGE
// ════════════════════════════════════════════════════════════════════════════
const ActiveFileSync: React.FC<{
    path: string | null;
    installPkgRef: React.MutableRefObject<((pkgName: string) => void) | null>;
}> = ({ path, installPkgRef }) => {
    const { sandpack } = useSandpack();
    const spRef = useRef(sandpack); spRef.current = sandpack;

    useEffect(() => {
        const sp = spRef.current;
        if (path && sp.files[path] && sp.activeFile !== path) sp.setActiveFile?.(path);
    }, [path, sandpack.files, sandpack.activeFile]);

    useEffect(() => {
        installPkgRef.current = (rawPkg: string) => {
            const sp = spRef.current;
            const cleanPkg = rawPkg.trim().split(/\s+/)[0];
            if (!cleanPkg) return;
            const pkgPath = '/package.json';
            const rawJson = sp.files[pkgPath]?.code || JSON.stringify({ name: 'mlab-workspace-project', type: 'module', dependencies: {} }, null, 2);
            try {
                const parsed = JSON.parse(rawJson);
                parsed.dependencies = parsed.dependencies || {};
                const atIdx = cleanPkg.lastIndexOf('@');
                const pkgName = atIdx > 0 ? cleanPkg.slice(0, atIdx) : cleanPkg;
                const pkgVer = atIdx > 0 ? cleanPkg.slice(atIdx + 1) : '*';
                parsed.dependencies[pkgName] = pkgVer;
                const updated = JSON.stringify(parsed, null, 2);
                if (sp.addFile) sp.addFile(pkgPath, updated);
                else sp.updateFile(pkgPath, updated);
            } catch {
                /* ignore malformed package.json */
            }
        };
        return () => { installPkgRef.current = null; };
    }, [installPkgRef]);

    return null;
};

// ════════════════════════════════════════════════════════════════════════════
// WEBCONTAINER SYNC BRIDGE
// ════════════════════════════════════════════════════════════════════════════
const WebContainerSyncBridge: React.FC<{ wcInstance: WebContainer | null; blockId: string; readOnly: boolean; canonicalKeysRef: React.MutableRefObject<Set<string>>; onSensitiveFileDetected?: (path: string, content: string) => void; }> = ({ wcInstance, blockId, readOnly, canonicalKeysRef, onSensitiveFileDetected }) => {
    const { sandpack } = useSandpack();
    const spRef = useRef(sandpack); spRef.current = sandpack;
    const sensitiveRef = useRef(onSensitiveFileDetected); sensitiveRef.current = onSensitiveFileDetected;
    const lastCodeRef = useRef<Record<string, string>>({});
    const writingCount = useRef(0);
    if (Object.keys(lastCodeRef.current).length === 0) Object.entries(sandpack.files).forEach(([p, f]) => { lastCodeRef.current[p] = f.code; });

    // sandpack → WebContainer
    useEffect(() => {
        if (!wcInstance || readOnly) return;
        const tid = setTimeout(() => {
            const WORK_DIR = `/${blockId}`;
            const beginWrite = () => { writingCount.current++; };
            const endWrite = () => { writingCount.current = Math.max(0, writingCount.current - 1); };
            Object.entries(sandpack.files).forEach(([path, fileObj]) => {
                const code = fileObj.code;
                if (code !== undefined && lastCodeRef.current[path] !== code) {
                    lastCodeRef.current[path] = code;
                    let outCode: string | Uint8Array = code;
                    if (typeof code === 'string') {
                        if (code.startsWith(BASE64_PREFIX)) outCode = decodeBase64ToBytes(code.substring(BASE64_PREFIX.length));
                        else outCode = makeWellFormed(code);
                    }
                    const full = `${WORK_DIR}${path.startsWith('/') ? path : `/${path}`}`;
                    const rel = path.split('/').filter(Boolean);
                    beginWrite();
                    if (rel.length > 1) {
                        wcInstance.fs.mkdir(`${WORK_DIR}/` + rel.slice(0, -1).join('/'), { recursive: true })
                            .then(() => wcInstance.fs.writeFile(full, outCode))
                            .catch(() => wcInstance.fs.writeFile(full, outCode).catch(() => { }))
                            .finally(endWrite);
                    } else wcInstance.fs.writeFile(full, outCode).catch(() => { }).finally(endWrite);
                }
            });
            Object.keys(lastCodeRef.current).forEach((path) => {
                if (sandpack.files[path] === undefined) {
                    delete lastCodeRef.current[path];
                    const full = `${WORK_DIR}${path.startsWith('/') ? path : `/${path}`}`;
                    wcInstance.fs.rm(full, { force: true }).catch(() => { });
                }
            });
        }, 500);
        return () => clearTimeout(tid);
    }, [sandpack.files, wcInstance, blockId, readOnly]);

    // WebContainer → sandpack (npm install, generated files, etc.)
    useEffect(() => {
        if (!wcInstance || readOnly) return;
        let mounted = true; let inFlight = false; let intervalId: any = null; let debounce: any = null; let watcher: any = null;
        const walk = async (dir: string, rel: string, acc: Record<string, string>, seen: Set<string>) => {
            let entries: any[]; try { entries = await wcInstance.fs.readdir(dir, { withFileTypes: true } as any); } catch { return; }
            for (const e of entries) {
                const name = typeof e === 'string' ? e : e.name;
                const isDir = typeof e === 'string' ? false : e.isDirectory?.();
                const rp = `${rel}/${name}`;
                if (shouldIgnorePath(rp)) continue;
                seen.add(rp);
                if (isDir) await walk(`${dir}/${name}`, rp, acc, seen);
                else {
                    const isBin = BINARY_EXTS.some(x => name.toLowerCase().endsWith(x));
                    try {
                        if (isBin) {
                            const buf = await wcInstance.fs.readFile(`${dir}/${name}`);
                            if (buf.length > MAX_BINARY_BYTES) continue;
                            acc[rp] = `${BASE64_PREFIX}${bytesToBase64(buf)}`;
                        } else {
                            const txt = await wcInstance.fs.readFile(`${dir}/${name}`, 'utf-8');
                            if (txt.length > MAX_TEXT_BYTES) continue;
                            acc[rp] = txt;
                        }
                    } catch { }
                }
            }
        };
        const sync = async () => {
            if (writingCount.current > 0 || inFlight || !mounted) return;
            inFlight = true;
            try {
                const sp = spRef.current;
                const disk: Record<string, string> = {}; const seen = new Set<string>();
                await walk(`/${blockId}`, '', disk, seen);
                for (const [rp, c] of Object.entries(disk)) {
                    if (!mounted) break;
                    const cur = sp.files[rp]?.code;
                    if (c !== cur && c !== lastCodeRef.current[rp]) {
                        lastCodeRef.current[rp] = c; canonicalKeysRef.current.add(rp);
                        if (isSensitivePath(rp)) sensitiveRef.current?.(rp, c);
                        if (sp.files[rp] !== undefined) sp.updateFile(rp, c);
                        else sp.addFile?.(rp, c);
                    }
                }
                for (const spPath of Object.keys(sp.files)) {
                    const cp = spPath.startsWith('/') ? spPath : `/${spPath}`;
                    if (!seen.has(cp) && !shouldIgnorePath(cp)) {
                        delete lastCodeRef.current[cp]; canonicalKeysRef.current.delete(cp);
                        sp.deleteFile?.(cp);
                    }
                }
            } catch { }
            inFlight = false;
        };
        const setup = async () => {
            try {
                const w = (wcInstance.fs as any).watch?.(`/${blockId}`, { recursive: true }, () => { if (debounce) clearTimeout(debounce); debounce = setTimeout(sync, 400); });
                if (w && typeof w.close === 'function') watcher = w;
                else throw new Error('no watch');
            } catch { intervalId = setInterval(sync, 2500); }
        };
        setup();
        return () => { mounted = false; if (intervalId) clearInterval(intervalId); if (debounce) clearTimeout(debounce); if (watcher?.close) try { watcher.close(); } catch { } };
    }, [wcInstance, blockId, canonicalKeysRef, readOnly]);
    return null;
};

// ════════════════════════════════════════════════════════════════════════════
// STATE HARVESTER
// ════════════════════════════════════════════════════════════════════════════
const StateHarvester: React.FC<{
    readOnly: boolean;
    onChange: (a: { snapshot: string; dependencies: Record<string, string>; immediate: boolean }) => void;
    onLiveFiles?: (f: Record<string, string>) => void;
    envConsentRef: React.MutableRefObject<Record<string, 'saved' | 'local'>>;
}> = ({ readOnly, onChange, onLiveFiles, envConsentRef }) => {
    const { sandpack } = useSandpack();
    const spRef = useRef(sandpack); spRef.current = sandpack;
    const onChangeRef = useRef(onChange); onChangeRef.current = onChange;
    const onLiveRef = useRef(onLiveFiles); onLiveRef.current = onLiveFiles;
    const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
    const baselineRef = useRef<Record<string, string> | null>(null);
    const touchedRef = useRef(false);

    const collect = useCallback((): Record<string, string> => {
        const cur: Record<string, string> = {};
        for (const [p, f] of Object.entries(spRef.current.files)) {
            const cp = p.startsWith('/') ? p : `/${p}`;
            if (f && !f.hidden && typeof f.code === 'string') cur[cp] = f.code;
        }
        return cur;
    }, []);

    const harvest = useCallback(() => {
        const cur = collect();
        onLiveRef.current?.(cur);
        let deps = {}; try { if (cur['/package.json']) deps = JSON.parse(cur['/package.json']).dependencies || {}; } catch { }
        const snapshot = createSafeSnapshot(cur, envConsentRef.current);
        onChangeRef.current({ snapshot, dependencies: deps, immediate: false });
    }, [collect, envConsentRef]);

    useEffect(() => {
        if (readOnly) return;
        const cur = collect();
        if (baselineRef.current === null) { baselineRef.current = cur; return; }
        if (!touchedRef.current) {
            const base = baselineRef.current;
            const keys = new Set([...Object.keys(base), ...Object.keys(cur)]);
            let same = true;
            for (const k of keys) { if (base[k] !== cur[k]) { same = false; break; } }
            if (same) return;
            touchedRef.current = true;
        }
        if (timer.current) clearTimeout(timer.current);
        timer.current = setTimeout(harvest, 250);
        return () => { if (timer.current) clearTimeout(timer.current); };
    }, [sandpack.files, readOnly, collect, harvest]);

    return null;
};

let globalNpmMutex: Promise<void> = Promise.resolve();

const yieldToMain = () =>
    new Promise<void>((resolve) => {
        if (typeof requestAnimationFrame !== 'undefined') {
            requestAnimationFrame(() => setTimeout(resolve, 0));
        } else {
            setTimeout(resolve, 0);
        }
    });

// ════════════════════════════════════════════════════════════════════════════
// MAIN COMPONENT
// ════════════════════════════════════════════════════════════════════════════
export const CodeSandboxPlayer: React.FC<CodeSandboxPlayerProps> = ({
    block, learnerAns, onChange, readOnly = false, portalTarget, submissionId, height = 750,
}) => {
    const toast = useToast();
    const [isMaximized, setIsMaximized] = useState(false);
    const [previewFullscreen, setPreviewFullscreen] = useState(false);
    const [pendingZipFile, setPendingZipFile] = useState<Blob | null>(null);
    const [importingStatus, setImportingStatus] = useState<string | null>(null);
    const onChangeRef = useRef(onChange);
    const blockRef = useRef(block); blockRef.current = block;

    const [showGithubModal, setShowGithubModal] = useState(false);
    const [githubUrl, setGithubUrl] = useState('');
    const [isFetchingGithub, setIsFetchingGithub] = useState(false);

    const [isOnline, setIsOnline] = useState<boolean>(() => (typeof navigator !== 'undefined' ? navigator.onLine : true));
    const [isPushingDaytona, setIsPushingDaytona] = useState(false);
    const [queuedDaytonaPush, setQueuedDaytonaPush] = useState(false);
    const [cloudPreview, setCloudPreview] = useState<{ url: string; token?: string } | null>(null);
    const [expoTunnelUrl, setExpoTunnelUrl] = useState<string | null>(null);
    const [localHtmlSrcDoc, setLocalHtmlSrcDoc] = useState<string>('');
    const [forceDaytonaFallback, setForceDaytonaFallback] = useState(false);
    const [loadingCloudSnapshot, setLoadingCloudSnapshot] = useState(false);

    // Shell state
    const [activeView, setActiveView] = useState<ActivityView>('explorer');
    const [openTabs, setOpenTabs] = useState<string[]>([]);
    const [activeTab, setActiveTab] = useState<string | null>(null);
    const openTabsRef = useRef<string[]>([]); openTabsRef.current = openTabs;
    const [cmdOpen, setCmdOpen] = useState(false);
    const [saving, setSaving] = useState(false);
    const [justSaved, setJustSaved] = useState(false);
    const [dirty, setDirty] = useState(false);
    const [isTerminalOpen, setIsTerminalOpen] = useState(true);

    const [pendingEnvQueue, setPendingEnvQueue] = useState<Array<{ path: string; content: string }>>([]);
    const envConsentRef = useRef<Record<string, 'saved' | 'local'>>({});
    const installPkgRef = useRef<((pkgName: string) => void) | null>(null);
    const hasLocalEditsRef = useRef<boolean>(false);
    const hydratedStoragePathRef = useRef<string>('');
    const previewUrlRef = useRef('');

    useEffect(() => { onChangeRef.current = onChange; }, [onChange]);
    const safeBlockId = useMemo(() => sanitizeBlockId(block?.id), [block?.id]);
    const resolvedSubmissionId = useMemo(() => {
        if (submissionId) return submissionId;
        if (typeof window === 'undefined') return '';
        return new URLSearchParams(window.location.search).get('submissionId') || '';
    }, [submissionId]);

    const assignedPort = useMemo(() => {
        let h = 0; const s = safeBlockId;
        for (let i = 0; i < s.length; i++) h = s.charCodeAt(i) + ((h << 5) - h);
        return 5000 + (Math.abs(h) % 1000);
    }, [safeBlockId]);

    const starterKey = useMemo(() => {
        const f = block?.initialFiles || {};
        const keys = Object.keys(f);
        const total = keys.reduce((n, k) => n + (f[k]?.length || 0), 0);
        return `${keys.length}:${total}`;
    }, [block?.initialFiles]);

    const notify = useCallback((type: 'error' | 'info', message: string) => {
        (toast as any)?.[type]?.(message);
    }, [toast]);

    const copyToClipboard = useCallback((text: string, label: string) => {
        navigator.clipboard?.writeText(text).then(
            () => toast?.success(`Copied ${label}!`),
            () => toast?.info(text)
        );
    }, [toast]);

    const queueEnvConsent = useCallback((path: string, content: string) => {
        const cp = path.startsWith('/') ? path : `/${path}`;
        if (!isSensitivePath(cp)) return;
        if (envConsentRef.current[cp]) return;
        let stored: 'saved' | 'local' | null = null;
        try { stored = localStorage.getItem(envConsentKey(safeBlockId, cp)) as 'saved' | 'local' | null; } catch { }
        if (stored === 'saved' || stored === 'local') { envConsentRef.current[cp] = stored; return; }
        setPendingEnvQueue(prev => prev.some(i => i.path === cp) ? prev : [...prev, { path: cp, content }]);
    }, [safeBlockId]);

    const resolveEnvConsent = useCallback((choice: 'saved' | 'local') => {
        if (pendingEnvQueue.length === 0) return;
        const { path, content } = pendingEnvQueue[0];
        envConsentRef.current[path] = choice;
        try {
            localStorage.setItem(envConsentKey(safeBlockId, path), choice);
            if (choice === 'local') localStorage.setItem(envContentKey(safeBlockId, path), content);
            else localStorage.removeItem(envContentKey(safeBlockId, path));
        } catch { }
        setPendingEnvQueue(prev => prev.slice(1));
        flushSaveRef.current(true);
    }, [pendingEnvQueue, safeBlockId]);

    const initialBootData = useMemo(() => {
        const parsedFiles = parseAndRepairLearnerSnapshot(learnerAns?.snapshot || learnerAns, block?.template);
        const hasInlineSnapshot = Boolean(parsedFiles && Object.keys(parsedFiles).length > 0 && !learnerAns?.storagePath);
        const raw = hasInlineSnapshot ? parsedFiles! : { ...(block?.initialFiles || {}) };
        const filesToLoad = sanitizeProjectFiles(raw);
        const localEnv = loadLocalOnlyEnvFiles(safeBlockId);
        Object.entries(localEnv).forEach(([p, c]) => { filesToLoad[p] = c; envConsentRef.current[p] = 'local'; });
        const tpl = getEffectiveTemplate(filesToLoad, block?.template);
        return {
            files: processProjectData(filesToLoad, assignedPort, tpl, safeBlockId),
            template: tpl,
            hasSnapshot: hasInlineSnapshot,
        };
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [safeBlockId]);

    const [lockedFiles, setLockedFiles] = useState(() => initialBootData.files);
    const lockedFilesRef = useRef(lockedFiles);
    useEffect(() => { lockedFilesRef.current = lockedFiles; }, [lockedFiles]);

    const [bootComplete, setBootComplete] = useState<boolean>(() => {
        if (learnerAns?.storagePath) return false;
        const hasInlineStarter = Boolean(block?.initialFiles && Object.keys(block.initialFiles).length > 0);
        if (block?.initialFilesStoragePath && !hasInlineStarter && !initialBootData.hasSnapshot) return false;
        return true;
    });

    const [template, setTemplate] = useState<any>(() => initialBootData.template);
    const latestFrontendFilesRef = useRef<Record<string, string>>(initialBootData.files);
    const hadInitialSnapshotRef = useRef<boolean>(initialBootData.hasSnapshot);
    const [runId, setRunId] = useState(Date.now().toString());

    const mobileFramework: MobileFramework = useMemo(
        () => detectMobileFramework(lockedFiles, block?.template || template),
        [lockedFiles, block?.template, template]
    );

    const executionEngine: ExecutionEngine = useMemo(() => {
        if (mobileFramework === 'expo' || mobileFramework === 'bare-rn') return 'daytona';
        const rawTpl = String(block?.template || template || '').toLowerCase();
        if (forceDaytonaFallback) return 'daytona';
        if (['node', 'python', 'sql'].includes(rawTpl)) return 'daytona';
        const isReact = rawTpl.includes('react') || Object.keys(lockedFiles).some(p => /\.(jsx|tsx)$/i.test(p));
        if (isReact) return (typeof window !== 'undefined' && Boolean((window as any).crossOriginIsolated)) ? 'webcontainer' : 'daytona';
        return 'local-browser';
    }, [mobileFramework, block?.template, template, lockedFiles, forceDaytonaFallback]);

    const canonicalKeysRef = useRef<Set<string>>(new Set(Object.keys(initialBootData.files).map(p => p.startsWith('/') ? p : '/' + p)));

    const saveDebounceRef = useRef<ReturnType<typeof setTimeout> | null>(null);
    const lastSavedSnapshotRef = useRef<string>(
        initialBootData.hasSnapshot ? createSafeSnapshot(initialBootData.files, envConsentRef.current) : ''
    );
    const warnedDroppedFilesRef = useRef<Set<string>>(new Set());

    // 1. Recover unflushed offline draft from IndexedDB once on mount
    useEffect(() => {
        let mounted = true;
        loadOfflineDraft(`web_sandbox_${safeBlockId}`).then((cached) => {
            if (!mounted || !cached || !cached.dirty || !cached.files || Object.keys(cached.files).length === 0) return;
            const remoteMs = learnerAns?.lastSavedAt ? new Date(learnerAns.lastSavedAt).getTime() : 0;
            const localMs = cached.updatedAt ? new Date(cached.updatedAt).getTime() : 0;
            if (localMs > remoteMs && !hasLocalEditsRef.current) {
                const sanitized = sanitizeProjectFiles(cached.files);
                const tpl = getEffectiveTemplate(sanitized, block?.template);
                const processed = processProjectData(sanitized, assignedPort, tpl, safeBlockId);
                setLockedFiles(processed);
                setTemplate(resolveSandpackTemplate(tpl));
                latestFrontendFilesRef.current = processed;
                canonicalKeysRef.current = new Set(Object.keys(processed).map(p => p.startsWith('/') ? p : '/' + p));
                hadInitialSnapshotRef.current = true;
                hasLocalEditsRef.current = true;
                setOpenTabs([]);
                setActiveTab(null);
                setRunId(Date.now().toString());
                setBootComplete(true);
                setLoadingCloudSnapshot(false);
                setTimeout(() => flushSaveRef.current(true), 500);
            }
        });
        return () => { mounted = false; };
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [safeBlockId]);

    // 2. Hydrate from learnerAns.storagePath / inline learnerAns.snapshot / starter code
    useEffect(() => {
        let cancelled = false;

        const loadProject = async () => {
            try {
                if (hasLocalEditsRef.current) return;

                const blk = blockRef.current;
                const learnerStoragePath = learnerAns?.storagePath || '';
                const needsStorageFetch = Boolean(learnerStoragePath && hydratedStoragePathRef.current !== learnerStoragePath);

                if (hadInitialSnapshotRef.current && !needsStorageFetch) return;

                setLoadingCloudSnapshot(true);

                let rawFilesToLoad: Record<string, string> = {};
                let isLearnerAnswer = false;

                // Priority 1: Offloaded learner snapshot in Firebase Storage
                if (needsStorageFetch) {
                    try {
                        const fetchedRaw = await measurePerformance(
                            'learner_snapshot_storage_fetch',
                            async () => {
                                const storage = getStorage();
                                const jsonRef = fbStorageRef(storage, learnerStoragePath);
                                const buffer = await getBytes(jsonRef);
                                return new TextDecoder().decode(buffer);
                            },
                            { storagePath: learnerStoragePath, blockId: safeBlockId }
                        );
                        const parsedOffloaded = parseAndRepairLearnerSnapshot(fetchedRaw, blk?.template);
                        if (parsedOffloaded && Object.keys(parsedOffloaded).length > 0) {
                            rawFilesToLoad = parsedOffloaded;
                            isLearnerAnswer = true;
                            hydratedStoragePathRef.current = learnerStoragePath;
                        }
                    } catch (err: any) {
                        reportSandboxCrash('LearnerSnapshotFetchError', err.message || 'Failed to fetch learner snapshot from Storage', err.stack, { storagePath: learnerStoragePath });
                    }
                }

                // Priority 2: Inline learner snapshot in Firestore
                if (!isLearnerAnswer) {
                    const parsedInline = parseAndRepairLearnerSnapshot(learnerAns?.snapshot || learnerAns, blk?.template);
                    if (parsedInline && Object.keys(parsedInline).length > 0) {
                        rawFilesToLoad = parsedInline;
                        isLearnerAnswer = true;
                    }
                }

                // Priority 3: Starter files (inline or offloaded)
                if (!isLearnerAnswer) {
                    rawFilesToLoad = { ...(blk?.initialFiles || {}) };
                    if (Object.keys(rawFilesToLoad).length === 0 && blk?.initialFilesStoragePath) {
                        try {
                            rawFilesToLoad = await measurePerformance(
                                'starter_code_storage_fetch',
                                async () => {
                                    const storage = getStorage();
                                    const jsonRef = fbStorageRef(storage, blk.initialFilesStoragePath!);
                                    const buffer = await getBytes(jsonRef);
                                    const jsonStr = new TextDecoder().decode(buffer);
                                    return JSON.parse(jsonStr);
                                },
                                { storagePath: blk.initialFilesStoragePath || '', blockId: safeBlockId }
                            );
                        } catch (err: any) {
                            reportSandboxCrash('StarterCodeFetchError', err.message || 'Failed to fetch offloaded starter code', err.stack, { storagePath: blk.initialFilesStoragePath });
                        }
                    }
                }

                if (cancelled || hasLocalEditsRef.current) return;
                if (Object.keys(rawFilesToLoad).length === 0) return;

                const filesToLoad = sanitizeProjectFiles(rawFilesToLoad);
                const localEnvFiles = loadLocalOnlyEnvFiles(safeBlockId);
                Object.entries(localEnvFiles).forEach(([path, content]) => {
                    filesToLoad[path] = content;
                    envConsentRef.current[path] = 'local';
                });

                const tpl = getEffectiveTemplate(filesToLoad, blk?.template);
                const processed = processProjectData(filesToLoad, assignedPort, tpl, safeBlockId);
                const processedSerialized = createSafeSnapshot(processed, envConsentRef.current);

                if (processedSerialized === createSafeSnapshot(latestFrontendFilesRef.current, envConsentRef.current)) {
                    if (isLearnerAnswer) {
                        hadInitialSnapshotRef.current = true;
                        lastSavedSnapshotRef.current = processedSerialized;
                    }
                    return;
                }

                setLockedFiles(processed);
                setTemplate(resolveSandpackTemplate(tpl));
                canonicalKeysRef.current = new Set(Object.keys(processed).map(p => p.startsWith('/') ? p : '/' + p));
                latestFrontendFilesRef.current = processed;
                if (isLearnerAnswer) {
                    hadInitialSnapshotRef.current = true;
                    lastSavedSnapshotRef.current = processedSerialized;
                }
                setOpenTabs([]);
                setActiveTab(null);
                setRunId(Date.now().toString());
            } finally {
                if (!cancelled) {
                    setLoadingCloudSnapshot(false);
                    setBootComplete(true);
                }
            }
        };

        loadProject();
        return () => { cancelled = true; };
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [learnerAns?.storagePath, starterKey, block?.initialFilesStoragePath, block?.template, assignedPort, safeBlockId]);

    useEffect(() => {
        if (executionEngine === 'local-browser') {
            setLocalHtmlSrcDoc(buildLocalHtmlBundle(latestFrontendFilesRef.current, safeBlockId));
        }
    }, [executionEngine, lockedFiles, safeBlockId]);

    useEffect(() => {
        if (openTabs.length > 0) return;
        const files = Object.keys(latestFrontendFilesRef.current);
        if (files.length === 0) return;
        const preferred = ['/app/index.tsx', '/app/_layout.tsx', '/App.tsx', '/App.js', '/src/App.tsx', '/src/App.jsx', '/src/App.js', '/index.html', '/index.js', '/src/main.tsx'];
        const first = preferred.find(p => files.includes(p)) || files[0];
        setOpenTabs([first]); setActiveTab(first);
    }, [lockedFiles, openTabs.length]);

    const [previewUrl, setPreviewUrl] = useState<string>('');
    useEffect(() => { previewUrlRef.current = previewUrl; }, [previewUrl]);
    const [wcInstance, setWcInstance] = useState<WebContainer | null>(null);
    const [statusText, setStatusText] = useState('Ready');
    const [wcReady, setWcReady] = useState(false);
    const [iframeKey, setIframeKey] = useState(0);
    const [bootFailed, setBootFailed] = useState(false);
    const [isStartingServer, setIsStartingServer] = useState(false);
    const previewOriginRef = useRef<string>('');
    const wcInstanceRef = useRef<WebContainer | null>(null);

    const [activeTerminalTab, setActiveTerminalTab] = useState<'logs' | 'shell'>('shell');
    const debugTerminalRef = useRef<HTMLDivElement>(null);
    const shellTerminalRef = useRef<HTMLDivElement>(null);
    const debugXtermRef = useRef<Terminal | null>(null);
    const shellXtermRef = useRef<Terminal | null>(null);
    const debugFitRef = useRef<FitAddon | null>(null);
    const shellFitRef = useRef<FitAddon | null>(null);
    const devProcessRef = useRef<WebContainerProcess | null>(null);
    const shellProcessRef = useRef<WebContainerProcess | null>(null);
    const shellWriterRef = useRef<WritableStreamDefaultWriter<string> | null>(null);
    const resizeObserverRef = useRef<ResizeObserver | null>(null);
    const shellResizeObserverRef = useRef<ResizeObserver | null>(null);

    const flushSave = useCallback((isImmediate = false) => {
        if (!hasLocalEditsRef.current && !hadInitialSnapshotRef.current) return;
        if (loadingCloudSnapshot) return;

        const filtered: Record<string, string> = {};
        for (const [p, c] of Object.entries(latestFrontendFilesRef.current)) {
            filtered[p] = c;
            if (isSensitivePath(p) && envConsentRef.current[p] === 'local') try { localStorage.setItem(envContentKey(safeBlockId, p), c); } catch { }
        }
        if (Object.keys(filtered).length === 0) return;
        if (!readOnly) {
            saveOfflineDraft(`web_sandbox_${safeBlockId}`, { files: filtered, dirty: !navigator.onLine, updatedAt: new Date().toISOString() });
        }
        if (!onChangeRef.current || readOnly) return;

        const serialized = createSafeSnapshot(filtered, envConsentRef.current, (path) => {
            if (!warnedDroppedFilesRef.current.has(path)) {
                warnedDroppedFilesRef.current.add(path);
                toast?.error(`"${path}" exceeds the maximum assessment file size and was omitted from cloud save.`);
            }
        });
        const unchanged = !isImmediate && serialized === lastSavedSnapshotRef.current;
        if (unchanged) {
            setDirty(false);
            setSaving(false);
            return;
        }
        let deps = {}; try { if (filtered['/package.json']) deps = JSON.parse(filtered['/package.json']).dependencies || {}; } catch { }
        const pending = serialized;

        measurePerformance('ide_autosave_commit', async () => {
            const r = onChangeRef.current!({ snapshot: serialized, dependencies: deps, immediate: isImmediate });
            if (r && typeof (r as any).then === 'function') await (r as Promise<void>);
        }, { blockId: safeBlockId, fileCount: String(Object.keys(filtered).length) })
            .then(() => {
                lastSavedSnapshotRef.current = pending;
                hadInitialSnapshotRef.current = true;
                setSaving(false);
                setDirty(false);
                setJustSaved(true);
                saveOfflineDraft(`web_sandbox_${safeBlockId}`, { files: filtered, dirty: false, updatedAt: new Date().toISOString() });
            })
            .catch((err: any) => {
                setSaving(false);
                reportSandboxCrash('AutoSaveError', err.message || 'Firestore auto-save rejected', err.stack, { blockId: block?.id });
            });
    }, [block?.id, safeBlockId, readOnly, toast, loadingCloudSnapshot]);
    const flushSaveRef = useRef(flushSave);
    useEffect(() => { flushSaveRef.current = flushSave; }, [flushSave]);

    const scheduleSave = useCallback(() => {
        if (saveDebounceRef.current) clearTimeout(saveDebounceRef.current);
        saveDebounceRef.current = setTimeout(() => {
            flushSaveRef.current(false);
            saveDebounceRef.current = null;
        }, 400);
    }, []);

    const handleLiveFilesUpdate = useCallback((liveFiles: Record<string, string>) => {
        if (executionEngine === 'local-browser') setLocalHtmlSrcDoc(buildLocalHtmlBundle(liveFiles, safeBlockId));
    }, [executionEngine, safeBlockId]);

    const handleFilesChange = useCallback((answer: { snapshot: string }) => {
        if (readOnly || loadingCloudSnapshot) return;
        const files = safeParseSnapshot(answer.snapshot);
        if (!files || Object.keys(files).length === 0) return;

        const prevSerialized = createSafeSnapshot(latestFrontendFilesRef.current, envConsentRef.current);
        latestFrontendFilesRef.current = files;

        saveOfflineDraft(`web_sandbox_${safeBlockId}`, {
            files,
            dirty: true,
            updatedAt: new Date().toISOString(),
        });

        const differsFromPrev = answer.snapshot !== prevSerialized;
        const differsFromLastSaved = answer.snapshot !== lastSavedSnapshotRef.current;

        if (differsFromPrev && differsFromLastSaved) {
            hasLocalEditsRef.current = true;
            setDirty(true);
            setSaving(true);
            scheduleSave();
        }
    }, [scheduleSave, readOnly, safeBlockId, loadingCloudSnapshot]);

    const handleFileOpsNotify = useCallback((op: 'add' | 'remove' | 'rename', path: string, oldPath?: string) => {
        hasLocalEditsRef.current = true;
        setDirty(true);
        if (op === 'add') canonicalKeysRef.current.add(path);
        else if (op === 'remove') canonicalKeysRef.current.delete(path);
        else if (op === 'rename' && oldPath) { canonicalKeysRef.current.delete(oldPath); canonicalKeysRef.current.add(path); }
    }, []);

    const pushToDaytona = useCallback(async () => {
        if (!bootComplete || readOnly || isPushingDaytona) return;

        if (mobileFramework === 'bare-rn') {
            setIsTerminalOpen(true);
            setActiveTerminalTab('logs');
            debugXtermRef.current?.writeln('\r\n\x1b[1;33m>> Bare React Native detected: Native Android/iOS compilation is disabled in the browser sandbox.\x1b[0m');
            debugXtermRef.current?.writeln('\x1b[0;37m>> Your code is auto-saved to the cloud. Clone the GitHub repository to run `npx react-native run-android` or `run-ios` locally.\x1b[0m');
            toast?.info('Bare React Native cannot be compiled in the cloud sandbox — source code is saved for review.');
            return;
        }

        if (!navigator.onLine) {
            setQueuedDaytonaPush(true);
            debugXtermRef.current?.writeln('\r\n\x1b[1;33m>> Offline: Push queued. Will retry when back online.\x1b[0m');
            toast?.info('Offline: Push queued.');
            return;
        }
        if (!resolvedSubmissionId) {
            debugXtermRef.current?.writeln('\r\n\x1b[1;33m>> Preview Mode: Daytona needs an active submission.\x1b[0m');
            toast?.info('Preview Mode: open as an enrolled learner to run on Daytona.');
            return;
        }

        const missingAssets = findMissingAssets(latestFrontendFilesRef.current);
        if (missingAssets.length > 0) {
            debugXtermRef.current?.writeln(`\r\n\x1b[1;33m>> Warning: Missing referenced assets: ${missingAssets.slice(0, 4).join(', ')}\x1b[0m`);
        }

        setIsPushingDaytona(true); setQueuedDaytonaPush(false);
        setIsTerminalOpen(true);
        setActiveTerminalTab('logs');
        debugXtermRef.current?.writeln(
            mobileFramework === 'expo'
                ? '\r\n\x1b[1;36m>> Syncing Expo project to Daytona Cloud & starting Expo Tunnel...\x1b[0m'
                : '\r\n\x1b[1;36m>> Syncing workspace to Daytona Cloud Sandbox...\x1b[0m'
        );

        const clean: Record<string, string> = {};
        const binaryRefs: Record<string, string> = {};
        const storage = getStorage();

        for (const [k, v] of Object.entries(latestFrontendFilesRef.current)) {
            if (shouldIgnorePath(k) || typeof v !== 'string') continue;
            const normKey = k.startsWith('/') ? k : `/${k}`;
            if (v.startsWith(BASE64_PREFIX)) {
                try {
                    const storagePath = `sandbox_push/${resolvedSubmissionId}/${safeBlockId}${normKey}`;
                    await uploadBytes(fbStorageRef(storage, storagePath), decodeBase64ToBytes(v.slice(BASE64_PREFIX.length)));
                    binaryRefs[normKey] = storagePath;
                } catch {
                    /* Storage rules may not yet allow sandbox_push; text files still proceed */
                }
            } else {
                clean[normKey] = v;
            }
        }

        try {
            const fn = httpsCallable(getFunctions(), 'pushToDaytonaSandbox');
            const res: any = await fn({
                submissionId: resolvedSubmissionId,
                blockId: block.id,
                template: mapToDaytonaTemplate(block?.template || template, mobileFramework),
                expoTunnel: mobileFramework === 'expo',
                files: clean,
                binaryRefs,
                commitMessage: `Web IDE push (${new Date().toLocaleTimeString()})`,
            });
            const rawOutput = String(res.data?.output || '');
            if (rawOutput) debugXtermRef.current?.writeln(`\x1b[0;37m${rawOutput}\x1b[0m`);

            const detectedExpoUrl = res.data?.expoUrl || extractExpoTunnelUrl(rawOutput);
            if (detectedExpoUrl) {
                setExpoTunnelUrl(detectedExpoUrl);
                debugXtermRef.current?.writeln(`\x1b[1;32m>> Expo Tunnel Ready: ${detectedExpoUrl} (Scan QR in Preview pane with Expo Go)\x1b[0m`);
            } else {
                debugXtermRef.current?.writeln('\x1b[1;32m>> Daytona build & commit completed.\x1b[0m');
            }

            if (res.data?.previewUrl) { setCloudPreview({ url: res.data.previewUrl, token: res.data.previewToken }); setIframeKey(k => k + 1); }
            flushSaveRef.current(true);
            toast?.success(detectedExpoUrl ? 'Expo Tunnel ready! Scan the QR code with Expo Go.' : 'Code pushed & executed on Daytona!');
        } catch (err: any) {
            debugXtermRef.current?.writeln(`\r\n\x1b[1;31m>> Daytona Error: ${err.message || 'Execution failed'}\x1b[0m`);
            toast?.error(err.message || 'Failed to push code to Daytona.');
        } finally { setIsPushingDaytona(false); }
    }, [bootComplete, readOnly, isPushingDaytona, mobileFramework, resolvedSubmissionId, safeBlockId, block?.id, block?.template, template, toast]);
    const pushToDaytonaRef = useRef(pushToDaytona);
    useEffect(() => { pushToDaytonaRef.current = pushToDaytona; }, [pushToDaytona]);

    const handleRunCode = useCallback(async () => {
        if (!bootComplete) return;
        if (!readOnly) flushSaveRef.current(true);
        setIsTerminalOpen(true);
        setActiveTerminalTab('logs');

        if (mobileFramework === 'bare-rn') {
            debugXtermRef.current?.writeln('\r\n\x1b[1;33m>> Bare React Native Project: Native Android/iOS emulators are not available in the browser.\x1b[0m');
            debugXtermRef.current?.writeln('\x1b[0;37m>> Run locally via: npx react-native run-android  OR  npx react-native run-ios\x1b[0m');
            toast?.info('Bare React Native cannot run in-browser. Review source files or build locally via GitHub.');
            return;
        }

        debugXtermRef.current?.writeln(`\r\n\x1b[1;32m>> Running code (${new Date().toLocaleTimeString()})...\x1b[0m`);

        if (executionEngine === 'local-browser') {
            setLocalHtmlSrcDoc(buildLocalHtmlBundle(latestFrontendFilesRef.current, safeBlockId));
            setIframeKey(k => k + 1);
            return;
        }

        if (executionEngine === 'webcontainer') {
            const wc = wcInstanceRef.current;
            if (bootFailed || !wc) {
                setBootFailed(false);
                setRunId(Date.now().toString());
                return;
            }

            setIsStartingServer(true);
            setPreviewUrl('');
            setStatusText('Installing & starting dev server...');
            const WORK_DIR = `/${safeBlockId}`;

            try {
                if (devProcessRef.current) {
                    try { devProcessRef.current.kill(); } catch { }
                    devProcessRef.current = null;
                }

                // Sync latest sanitized files to WebContainer before running
                const processed = processProjectData(latestFrontendFilesRef.current, assignedPort, template, safeBlockId);
                for (const [relPath, content] of Object.entries(processed)) {
                    const fullPath = `${WORK_DIR}${relPath.startsWith('/') ? relPath : `/${relPath}`}`;
                    const parts = relPath.split('/').filter(Boolean);
                    if (parts.length > 1) {
                        await wc.fs.mkdir(`${WORK_DIR}/` + parts.slice(0, -1).join('/'), { recursive: true }).catch(() => { });
                    }
                    const payload = typeof content === 'string' && content.startsWith(BASE64_PREFIX)
                        ? decodeBase64ToBytes(content.substring(BASE64_PREFIX.length))
                        : makeWellFormed(String(content));
                    await wc.fs.writeFile(fullPath, payload).catch(() => { });
                }

                debugXtermRef.current?.writeln('\x1b[1;33m>> Installing dependencies (low-memory mode)...\x1b[0m');
                const inst = await wc.spawn(
                    'npm',
                    ['install', '--no-package-lock', '--no-audit', '--no-fund', '--prefer-offline', '--legacy-peer-deps', '--force'],
                    { cwd: WORK_DIR, env: { npm_config_cache: '/tmp/.npm', NODE_OPTIONS: '--max-old-space-size=1024' } }
                );
                inst.output.pipeTo(new WritableStream({ write: d => debugXtermRef.current?.write(d) })).catch(() => { });
                await inst.exit;
                await wc.fs.rm('/tmp/.npm', { recursive: true, force: true }).catch(() => { });

                debugXtermRef.current?.writeln('\x1b[1;36m>> Starting Vite dev server...\x1b[0m');
                const dev = await wc.spawn('npm', ['run', 'dev'], { cwd: WORK_DIR });
                devProcessRef.current = dev;
                dev.output.pipeTo(new WritableStream({ write: d => debugXtermRef.current?.write(d) })).catch(() => { });
                dev.exit.then((code) => {
                    setIsStartingServer(false);
                    if (code !== 0 && !previewUrlRef.current) {
                        setStatusText('Server Error');
                        debugXtermRef.current?.writeln(`\r\n\x1b[1;31m>> Dev server exited with code ${code}.\x1b[0m`);
                    }
                });
            } catch (err: any) {
                setIsStartingServer(false);
                debugXtermRef.current?.writeln(`\r\n\x1b[1;31m>> Run failed: ${err?.message || err}\x1b[0m`);
            }
            return;
        }

        pushToDaytonaRef.current();
    }, [bootComplete, readOnly, mobileFramework, executionEngine, safeBlockId, bootFailed, assignedPort, template, toast]);

    const handleRunCodeRef = useRef(handleRunCode);
    useEffect(() => { handleRunCodeRef.current = handleRunCode; }, [handleRunCode]);

    useEffect(() => {
        const online = () => { setIsOnline(true); flushSaveRef.current(true); if (queuedDaytonaPush) pushToDaytonaRef.current(); };
        const offline = () => setIsOnline(false);
        window.addEventListener('online', online); window.addEventListener('offline', offline);
        return () => { window.removeEventListener('online', online); window.removeEventListener('offline', offline); };
    }, [queuedDaytonaPush]);

    useEffect(() => {
        const shouldFlush = () => hasLocalEditsRef.current || hadInitialSnapshotRef.current;
        const before = () => { if (shouldFlush()) flushSaveRef.current(true); };
        const vis = () => { if (document.visibilityState === 'hidden' && shouldFlush()) flushSaveRef.current(true); };
        window.addEventListener('beforeunload', before); document.addEventListener('visibilitychange', vis);
        return () => { window.removeEventListener('beforeunload', before); document.removeEventListener('visibilitychange', vis); };
    }, []);

    useEffect(() => () => {
        if (saveDebounceRef.current) clearTimeout(saveDebounceRef.current);
        if (hasLocalEditsRef.current || hadInitialSnapshotRef.current) {
            flushSaveRef.current(true);
        }
    }, []);

    useEffect(() => { const id = setInterval(() => flushSaveRef.current(false), 15000); return () => clearInterval(id); }, []);

    useEffect(() => {
        const onMsg = (e: MessageEvent) => {
            if (e.data && e.data.type === 'REQUEST_CODE') {
                if (e.source && e.source === window.parent && window.parent !== window && e.origin && e.origin !== 'null') {
                    window.parent.postMessage({ type: 'RECEIVE_CODE', code: JSON.stringify(latestFrontendFilesRef.current || {}) }, e.origin);
                }
                return;
            }
            if (previewOriginRef.current && e.origin && e.origin !== 'null' && e.origin !== previewOriginRef.current) return;
            if (e.data?.source === 'preview-console' && e.data?.blockId === safeBlockId && debugXtermRef.current) {
                let prefix = '\x1b[34m[LOG]\x1b[0m';
                if (e.data.m === 'warn') prefix = '\x1b[33m[WARN]\x1b[0m';
                if (e.data.m === 'error') prefix = '\x1b[31m[ERROR]\x1b[0m';
                if (e.data.m === 'info') prefix = '\x1b[36m[INFO]\x1b[0m';
                debugXtermRef.current.writeln(`${prefix} ${String(e.data.p).slice(0, 2000)}`);
            }
        };
        window.addEventListener('message', onMsg);
        return () => window.removeEventListener('message', onMsg);
    }, [safeBlockId]);

    const containerRef = useRef<HTMLDivElement>(null);
    const [hasBeenVisible, setHasBeenVisible] = useState(false);
    useEffect(() => {
        if (hasBeenVisible || !containerRef.current) return;
        const io = new IntersectionObserver((es) => { if (es[0]?.isIntersecting) { setHasBeenVisible(true); io.disconnect(); } }, { threshold: 0.1 });
        io.observe(containerRef.current);
        return () => io.disconnect();
    }, [hasBeenVisible]);

    // ── Panel splitters (pixel based) ────────────────────────────────────────
    const sideSplit = useResizable({ axis: 'x', initial: 240, min: 170, max: 640, collapseAt: 110, reserve: 48 + 320, storageKey: 'mlab_ide_side_px_v2' });
    const rightSplit = useResizable({ axis: 'x', initial: 460, min: 240, max: 1600, reverse: true, collapseAt: 140, reserve: 240 + 1, storageKey: 'mlab_ide_preview_px_v2' });
    const bottomSplit = useResizable({ axis: 'y', initial: 220, min: 90, max: 900, reverse: true, collapseAt: 56, reserve: 140, storageKey: 'mlab_ide_term_px_v2' });
    const anyDragging = sideSplit.dragging || rightSplit.dragging || bottomSplit.dragging;
    const { setCollapsed: setTermCollapsed, toggleCollapsed: toggleTermCollapsed } = bottomSplit;
    const { toggleCollapsed: toggleSideCollapsed, setCollapsed: setSideCollapsed } = sideSplit;
    const sidebarOpen = !sideSplit.collapsed;
    const termCollapsed = bottomSplit.collapsed;

    useEffect(() => {
        if (!hasBeenVisible || !bootComplete) return;
        let mounted = true;
        const abort = new AbortController();
        setPreviewUrl('');
        const debugTerm = new Terminal({ theme: { background: '#0f172a', foreground: '#38bdf8' }, fontFamily: 'monospace', fontSize: 12, convertEol: true });
        const debugFit = new FitAddon(); debugTerm.loadAddon(debugFit);
        debugXtermRef.current = debugTerm; debugFitRef.current = debugFit;
        const shellTerm = new Terminal({ theme: { background: '#0f172a', foreground: '#e2e8f0' }, fontFamily: 'monospace', fontSize: 12, convertEol: true, cursorBlink: true });
        const shellFit = new FitAddon(); shellTerm.loadAddon(shellFit);
        shellXtermRef.current = shellTerm; shellFitRef.current = shellFit;
        if (debugTerminalRef.current) { try { debugTerm.open(debugTerminalRef.current); } catch { } resizeObserverRef.current = new ResizeObserver(() => { if (mounted && debugTerminalRef.current?.clientWidth) try { debugFit.fit(); } catch { } }); resizeObserverRef.current.observe(debugTerminalRef.current); }
        if (shellTerminalRef.current) { try { shellTerm.open(shellTerminalRef.current); } catch { } shellResizeObserverRef.current = new ResizeObserver(() => { if (mounted && shellTerminalRef.current?.clientWidth) try { shellFit.fit(); shellProcessRef.current?.resize({ cols: shellTerm.cols, rows: shellTerm.rows }); } catch { } }); shellResizeObserverRef.current.observe(shellTerminalRef.current); }
        let shellInputListener: { dispose: () => void } | null = null;
        let serverReadyUnsub: (() => void) | null = null;

        if (executionEngine !== 'webcontainer') {
            setWcReady(false); setWcInstance(null); setIsStartingServer(false);
            if (mobileFramework === 'expo') {
                setStatusText('Expo Tunnel Ready (Daytona)');
                debugTerm.writeln('\x1b[1;35m>> EXPO MOBILE PROJECT DETECTED (Daytona Cloud Tunnel)\x1b[0m');
                debugTerm.writeln('\x1b[0;37m>> Click "Run" (Ctrl+Enter) to start an Expo Tunnel and display a scannable QR code for Expo Go.\x1b[0m\n');
            } else if (mobileFramework === 'bare-rn') {
                setStatusText('Bare React Native (Source Review)');
                debugTerm.writeln('\x1b[1;33m>> BARE REACT NATIVE PROJECT DETECTED\x1b[0m');
                debugTerm.writeln('\x1b[0;37m>> Native Android/iOS builds require Android Studio or Xcode locally. Source code is ready for inspection.\x1b[0m\n');
            } else if (executionEngine === 'local-browser') {
                setStatusText('Local Sandbox Ready ($0)');
                debugTerm.writeln('\x1b[1;32m>> LOCAL BROWSER SANDBOX ONLINE (Instant Live Preview • $0 Cloud Cost)\x1b[0m');
                debugTerm.writeln('\x1b[0;37m>> Click "Run" (Ctrl+Enter) anytime to re-execute, or switch to the Shell tab to run commands.\x1b[0m\n');
            } else {
                setStatusText('Daytona Cloud Ready (On-Demand)');
                debugTerm.writeln('\x1b[1;36m>> DAYTONA HYBRID MODE READY (Linux MicroVM • On-Demand)\x1b[0m');
                debugTerm.writeln('\x1b[0;37m>> Click "Run" (Ctrl+Enter) to execute in Daytona, or use the Shell tab.\x1b[0m\n');
            }

            printShellWelcomeGuide(shellTerm, 'hybrid', mobileFramework);
            let buf = '';
            const prompt = () => shellTerm.write('\x1b[1;32m$\x1b[0m ');
            prompt();
            shellInputListener = shellTerm.onData((ch) => {
                if (!mounted) return;
                if (ch.startsWith('\x1b')) return;
                if (ch === '\r') {
                    shellTerm.writeln('');
                    const cmd = buf.trim(); buf = '';
                    const lowerCmd = cmd.toLowerCase();
                    if (cmd === 'help') {
                        printShellWelcomeGuide(shellTerm, 'hybrid', mobileFramework);
                    } else if (cmd === 'ls') {
                        Object.keys(latestFrontendFilesRef.current).forEach(p => shellTerm.writeln(`  ${p}`));
                    } else if (cmd.startsWith('cat ')) {
                        const target = '/' + cmd.slice(4).trim().replace(/^\/+/, '');
                        const content = latestFrontendFilesRef.current[target];
                        if (content !== undefined) shellTerm.writeln(content.startsWith(BASE64_PREFIX) ? '(binary file)' : content);
                        else shellTerm.writeln(`\x1b[1;31mcat: ${target}: No such file\x1b[0m`);
                    } else if (/^(npx\s+)?react-native\s+run-(android|ios)|^pod\s+install|^\.\/gradlew|^eas\s+build/.test(lowerCmd)) {
                        shellTerm.writeln('\x1b[1;33m⚠️  Native Android/iOS emulators & compilers (Gradle / Xcode / CocoaPods) are blocked in the web sandbox.\x1b[0m');
                        shellTerm.writeln('  \x1b[0;37m• For Expo apps : Run `expo start` or click Run to generate a scannable Expo Go QR code.\x1b[0m');
                        shellTerm.writeln('  \x1b[0;37m• For Bare RN   : Clone the GitHub repository on a local machine with Android Studio / Xcode.\x1b[0m');
                    } else if (/^(npx\s+)?expo\s+start/.test(lowerCmd)) {
                        if (mobileFramework === 'bare-rn') {
                            shellTerm.writeln('\x1b[1;33m⚠️  This is a Bare React Native project without Expo. Build locally using `npx react-native run-android` / `run-ios`.\x1b[0m');
                        } else {
                            shellTerm.writeln('\x1b[1;36m>> Launching Expo Tunnel in Daytona Cloud...\x1b[0m');
                            pushToDaytonaRef.current();
                        }
                    } else if (cmd.startsWith('npm install') || cmd.startsWith('npm i ')) {
                        const pkgArg = cmd.replace(/^npm\s+(install|i)\s*/, '').trim();
                        if (!pkgArg) {
                            shellTerm.writeln('\x1b[1;33mUsage: npm install <package-name> (e.g. npm install axios)\x1b[0m');
                        } else {
                            shellTerm.writeln(`\x1b[1;36m>> Adding "${pkgArg}" to /package.json and syncing with Daytona...\x1b[0m`);
                            installPkgRef.current?.(pkgArg);
                            if (mobileFramework !== 'bare-rn') setTimeout(() => pushToDaytonaRef.current(), 250);
                        }
                    } else if (cmd === 'npm run dev' || cmd === 'npm start' || cmd === 'run') {
                        shellTerm.writeln('\x1b[1;32m>> Starting project...\x1b[0m');
                        handleRunCodeRef.current();
                    } else if (cmd === 'push' || cmd === 'git push') {
                        pushToDaytonaRef.current();
                    } else if (cmd === 'clear') {
                        shellTerm.clear();
                    } else if (cmd.length > 0) {
                        if (mobileFramework === 'bare-rn') {
                            shellTerm.writeln('\x1b[1;33m⚠️  Native execution is disabled for Bare React Native. Use `ls`, `cat <file>`, or `help`.\x1b[0m');
                        } else {
                            shellTerm.writeln(`\x1b[1;36m>> Executing "${cmd}" via Daytona Cloud...\x1b[0m`);
                            pushToDaytonaRef.current();
                        }
                    }
                    prompt();
                } else if (ch === '\u007F') {
                    if (buf.length > 0) { buf = buf.slice(0, -1); shellTerm.write('\b \b'); }
                } else if (ch === '\u0003') {
                    buf = '';
                    shellTerm.writeln('^C');
                    prompt();
                } else {
                    const printable = ch.replace(/[\r\n\x00-\x1f]/g, '');
                    if (printable) { buf += printable; shellTerm.write(printable); }
                }
            });
            return () => {
                mounted = false;
                if (resizeObserverRef.current) resizeObserverRef.current.disconnect();
                if (shellResizeObserverRef.current) shellResizeObserverRef.current.disconnect();
                if (shellInputListener) shellInputListener.dispose();
                debugTerm.dispose(); shellTerm.dispose();
            };
        }

        setIsStartingServer(true);
        setStatusText('Booting WebContainer...');
        const boot = async () => {
            const WORK_DIR = `/${safeBlockId}`;
            try {
                const wc = await measurePerformance('webcontainer_boot_time', async () => {
                    const inst = await getWebContainer();
                    if (devProcessRef.current) try { devProcessRef.current.kill(); } catch { } devProcessRef.current = null;
                    if (shellProcessRef.current) try { shellProcessRef.current.kill(); } catch { } shellProcessRef.current = null;
                    try { await inst.fs.rm(WORK_DIR, { recursive: true, force: true }); } catch { }
                    const tree = convertToTree(processProjectData(lockedFilesRef.current, assignedPort, template, safeBlockId));
                    await inst.mount({ [safeBlockId]: { directory: tree } });
                    return inst;
                }, { blockId: safeBlockId, template: template || 'vanilla' });
                if (!mounted) return;
                setWcInstance(wc); wcInstanceRef.current = wc; setWcReady(true);
                debugTerm.writeln('\x1b[1;32m>> SYSTEM ONLINE - MOUNTING FILESYSTEM\x1b[0m');
                await wc.fs.mkdir(`${WORK_DIR}/.bin`, { recursive: true });
                await wc.fs.writeFile(`${WORK_DIR}/.bin/git`, GIT_SHIM_SCRIPT);
                setStatusText('Installing dependencies...');
                debugTerm.writeln('\x1b[1;33m>> Queuing npm install...\x1b[0m');
                await measurePerformance('npm_install_time', async () => {
                    await new Promise<void>(resolve => {
                        globalNpmMutex = globalNpmMutex.then(async () => {
                            if (!mounted) return resolve();
                            let inst: any = null;
                            try {
                                debugTerm.writeln('\x1b[1;33m>> Running npm install (low-memory mode)...\x1b[0m');
                                inst = await wc.spawn(
                                    'npm',
                                    ['install', '--no-package-lock', '--no-audit', '--no-fund', '--prefer-offline', '--legacy-peer-deps', '--force'],
                                    { cwd: WORK_DIR, env: { npm_config_cache: '/tmp/.npm', NODE_OPTIONS: '--max-old-space-size=1024' } }
                                );
                                inst.output.pipeTo(new WritableStream({ write: d => { if (mounted) debugTerm.write(d); } }), { signal: abort.signal }).catch(() => { });
                                const code = await Promise.race([inst.exit, new Promise<number>((_, rej) => setTimeout(() => rej(new Error('npm install timed out')), 300000))]);
                                await wc.fs.rm('/tmp/.npm', { recursive: true, force: true }).catch(() => { });
                                if (code !== 0) debugTerm.writeln(`\r\n\x1b[1;33m>> Warning: npm install exited with code ${code}.\x1b[0m`);
                            } catch (err: any) {
                                if (mounted) debugTerm.writeln(`\x1b[1;31m>> NPM Error: ${err.message || err}\x1b[0m`);
                                reportSandboxCrash('NpmInstallError', err.message || 'npm install failed', err.stack, { blockId: safeBlockId });
                                try { inst?.kill(); } catch { }
                            }
                            resolve();
                        });
                    });
                }, { blockId: safeBlockId });
                if (!mounted) return;
                setStatusText('Starting dev server...');
                debugTerm.writeln('\n\x1b[1;36m>> Booting local runtime server...\x1b[0m');
                const dev = await wc.spawn('npm', ['run', 'dev'], { cwd: WORK_DIR });
                devProcessRef.current = dev;
                dev.output.pipeTo(new WritableStream({ write: d => { if (mounted) debugTerm.write(d); } }), { signal: abort.signal }).catch(() => { });
                dev.exit.then((code) => {
                    if (mounted) {
                        setIsStartingServer(false);
                        if (code !== 0 && !previewUrlRef.current) {
                            setStatusText('Server Error');
                            debugTerm.writeln(`\r\n\x1b[1;31m>> Dev server exited with code ${code}.\x1b[0m`);
                        }
                    }
                });
                const shell = await wc.spawn('jsh', { terminal: { cols: shellTerm.cols || 80, rows: shellTerm.rows || 15 }, cwd: WORK_DIR });
                shellProcessRef.current = shell;
                shell.output.pipeTo(new WritableStream({ write: d => { if (mounted) shellTerm.write(d); } }), { signal: abort.signal }).catch(() => { });
                const iw = shell.input.getWriter();
                shellWriterRef.current = iw;
                await iw.write('chmod +x .bin/git && export PATH="$PWD/.bin:$PATH"\nclear\n').catch(() => { });
                printShellWelcomeGuide(shellTerm, 'webcontainer', null);
                shellInputListener = shellTerm.onData(d => { if (mounted) iw.write(d).catch(() => { }); });
                serverReadyUnsub = wc.on('server-ready', (port, url) => {
                    if (!mounted) return;
                    try { previewOriginRef.current = new URL(url).origin; } catch { }
                    setIsStartingServer(false);
                    setPreviewUrl(url);
                    setStatusText('Online');
                    setIframeKey(k => k + 1);
                    debugTerm.writeln(`\n\x1b[1;32m>> Preview running on port ${port}\x1b[0m\n`);
                });
            } catch (err: any) {
                if (mounted) {
                    setIsStartingServer(false);
                    debugTerm.writeln(`\r\n\x1b[1;33m>> WebContainer unavailable (${err.message}). Switching to Daytona Cloud...\x1b[0m`);
                    reportSandboxCrash('WebContainerBootError', err.message || 'WebContainer boot failed', err.stack, { blockId: safeBlockId });
                    setForceDaytonaFallback(true);
                }
            }
        };
        setBootFailed(false); boot();
        const unload = () => { abort.abort(); if (devProcessRef.current) try { devProcessRef.current.kill(); } catch { } if (shellProcessRef.current) try { shellProcessRef.current.kill(); } catch { } };
        window.addEventListener('beforeunload', unload);
        return () => {
            mounted = false; abort.abort(); window.removeEventListener('beforeunload', unload);
            if (resizeObserverRef.current) resizeObserverRef.current.disconnect();
            if (shellResizeObserverRef.current) shellResizeObserverRef.current.disconnect();
            if (shellInputListener) shellInputListener.dispose();
            if (serverReadyUnsub) serverReadyUnsub();
            shellWriterRef.current = null;
            debugTerm.dispose(); shellTerm.dispose();
            if (devProcessRef.current) try { devProcessRef.current.kill(); } catch { }
            if (shellProcessRef.current) try { shellProcessRef.current.kill(); } catch { }
            setWcInstance(null);
            setIsStartingServer(false);
        };
    }, [runId, template, assignedPort, safeBlockId, hasBeenVisible, bootComplete, executionEngine, mobileFramework]);

    // Re-fit terminals whenever the layout around them changes.
    useEffect(() => {
        if (!isTerminalOpen) return;
        const fitBoth = () => {
            try {
                if (debugXtermRef.current?.element && debugTerminalRef.current?.clientWidth && debugFitRef.current) debugFitRef.current.fit();
                if (shellXtermRef.current?.element && shellTerminalRef.current?.clientWidth && shellFitRef.current) {
                    shellFitRef.current.fit();
                    shellProcessRef.current?.resize({ cols: shellXtermRef.current.cols, rows: shellXtermRef.current.rows });
                }
            } catch { }
        };
        const t1 = setTimeout(fitBoth, 40);
        const t2 = setTimeout(() => {
            fitBoth();
            if (activeTerminalTab === 'shell' && !termCollapsed) shellXtermRef.current?.focus();
        }, 220);
        return () => { clearTimeout(t1); clearTimeout(t2); };
    }, [isMaximized, activeTerminalTab, sidebarOpen, previewFullscreen, isTerminalOpen, termCollapsed]);

    // Maximize / fullscreen: lock page scroll and neutralise ancestors
    useEffect(() => {
        if (!isMaximized && !previewFullscreen) return;
        const prevHtml = document.documentElement.style.overflow;
        const prevBody = document.body.style.overflow;
        document.documentElement.style.overflow = 'hidden';
        document.body.style.overflow = 'hidden';
        const PROPS = ['overflow', 'transform', 'filter', 'perspective', 'contain', 'will-change', 'animation', 'z-index'];
        const VALUES = ['hidden', 'none', 'none', 'none', 'none', 'auto', 'none', String(MAX_LAYER)];
        const saved: Array<{ node: HTMLElement; prev: Array<[string, string, string]> }> = [];
        let el = containerRef.current?.parentElement;
        while (el && el !== document.body) {
            const node: HTMLElement = el;
            const isStatic = window.getComputedStyle(node).position === 'static';
            const prevEntries: Array<[string, string, string]> = PROPS.map((p) => [p, node.style.getPropertyValue(p), node.style.getPropertyPriority(p)]);
            if (isStatic) {
                prevEntries.push(['position', node.style.getPropertyValue('position'), node.style.getPropertyPriority('position')]);
            }
            saved.push({ node, prev: prevEntries });
            PROPS.forEach((p, i) => node.style.setProperty(p, VALUES[i], 'important'));
            if (isStatic) {
                node.style.setProperty('position', 'relative', 'important');
            }
            el = el.parentElement;
        }
        return () => {
            document.documentElement.style.overflow = prevHtml;
            document.body.style.overflow = prevBody;
            saved.forEach(({ node, prev }) => prev.forEach(([p, v, pr]) => { if (v) node.style.setProperty(p, v, pr); else node.style.removeProperty(p); }));
        };
    }, [isMaximized, previewFullscreen]);

    const handleSave = useCallback(() => flushSaveRef.current(true), []);

    const handleOpenTerminal = useCallback(() => {
        setIsTerminalOpen(true);
        setActiveTerminalTab('shell');
        setTermCollapsed(false);
    }, [setTermCollapsed]);

    const handleCloseTerminal = useCallback(() => setIsTerminalOpen(false), []);

    const toggleTerminal = useCallback(() => {
        if (isTerminalOpen) handleCloseTerminal(); else handleOpenTerminal();
    }, [isTerminalOpen, handleCloseTerminal, handleOpenTerminal]);

    const sendQuickTerminalCommand = useCallback((cmd: string, execute = false) => {
        setIsTerminalOpen(true);
        setActiveTerminalTab('shell');
        setTermCollapsed(false);
        setTimeout(() => {
            shellXtermRef.current?.focus();
            if (executionEngine === 'webcontainer' && shellWriterRef.current) {
                shellWriterRef.current.write(execute ? `${cmd}\n` : cmd).catch(() => { });
            } else if (shellXtermRef.current) {
                if (cmd === 'help') {
                    shellXtermRef.current.writeln('');
                    printShellWelcomeGuide(shellXtermRef.current, 'hybrid', mobileFramework);
                    shellXtermRef.current.write('\x1b[1;32m$\x1b[0m ');
                } else if (cmd === 'npm run dev') {
                    shellXtermRef.current.writeln(mobileFramework === 'expo' ? 'npx expo start --tunnel' : 'npm run dev');
                    handleRunCodeRef.current();
                    shellXtermRef.current.write('\x1b[1;32m$\x1b[0m ');
                } else {
                    shellXtermRef.current.writeln('\r\n\x1b[1;36mType: npm install <package-name>  (e.g. npm install axios)\x1b[0m');
                    shellXtermRef.current.write('\x1b[1;32m$\x1b[0m ');
                }
            }
        }, 80);
    }, [setTermCollapsed, executionEngine, mobileFramework]);

    useKeyboardShortcuts(containerRef, {
        onSave: handleSave,
        onRun: handleRunCode,
        onPush: pushToDaytona,
        onPalette: () => setCmdOpen(true),
        onToggleTerminal: toggleTerminal,
        onToggleSidebar: toggleSideCollapsed,
    });

    const handleOpenFile = useCallback((p: string) => {
        setOpenTabs(tabs => tabs.includes(p) ? tabs : [...tabs, p]);
        setActiveTab(p);
    }, []);
    const handleAddTab = useCallback((p: string) => setOpenTabs(t => t.includes(p) ? t : [...t, p]), []);
    const handleRemoveTab = useCallback((p: string) => {
        const tabs = openTabsRef.current;
        const idx = tabs.indexOf(p);
        const remaining = tabs.filter(x => x !== p);
        setOpenTabs(remaining);
        setActiveTab(prev => prev === p ? (remaining[Math.min(idx, remaining.length - 1)] ?? null) : prev);
    }, []);
    const handleRenameTab = useCallback((from: string, to: string) => {
        setOpenTabs(t => t.map(x => x === from ? to : x));
        setActiveTab(a => a === from ? to : a);
    }, []);

    useEffect(() => {
        if (!activeTab && openTabs.length > 0) setActiveTab(openTabs[openTabs.length - 1]);
    }, [openTabs, activeTab]);

    const handleZipImportClick = () => document.getElementById('mlab-zip-import')?.click();
    const handleFileSelect = (e: React.ChangeEvent<HTMLInputElement>) => {
        const f = e.target.files?.[0]; if (!f) return;
        setPendingZipFile(f); e.target.value = '';
    };

    const processZipBlob = async (blob: Blob) => {
        try {
            setImportingStatus('Reading ZIP archive…');
            await yieldToMain();

            await measurePerformance('zip_import_time', async () => {
                const zip = new JSZip();
                const contents = await zip.loadAsync(blob);

                const paths = Object.keys(contents.files).filter(p => {
                    const entry = contents.files[p];
                    if (entry.dir) return false;
                    const segments = p.split('/').filter(Boolean);
                    if (segments.some(seg => ZIP_BAD_SEGMENTS.has(seg))) return false;
                    const fn = segments[segments.length - 1] || '';
                    if (
                        fn.startsWith('._') ||
                        fn === '.DS_Store' ||
                        fn === 'Thumbs.db' ||
                        fn === 'package-lock.json' ||
                        fn === 'yarn.lock' ||
                        fn === 'pnpm-lock.yaml'
                    ) return false;
                    return true;
                });

                if (paths.length === 0) throw new Error('The ZIP file contains no importable files.');
                if (paths.length > 1500) throw new Error('This ZIP has too many files (max 1500).');

                const isBin = (p: string) => BINARY_EXTS.some(x => p.toLowerCase().endsWith(x));
                let extracted: Record<string, string> = {};
                const sensitive: Array<[string, string]> = [];
                let totalBytes = 0;

                const skippedFiles: string[] = [];
                const compressedImages: string[] = [];
                const trimmedAudio: string[] = [];
                const compressedDocs: string[] = [];
                const trimmedData: string[] = [];
                const placeholdered: string[] = [];
                const kb = (n: number) => `${Math.round(n / 1024)} KB`;

                const BATCH_SIZE = 30;
                for (let i = 0; i < paths.length; i += BATCH_SIZE) {
                    const batch = paths.slice(i, i + BATCH_SIZE);
                    setImportingStatus(`Extracting files (${Math.min(i + BATCH_SIZE, paths.length)} / ${paths.length})…`);
                    await yieldToMain();

                    for (const p of batch) {
                        const entry = contents.files[p];
                        const cp = '/' + p.replace(/^\/+/, '').replace(/\/+/g, '/');
                        const name = cp.split('/').pop() || cp;

                        if (isBin(cp)) {
                            let bytes = await entry.async('uint8array');
                            const originalSize = bytes.length;
                            const origKb = Math.round(originalSize / 1024);

                            // 1. Images (.png, .jpg, .jpeg, .webp) -> compress to ~500 KB
                            const mime = getCompressMime(cp);
                            if (mime && originalSize > IMAGE_TARGET_BYTES) {
                                setImportingStatus(`Optimizing image ${name}…`);
                                await yieldToMain();
                                const smaller = await compressImage(bytes, mime);
                                if (smaller) {
                                    bytes = smaller;
                                    compressedImages.push(`${name} (${kb(originalSize)} → ${kb(smaller.length)})`);
                                }
                            }

                            // 2. Documents (.docx/.xlsx/.pptx/PDF) -> recompress embedded media or rasterize
                            if (isDocPath(cp) && bytes.length > DOC_TRIGGER_BYTES) {
                                setImportingStatus(`Optimizing document ${name}…`);
                                await yieldToMain();
                                let smaller: Uint8Array | null = null;
                                if (isOoxmlPath(cp)) smaller = await compressOoxml(bytes, yieldToMain);
                                else if (isPdfPath(cp)) smaller = await rasterizePdf(bytes, yieldToMain);

                                if (smaller) {
                                    compressedDocs.push(`${name} (${kb(originalSize)} → ${kb(smaller.length)})`);
                                    bytes = smaller;
                                }
                                if (bytes.length > DOC_MAX_BYTES) {
                                    const ph = isPdfPath(cp)
                                        ? makePlaceholderPdf(name, origKb)
                                        : await getPlaceholder(cp, origKb);
                                    if (ph) {
                                        placeholdered.push(`${name} (${kb(originalSize)})`);
                                        bytes = ph;
                                    }
                                }
                            }

                            // 3. Audio (.mp3, .wav, .ogg, .opus) -> shorten to ~500 KB
                            if (isAudioPath(cp) && bytes.length > AUDIO_TARGET_BYTES) {
                                const shorter = shrinkAudio(bytes, cp);
                                if (shorter) {
                                    trimmedAudio.push(`${name} (${kb(bytes.length)} → ${kb(shorter.length)})`);
                                    bytes = shorter;
                                }
                            }

                            // 4. Final budget & video cutoff -> swap for placeholder or skip
                            const tooBigVideo = isVideoPath(cp) && bytes.length > VIDEO_KEEP_BYTES;
                            const overLimit = bytes.length > MAX_BINARY_BYTES || totalBytes + bytes.length > MAX_TOTAL_BYTES;
                            if (tooBigVideo || overLimit) {
                                const ph = (isVideoPath(cp) || isAudioPath(cp) || isDocPath(cp))
                                    ? (isPdfPath(cp) ? makePlaceholderPdf(name, origKb) : await getPlaceholder(cp, origKb))
                                    : null;
                                if (ph && totalBytes + ph.length <= MAX_TOTAL_BYTES) {
                                    placeholdered.push(`${name} (${kb(originalSize)})`);
                                    bytes = ph;
                                } else {
                                    skippedFiles.push(`${cp} (${kb(bytes.length)})`);
                                    continue;
                                }
                            }

                            extracted[cp] = `${BASE64_PREFIX}${bytesToBase64(bytes)}`;
                            totalBytes += bytes.length;
                        } else {
                            let txt = await entry.async('string');
                            if (isCsvPath(cp) && txt.length > 500_000) {
                                const before = txt.length;
                                txt = truncateCsv(txt, 500_000);
                                trimmedData.push(`${name} (${kb(before)} → ${kb(txt.length)})`);
                            }
                            if (txt.length > MAX_TEXT_BYTES || totalBytes + txt.length > MAX_TOTAL_BYTES) {
                                skippedFiles.push(`${cp} (${kb(txt.length)})`);
                                continue;
                            }
                            extracted[cp] = txt;
                            totalBytes += txt.length;
                            if (isSensitivePath(cp)) sensitive.push([cp, txt]);
                        }
                    }
                }

                setImportingStatus('Optimizing dependencies & file structure…');
                await yieldToMain();

                const newFiles = sanitizeProjectFiles(extracted);
                extracted = {};
                const tpl = getEffectiveTemplate(newFiles, block?.template);
                const clean = processProjectData(newFiles, assignedPort, tpl, safeBlockId);
                const missingAssets = findMissingAssets(clean);

                setImportingStatus('Unloading previous workspace…');
                lastSavedSnapshotRef.current = '';
                hasLocalEditsRef.current = true;
                setOpenTabs([]);
                setActiveTab(null);
                setPreviewUrl('');
                setExpoTunnelUrl(null);
                setLockedFiles({});
                await new Promise(r => setTimeout(r, 120));

                setImportingStatus('Mounting imported files locally…');
                await yieldToMain();

                canonicalKeysRef.current = new Set(Object.keys(clean).map(p => '/' + p.replace(/^\/+/, '')));
                latestFrontendFilesRef.current = clean;
                setTemplate(resolveSandpackTemplate(tpl));
                setLockedFiles(clean);
                setRunId(Date.now().toString());

                sensitive.forEach(([p, c]) => queueEnvConsent(p, c));

                setTimeout(() => flushSaveRef.current(true), 1000);

                // ── Report ──
                const more = (arr: string[], n: number) => `${arr.slice(0, n).join(', ')}${arr.length > n ? '…' : ''}`;
                const notes: string[] = [];
                if (compressedImages.length) notes.push(`${compressedImages.length} image(s) optimized: ${more(compressedImages, 3)}`);
                if (compressedDocs.length) notes.push(`${compressedDocs.length} doc(s) compressed: ${more(compressedDocs, 2)}`);
                if (trimmedAudio.length) notes.push(`${trimmedAudio.length} audio clip(s) shortened: ${more(trimmedAudio, 2)}`);
                if (trimmedData.length) notes.push(`${trimmedData.length} CSV/TSV truncated: ${more(trimmedData, 2)}`);
                if (placeholdered.length) notes.push(`${placeholdered.length} heavy asset(s) placeholdered: ${more(placeholdered, 2)}`);

                const summary = `Imported ${Object.keys(clean).length} files.`;
                if (missingAssets.length > 0) {
                    toast?.error(`${summary} Missing referenced assets: ${more(missingAssets, 4)}`);
                } else if (skippedFiles.length > 0) {
                    toast?.error(`${summary} Skipped (too large): ${more(skippedFiles, 4)}. ${notes.join(' · ')}`.trim());
                } else if (notes.length > 0) {
                    toast?.info(`${summary} Assessment optimizations — ${notes.join(' · ')}`);
                } else {
                    toast?.success(`Imported ${Object.keys(clean).length} files locally!`);
                }
            }, { blockId: safeBlockId });
        } catch (err: any) {
            reportSandboxCrash('ZipImportError', err.message || 'Failed to extract', err.stack);
            toast?.error(err?.message && /ZIP/.test(err.message) ? err.message : 'Failed to process ZIP file.');
        } finally {
            setImportingStatus(null);
        }
    };

    const confirmZipImport = async () => {
        if (!pendingZipFile) return;
        const f = pendingZipFile;
        setPendingZipFile(null);
        setImportingStatus('Preparing import…');
        await yieldToMain();
        await processZipBlob(f);
    };

    const handleGithubImport = async () => {
        if (!githubUrl.trim()) return;
        try {
            setIsFetchingGithub(true);
            await measurePerformance('github_import_time', async () => {
                const m = githubUrl.trim().match(/github\.com\/([^\/\s?#]+)\/([^\/\s?#]+)(?:\/tree\/([^\s?#]+))?/);
                if (!m) throw new Error('Invalid GitHub URL.');
                const user = m[1]; const repo = m[2].replace(/\.git$/, ''); const branch = m[3];
                const r = await fetch(`https://api.github.com/repos/${user}/${repo}/zipball${branch ? `/${branch}` : ''}`);
                if (r.status === 403 || r.status === 429) throw new Error('GitHub rate limit reached. Try again in a few minutes.');
                if (!r.ok) throw new Error('Could not fetch repo. Ensure it is public.');
                const blob = await r.blob();
                setShowGithubModal(false); setGithubUrl(''); setPendingZipFile(blob);
            }, { githubUrl, blockId: safeBlockId });
        } catch (err: any) {
            reportSandboxCrash('GithubImportError', err.message || 'Failed to pull GitHub repo', err.stack, { githubUrl });
            toast?.error(err.message || 'Failed to import from GitHub.');
        } finally { setIsFetchingGithub(false); }
    };

    const handleDownloadZip = async () => {
        try {
            await measurePerformance('zip_export_time', async () => {
                const zip = new JSZip();
                const files = Object.keys(latestFrontendFilesRef.current).length > 0 ? latestFrontendFilesRef.current : lockedFiles;
                Object.entries(files).forEach(([p, c]) => {
                    if (isSensitivePath(p) && envConsentRef.current[p] === 'local') return;
                    if (canonicalKeysRef.current.has(p)) {
                        const cp = p.startsWith('/') ? p.substring(1) : p;
                        if (typeof c === 'string' && c.startsWith(BASE64_PREFIX)) zip.file(cp, c.substring(BASE64_PREFIX.length), { base64: true });
                        else zip.file(cp, c as string);
                    }
                });
                const url = URL.createObjectURL(await zip.generateAsync({ type: 'blob' }));
                const a = document.createElement('a'); a.href = url; a.download = `codetribe_project_${safeBlockId}.zip`;
                document.body.appendChild(a); a.click(); document.body.removeChild(a);
                setTimeout(() => URL.revokeObjectURL(url), 10000);
                toast?.success('Project Downloaded Successfully!');
            }, { blockId: safeBlockId });
        } catch (err: any) {
            reportSandboxCrash('ZipExportError', err.message || 'Failed to package ZIP', err.stack, { blockId: block.id });
            toast?.error('Failed to generate ZIP download.');
        }
    };

    const containerStyle: React.CSSProperties = useMemo(() => isMaximized ? {
        position: 'fixed', top: 0, left: 0, right: 0, bottom: 0, width: '100vw', height: '100dvh',
        zIndex: MAX_LAYER,
        overflow: 'hidden', background: VS.editorBg, display: 'flex', flexDirection: 'column', margin: 0, padding: 0, boxSizing: 'border-box',
    } : {
        position: 'relative', width: '100%', height, marginTop: '1rem', border: `1px solid ${VS.borderStrong}`, borderRadius: 8,
        overflow: 'hidden', background: VS.editorBg, display: 'flex', flexDirection: 'column', minWidth: 0,
        isolation: 'isolate', boxSizing: 'border-box',
    }, [isMaximized, height]);

    const paletteCommands: PaletteCmd[] = useMemo(() => [
        { id: 'run', label: mobileFramework === 'expo' ? 'Start Expo Tunnel' : 'Run Code', category: 'IDE', shortcut: 'Ctrl+Enter', run: handleRunCode },
        { id: 'push', label: 'Push to Daytona', category: 'IDE', shortcut: 'Ctrl+Shift+G', run: pushToDaytona },
        { id: 'save', label: 'Save Now', category: 'File', shortcut: 'Ctrl+S', run: handleSave },
        { id: 'importzip', label: 'Import ZIP…', category: 'File', run: handleZipImportClick },
        { id: 'importgh', label: 'Import from GitHub…', category: 'File', run: () => setShowGithubModal(true) },
        { id: 'exportzip', label: 'Export Project ZIP', category: 'File', run: handleDownloadZip },
        { id: 'toggleterm', label: 'Toggle Terminal', category: 'View', shortcut: 'Ctrl+`', run: toggleTerminal },
        { id: 'toggleside', label: 'Toggle Sidebar', category: 'View', shortcut: 'Ctrl+B', run: toggleSideCollapsed },
        { id: 'resetlayout', label: 'Reset Panel Sizes', category: 'View', run: () => { sideSplit.reset(); rightSplit.reset(); bottomSplit.reset(); } },
        { id: 'fullscreen', label: isMaximized ? 'Exit Fullscreen' : 'Enter Fullscreen', category: 'View', run: () => setIsMaximized(v => !v) },
        // eslint-disable-next-line react-hooks/exhaustive-deps
    ], [mobileFramework, handleRunCode, pushToDaytona, handleSave, handleDownloadZip, toggleTerminal, toggleSideCollapsed, isMaximized, sideSplit.reset, rightSplit.reset, bottomSplit.reset]);

    const menus: MenuDef[] = [
        {
            label: 'File', items: [
                { label: 'Save', shortcut: 'Ctrl+S', onClick: handleSave },
                { label: 'Import ZIP…', onClick: handleZipImportClick, disabled: readOnly },
                { label: 'Import from GitHub…', onClick: () => setShowGithubModal(true), disabled: readOnly },
                { label: 'Export Project ZIP', onClick: handleDownloadZip },
            ],
        },
        {
            label: 'View', items: [
                { label: 'Toggle Sidebar', shortcut: 'Ctrl+B', onClick: toggleSideCollapsed },
                { label: 'Toggle Terminal', shortcut: 'Ctrl+`', onClick: toggleTerminal },
                { label: 'Reset Panel Sizes', onClick: () => { sideSplit.reset(); rightSplit.reset(); bottomSplit.reset(); } },
                { label: isMaximized ? 'Exit Fullscreen' : 'Fullscreen IDE', onClick: () => setIsMaximized(v => !v) },
            ],
        },
        {
            label: 'Run', items: [
                { label: mobileFramework === 'expo' ? 'Start Expo Tunnel' : 'Run Code', shortcut: 'Ctrl+Enter', onClick: handleRunCode },
                { label: 'Show Terminal', shortcut: 'Ctrl+`', onClick: handleOpenTerminal },
                { label: 'Push to Daytona', shortcut: 'Ctrl+Shift+G', onClick: pushToDaytona, disabled: readOnly || mobileFramework === 'bare-rn' },
            ]
        },
        { label: 'Help', items: [{ label: 'Command Palette', shortcut: 'Ctrl+Shift+P', onClick: () => setCmdOpen(true) }] },
    ];

    const previewSrc = executionEngine !== 'local-browser' ? (previewUrl || cloudPreview?.url || null) : null;
    const previewSrcDoc = executionEngine === 'local-browser' ? localHtmlSrcDoc : undefined;
    const isRunningAny = (executionEngine === 'daytona' && isPushingDaytona) || (executionEngine === 'webcontainer' && isStartingServer);

    const terminalPanelStyle: React.CSSProperties = !isTerminalOpen ? { display: 'none' } : previewFullscreen ? {
        position: 'fixed', bottom: 12, left: '50%', transform: 'translateX(-50%)',
        width: 'min(1100px, 94vw)', height: 240, zIndex: MAX_LAYER,
        background: VS.sidebarBg, border: `1px solid ${VS.borderStrong}`, borderRadius: 6,
        boxShadow: '0 8px 24px rgba(0,0,0,0.6)', overflow: 'hidden',
        display: 'flex', flexDirection: 'column',
    } : {
        display: 'flex', flexDirection: 'column', flexShrink: 0, background: VS.sidebarBg, overflow: 'hidden', minWidth: 0,
        height: termCollapsed ? 28 : bottomSplit.size,
        maxHeight: termCollapsed ? 28 : 'calc(100% - 140px)',
    };

    const headerNode = (
        <>
            <Menubar menus={menus} onCommandPalette={() => setCmdOpen(true)} rightSlot={
                <>
                    <button onClick={handleRunCode} disabled={!bootComplete || isRunningAny}
                        title={mobileFramework === 'expo' ? 'Start Expo Tunnel (Ctrl+Enter)' : 'Run Code (Ctrl+Enter)'}
                        style={{ background: '#94c73d', border: 'none', color: '#073f4e', cursor: (!bootComplete || isRunningAny) ? 'wait' : 'pointer', padding: '3px 10px', borderRadius: 3, fontSize: 11.5, fontWeight: 800, display: 'flex', alignItems: 'center', gap: 5, flexShrink: 0, opacity: bootComplete ? 1 : 0.6 }}>
                        {isRunningAny ? <Loader2 size={12} className="mlab-spin" /> : mobileFramework === 'expo' ? <QrCode size={12} /> : <Play size={12} fill="#073f4e" />}
                        <span className="ap-hide-mobile">{isRunningAny ? 'Running…' : mobileFramework === 'expo' ? 'Expo QR' : 'Run'}</span>
                    </button>
                    {!readOnly && mobileFramework !== 'bare-rn' && (
                        <button onClick={pushToDaytona} disabled={!bootComplete || isPushingDaytona} title="Push to Daytona (Ctrl+Shift+G)"
                            style={{ background: VS.borderStrong, border: `1px solid ${VS.border}`, color: VS.text, cursor: (!bootComplete || isPushingDaytona) ? 'wait' : 'pointer', padding: '3px 10px', borderRadius: 3, fontSize: 11.5, fontWeight: 600, display: 'flex', alignItems: 'center', gap: 5, flexShrink: 0, opacity: bootComplete ? 1 : 0.6 }}>
                            {isPushingDaytona ? <Loader2 size={12} className="mlab-spin" /> : <CloudUpload size={12} color="#94c73d" />}
                            <span className="ap-hide-mobile">{isPushingDaytona ? 'Pushing…' : queuedDaytonaPush ? 'Queued' : 'Push'}</span>
                        </button>
                    )}
                    <button onClick={() => setIsMaximized(v => !v)} title={isMaximized ? 'Exit fullscreen' : 'Fullscreen'} aria-label="Toggle fullscreen IDE"
                        style={{ background: 'transparent', border: 'none', color: VS.text, cursor: 'pointer', padding: 4, display: 'flex', alignItems: 'center', flexShrink: 0 }}>
                        {isMaximized ? <Minimize size={14} /> : <Maximize size={14} />}
                    </button>
                </>
            } />
            {!isOnline && (
                <div style={{ background: '#fef3c7', color: '#92400e', padding: '3px 12px', fontSize: 11, fontWeight: 600, display: 'flex', alignItems: 'center', gap: 6, flexShrink: 0 }}>
                    <WifiOff size={11} /> You are offline — drafts are saving locally and will sync when you reconnect.
                </div>
            )}
            {readOnly && (
                <div style={{ background: '#ef4444', color: '#fff', padding: '3px 12px', fontSize: 11, fontWeight: 600, flexShrink: 0 }}>
                    GRADING MODE — editor is locked for review only.
                </div>
            )}
        </>
    );

    const bootHeaderNode = (
        <div style={{ background: VS.menubarBg, color: VS.text, padding: '0 16px', height: 30, display: 'flex', alignItems: 'center', gap: 8, fontSize: 12.5, borderBottom: `1px solid ${VS.editorBg}`, flexShrink: 0 }}>
            <Loader2 size={14} className="mlab-spin" />
            <span>Loading project…</span>
        </div>
    );

    const bootSpinnerNode = (
        <div style={{ flex: 1, display: 'flex', flexDirection: 'column', alignItems: 'center', justifyContent: 'center', gap: 16, background: VS.editorBg, minHeight: 200 }}>
            <Loader2 size={42} className="mlab-spin" style={{ color: VS.accent }} />
            <div style={{ color: VS.textBright, fontSize: 15, fontWeight: 600 }}>Loading your project…</div>
            <div style={{ color: VS.textDim, fontSize: 12.5, textAlign: 'center', maxWidth: 360, lineHeight: 1.5 }}>
                Fetching your most recent code from the cloud. The editor will open as soon as it arrives.
            </div>
        </div>
    );

    const sidebarWidthCss = sideSplit.collapsed ? 0 : sideSplit.size;

    return (
        <div ref={containerRef} className={anyDragging ? 'mlab-dragging' : undefined} style={containerStyle}>
            <style>{`
                @keyframes spin { to { transform: rotate(360deg); } }
                .mlab-spin { animation: spin 1s linear infinite; }

                /* ── Sashes: 1px visible line, 9px invisible hit area, VS Code style hover ── */
                .mlab-sash { position: relative; flex: 0 0 auto; z-index: 30; touch-action: none; outline: none; background: transparent; }
                .mlab-sash-x { width: 1px; cursor: col-resize; }
                .mlab-sash-y { height: 1px; cursor: row-resize; }
                .mlab-sash::after { content: ''; position: absolute; }
                .mlab-sash-x::after { top: 0; bottom: 0; left: -4px; width: 9px; }
                .mlab-sash-y::after { left: 0; right: 0; top: -4px; height: 9px; }
                .mlab-sash::before { content: ''; position: absolute; background: ${VS.borderStrong}; transition: background 100ms linear; }
                .mlab-sash-x::before { top: 0; bottom: 0; left: 0; width: 1px; }
                .mlab-sash-y::before { left: 0; right: 0; top: 0; height: 1px; }
                .mlab-sash:hover::before { background: ${VS.accent}; transition-delay: 150ms; }
                .mlab-sash-x:hover::before, .mlab-sash-x.active::before, .mlab-sash-x:focus-visible::before { left: -1px; width: 3px; }
                .mlab-sash-y:hover::before, .mlab-sash-y.active::before, .mlab-sash-y:focus-visible::before { top: -1px; height: 3px; }
                .mlab-sash.active::before, .mlab-sash:focus-visible::before { background: ${VS.accent}; transition-delay: 0s; }

                /* While dragging, iframes must not swallow pointer events. */
                .mlab-dragging iframe { pointer-events: none !important; }
                .mlab-dragging { user-select: none; }

                .mlab-tab:hover .mlab-tab-close { opacity: 1 !important; }
                .mlab-tab-close:hover { background: rgba(255,255,255,0.12) !important; border-radius: 3px; }

                .sp-wrapper {
                    display: flex !important; flex-direction: column !important; flex: 1 1 0% !important;
                    height: 100% !important; max-height: 100% !important; min-height: 0 !important;
                    width: 100% !important; max-width: 100% !important; min-width: 0 !important; overflow: hidden !important;
                }
                .sp-layout, .sp-stack {
                    height: 100% !important; max-height: 100% !important; min-height: 0 !important;
                    width: 100% !important; max-width: 100% !important; min-width: 0 !important; overflow: hidden !important;
                }
                .sp-editor, .sp-code-editor { height: 100% !important; width: 100% !important; max-width: 100% !important; min-width: 0 !important; }
                .sp-tabs { display: none !important; }
            `}</style>

            <input id="mlab-zip-import" type="file" accept=".zip" hidden onChange={handleFileSelect} />

            {bootComplete ? headerNode : bootHeaderNode}

            {bootComplete ? (
                <SandpackProvider
                    key={runId}
                    template={resolveSandpackTemplate(template)}
                    files={lockedFiles}
                    theme="dark"
                    options={{ autorun: false, autoReload: false }}
                >
                    {/* Vertical stack: [main row] / sash / [terminal] */}
                    <div ref={bottomSplit.containerRef} style={{ flex: 1, display: 'flex', flexDirection: 'column', minHeight: 0, minWidth: 0 }}>

                        {/* MAIN ROW: activity bar | sidebar | sash | (editor | sash | preview) */}
                        <div ref={sideSplit.containerRef} style={{ flex: '1 1 0', display: 'flex', minHeight: 120, minWidth: 0, overflow: 'hidden' }}>
                            <ActivityBar
                                active={activeView}
                                panelOpen={sidebarOpen}
                                onChange={(v) => {
                                    if (v === activeView && sidebarOpen) setSideCollapsed(true);
                                    else { setActiveView(v); setSideCollapsed(false); }
                                }}
                            />

                            <div style={{ width: sidebarWidthCss, maxWidth: 'calc(100% - 48px - 280px)', flex: '0 0 auto', minWidth: 0, display: sidebarOpen ? 'flex' : 'none', flexDirection: 'column', overflow: 'hidden', background: VS.sidebarBg }}>
                                {activeView === 'explorer' && (
                                    <Explorer readOnly={readOnly} activeFile={activeTab} onOpen={handleOpenFile} onAddTab={handleAddTab} onRemoveTab={handleRemoveTab} onRenameTab={handleRenameTab} onFileOpsNotify={handleFileOpsNotify} onSensitiveFileDetected={queueEnvConsent} notify={notify} />
                                )}
                                {activeView === 'search' && <SearchView onOpen={handleOpenFile} />}
                                {activeView === 'scm' && <SCMView onPush={pushToDaytona} isPushing={isPushingDaytona} />}
                                {activeView === 'run' && <RunView onRun={handleRunCode} onShowTerminal={handleOpenTerminal} mobileFramework={mobileFramework} />}
                            </div>
                            <Sash axis="x" dragging={sideSplit.dragging} handleProps={sideSplit.handleProps} label="Resize sidebar" />

                            <div style={{ flex: 1, minWidth: 0, display: 'flex', flexDirection: 'column', overflow: 'hidden' }}>
                                <div ref={rightSplit.containerRef} style={{ flex: 1, display: 'flex', minHeight: 0, minWidth: 0, overflow: 'hidden' }}>

                                    {/* EDITOR COLUMN */}
                                    <div style={{ flex: '1 1 0', minWidth: 0, display: 'flex', flexDirection: 'column', overflow: 'hidden' }}>
                                        <EditorTabs open={openTabs} active={activeTab} onSelect={setActiveTab} onClose={handleRemoveTab} />
                                        <Breadcrumbs path={activeTab} />
                                        <div style={{ flex: 1, minHeight: 0, minWidth: 0, position: 'relative', background: VS.editorBg, overflow: 'hidden', width: '100%' }}>
                                            {activeTab ? (
                                                <div style={{ position: 'absolute', inset: 0 }}>
                                                    <ActiveEditorSurface activeTab={activeTab} readOnly={readOnly} />
                                                </div>
                                            ) : (
                                                <div style={{ position: 'absolute', inset: 0, display: 'flex', alignItems: 'center', justifyContent: 'center', flexDirection: 'column', gap: 8, color: VS.textDim, fontSize: 13 }}>
                                                    <FilePlus size={32} opacity={0.3} />
                                                    <div>Open a file from the Explorer to start editing</div>
                                                </div>
                                            )}
                                        </div>
                                    </div>

                                    <Sash axis="x" dragging={rightSplit.dragging} handleProps={rightSplit.handleProps} label="Resize preview" />

                                    {/* PREVIEW COLUMN */}
                                    <div style={{ width: rightSplit.collapsed ? 0 : rightSplit.size, minWidth: 0, maxWidth: 'calc(100% - 241px)', flex: '0 1 auto', display: 'flex', flexDirection: 'column', overflow: 'hidden', visibility: rightSplit.collapsed ? 'hidden' : 'visible' }}>
                                        <PreviewPanel
                                            src={previewSrc}
                                            srcDoc={previewSrcDoc}
                                            reloadKey={iframeKey}
                                            onRefresh={() => { setIframeKey(k => k + 1); if (executionEngine === 'local-browser') setLocalHtmlSrcDoc(buildLocalHtmlBundle(latestFrontendFilesRef.current, safeBlockId)); }}
                                            onRun={handleRunCode}
                                            isRunning={isRunningAny}
                                            statusText={statusText}
                                            onFullscreenChange={setPreviewFullscreen}
                                            header={headerNode}
                                            mobileFramework={mobileFramework}
                                            readOnly={readOnly}
                                            expoTunnelUrl={expoTunnelUrl}
                                            onCopyText={copyToClipboard}
                                        />
                                    </div>
                                </div>
                            </div>
                        </div>

                        {/* TERMINAL */}
                        {isTerminalOpen && !previewFullscreen && (
                            <Sash axis="y" dragging={bottomSplit.dragging} handleProps={bottomSplit.handleProps} label="Resize terminal panel" />
                        )}
                        <div style={terminalPanelStyle}>
                            <div style={{ padding: '0 8px', background: VS.editorBg, display: 'flex', alignItems: 'center', gap: 6, flexShrink: 0, height: 28, width: '100%', boxSizing: 'border-box', overflow: 'hidden' }}>
                                <button onClick={() => { setActiveTerminalTab('logs'); setTermCollapsed(false); }}
                                    style={{ background: activeTerminalTab === 'logs' ? VS.borderStrong : 'transparent', border: 'none', color: activeTerminalTab === 'logs' ? VS.textBright : VS.textDim, cursor: 'pointer', display: 'flex', alignItems: 'center', gap: 5, padding: '3px 10px', borderRadius: 3, fontSize: 11.5, fontWeight: 600, flexShrink: 0 }}>
                                    <ScrollText size={12} /> Logs
                                </button>
                                <button onClick={() => { setActiveTerminalTab('shell'); setTermCollapsed(false); setTimeout(() => shellXtermRef.current?.focus(), 40); }}
                                    style={{ background: activeTerminalTab === 'shell' ? VS.borderStrong : 'transparent', border: 'none', color: activeTerminalTab === 'shell' ? VS.textBright : VS.textDim, cursor: 'pointer', display: 'flex', alignItems: 'center', gap: 5, padding: '3px 10px', borderRadius: 3, fontSize: 11.5, fontWeight: 600, flexShrink: 0 }}>
                                    <SquareTerminal size={12} /> Shell
                                </button>

                                <div style={{ width: 1, height: 14, background: VS.borderStrong, margin: '0 2px', flexShrink: 0 }} />

                                {!readOnly && (
                                    <>
                                        <button
                                            onClick={() => sendQuickTerminalCommand('npm install ', false)}
                                            title="Install an npm package in Shell"
                                            style={{ background: 'transparent', border: `1px solid ${VS.borderStrong}`, color: '#38bdf8', cursor: 'pointer', display: 'flex', alignItems: 'center', gap: 4, padding: '2px 7px', borderRadius: 3, fontSize: 11, flexShrink: 0, whiteSpace: 'nowrap' }}
                                        >
                                            <PackagePlus size={11} /> npm install
                                        </button>
                                        <button
                                            onClick={() => sendQuickTerminalCommand('npm run dev', true)}
                                            title={mobileFramework === 'expo' ? 'Start Expo Tunnel' : 'Start dev server / run project'}
                                            style={{ background: 'transparent', border: `1px solid ${VS.borderStrong}`, color: '#94c73d', cursor: 'pointer', display: 'flex', alignItems: 'center', gap: 4, padding: '2px 7px', borderRadius: 3, fontSize: 11, flexShrink: 0, whiteSpace: 'nowrap' }}
                                        >
                                            <Play size={10} /> {mobileFramework === 'expo' ? 'expo start' : 'npm run dev'}
                                        </button>
                                    </>
                                )}
                                <button
                                    onClick={() => sendQuickTerminalCommand('help', true)}
                                    title="Show terminal commands & instructions"
                                    style={{ background: 'transparent', border: 'none', color: VS.textDim, cursor: 'pointer', display: 'flex', alignItems: 'center', gap: 4, padding: '2px 6px', borderRadius: 3, fontSize: 11, flexShrink: 0 }}
                                >
                                    <HelpCircle size={12} /> Help
                                </button>

                                <div style={{ flex: 1 }} />
                                <button
                                    onClick={() => {
                                        if (activeTerminalTab === 'logs') debugXtermRef.current?.clear();
                                        else shellXtermRef.current?.clear();
                                    }}
                                    title="Clear active terminal" aria-label="Clear active terminal"
                                    style={{ background: 'transparent', border: 'none', color: VS.textDim, cursor: 'pointer', display: 'flex', padding: 3 }}
                                >
                                    <Trash2 size={12} />
                                </button>
                                <button onClick={toggleTermCollapsed} title={termCollapsed ? 'Expand' : 'Collapse'} aria-label={termCollapsed ? 'Expand terminal' : 'Collapse terminal'} style={{ background: 'transparent', border: 'none', color: VS.textDim, cursor: 'pointer', display: 'flex', padding: 3 }}>
                                    {termCollapsed ? <ChevronUp size={14} /> : <ChevronDown size={14} />}
                                </button>
                                <button onClick={() => setIsTerminalOpen(false)} title="Close Panel" aria-label="Close terminal panel" style={{ background: 'transparent', border: 'none', color: VS.textDim, cursor: 'pointer', display: 'flex', padding: 3 }}>
                                    <X size={14} />
                                </button>
                            </div>
                            <div
                                onClick={() => activeTerminalTab === 'shell' && shellXtermRef.current?.focus()}
                                style={{ flex: 1, position: 'relative', overflow: 'hidden', minHeight: 0, display: termCollapsed ? 'none' : 'block', width: '100%' }}
                            >
                                <div style={{ position: 'absolute', inset: 0, padding: 8, background: '#0f172a', visibility: activeTerminalTab === 'logs' ? 'visible' : 'hidden', pointerEvents: activeTerminalTab === 'logs' ? 'auto' : 'none' }}>
                                    <div ref={debugTerminalRef} style={{ width: '100%', height: '100%', minHeight: 10, display: 'block' }} />
                                </div>
                                <div style={{ position: 'absolute', inset: 0, padding: 8, background: '#0f172a', visibility: activeTerminalTab === 'shell' ? 'visible' : 'hidden', pointerEvents: activeTerminalTab === 'shell' ? 'auto' : 'none' }}>
                                    <div ref={shellTerminalRef} style={{ width: '100%', height: '100%', minHeight: 10, display: 'block' }} />
                                </div>
                            </div>
                        </div>
                    </div>

                    <ActiveFileSync path={activeTab} installPkgRef={installPkgRef} />
                    {!readOnly && wcReady && <WebContainerSyncBridge wcInstance={wcInstance} blockId={safeBlockId} canonicalKeysRef={canonicalKeysRef} onSensitiveFileDetected={queueEnvConsent} readOnly={readOnly} />}
                    <StateHarvester
                        readOnly={readOnly}
                        onChange={handleFilesChange}
                        onLiveFiles={handleLiveFilesUpdate}
                        envConsentRef={envConsentRef}
                    />
                </SandpackProvider>
            ) : bootSpinnerNode}

            <StatusBar
                engine={executionEngine}
                mobileFramework={mobileFramework}
                online={isOnline}
                bootComplete={bootComplete}
                loadingCloud={loadingCloudSnapshot}
                saving={saving}
                saved={justSaved}
                dirty={dirty}
                port={assignedPort}
                files={Object.keys(latestFrontendFilesRef.current).length}
                isTerminalOpen={isTerminalOpen}
                onToggleTerminal={toggleTerminal}
            />

            <CommandPalette open={cmdOpen} commands={paletteCommands} onClose={() => setCmdOpen(false)} />

            {/* IMPORT PROCESSING OVERLAY */}
            {importingStatus && createPortal(
                <div style={{ position: 'fixed', inset: 0, zIndex: MAX_LAYER, background: 'rgba(15, 23, 42, 0.88)', display: 'flex', alignItems: 'center', justifyContent: 'center' }}>
                    <div role="status" aria-live="polite" style={{ background: VS.sidebarBg, border: `1px solid ${VS.borderStrong}`, borderTop: '4px solid #94c73d', borderRadius: 8, width: '100%', maxWidth: 400, padding: 28, textAlign: 'center', boxShadow: '0 25px 50px rgba(0,0,0,0.6)' }}>
                        <Loader2 size={36} className="mlab-spin" color="#94c73d" style={{ margin: '0 auto 14px' }} />
                        <div style={{ color: '#f8fafc', fontSize: 16, fontWeight: 700, marginBottom: 6 }}>
                            Importing Project
                        </div>
                        <div style={{ color: '#94a3b8', fontSize: 13 }}>
                            {importingStatus}
                        </div>
                    </div>
                </div>,
                portalTarget || document.body
            )}

            {/* ENV CONSENT MODAL */}
            {pendingEnvQueue.length > 0 && createPortal(
                <div style={{ position: 'fixed', inset: 0, zIndex: MAX_LAYER, background: 'rgba(15, 23, 42, 0.85)', display: 'flex', alignItems: 'center', justifyContent: 'center' }}>
                    <div role="dialog" aria-modal="true" style={{ background: VS.sidebarBg, border: `1px solid ${VS.borderStrong}`, borderRadius: 8, width: '100%', maxWidth: 480, padding: 24, boxShadow: '0 25px 50px rgba(0,0,0,0.5)' }}>
                        <div style={{ display: 'flex', alignItems: 'center', gap: 10, marginBottom: 12 }}>
                            <div style={{ background: '#fef3c7', padding: 8, borderRadius: 6 }}><ShieldAlert size={22} color="#d97706" /></div>
                            <h3 style={{ margin: 0, color: '#f8fafc', fontSize: 18, textTransform: 'uppercase' }}>Sensitive File Detected</h3>
                        </div>
                        <p style={{ color: '#cbd5e1', fontSize: 14, lineHeight: 1.5, marginBottom: 16 }}>
                            You created or imported <strong style={{ color: '#38bdf8' }}>"{pendingEnvQueue[0].path}"</strong>, which may contain secrets.
                        </p>
                        <div style={{ background: '#0f172a', padding: 12, border: `1px solid ${VS.borderStrong}`, borderRadius: 6, marginBottom: 20, fontSize: 12.5, color: '#94a3b8', lineHeight: 1.5 }}>
                            <div style={{ color: '#f8fafc', fontWeight: 'bold', marginBottom: 4 }}>How should this file be saved?</div>
                            <ul style={{ margin: '4px 0 0 16px', padding: 0 }}>
                                <li><strong style={{ color: '#38bdf8' }}>Save to Database:</strong> Store in Firestore (visible to assessors).</li>
                                <li><strong style={{ color: '#e2e8f0' }}>Keep Local Only:</strong> Saved in this browser only.</li>
                            </ul>
                        </div>
                        <div style={{ display: 'flex', gap: 10, justifyContent: 'flex-end' }}>
                            <button onClick={() => resolveEnvConsent('local')} style={{ padding: '8px 16px', background: 'transparent', color: '#94a3b8', border: `1px solid ${VS.borderStrong}`, cursor: 'pointer', fontWeight: 'bold', fontSize: 13, borderRadius: 4 }}>Keep Local Only</button>
                            <button onClick={() => resolveEnvConsent('saved')} style={{ padding: '8px 16px', background: '#38bdf8', color: '#0f172a', border: 'none', cursor: 'pointer', fontWeight: 'bold', fontSize: 13, borderRadius: 4 }}>Save to Database</button>
                        </div>
                    </div>
                </div>,
                portalTarget || document.body
            )}

            {/* GITHUB MODAL */}
            {showGithubModal && createPortal(
                <div style={{ position: 'fixed', inset: 0, zIndex: MAX_LAYER, background: 'rgba(15, 23, 42, 0.8)', display: 'flex', alignItems: 'center', justifyContent: 'center' }}
                    onKeyDown={(e) => { if (e.key === 'Escape' && !isFetchingGithub) setShowGithubModal(false); if (e.key === 'Enter' && githubUrl && !isFetchingGithub) handleGithubImport(); }}>
                    <div role="dialog" aria-modal="true" style={{ background: VS.sidebarBg, padding: 24, borderRadius: 8, width: '100%', maxWidth: 420, border: `1px solid ${VS.borderStrong}`, boxShadow: '0 25px 50px rgba(0,0,0,0.5)' }}>
                        <h3 style={{ color: '#fff', margin: '0 0 10px 0', display: 'flex', alignItems: 'center', gap: 8 }}><Github size={20} /> Import from GitHub</h3>
                        <p style={{ color: '#94a3b8', fontSize: 13, marginBottom: 15 }}>Enter a public GitHub repo URL. This will overwrite your current project.</p>
                        <input autoFocus type="text" placeholder="https://github.com/user/repo" value={githubUrl} onChange={(e) => setGithubUrl(e.target.value)}
                            style={{ width: '100%', boxSizing: 'border-box', padding: 10, background: VS.editorBg, border: `1px solid ${VS.borderStrong}`, color: '#fff', borderRadius: 4, marginBottom: 20, fontSize: 14, outline: 'none' }} />
                        <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 10 }}>
                            <button onClick={() => setShowGithubModal(false)} disabled={isFetchingGithub} style={{ padding: '8px 16px', background: 'transparent', color: '#cbd5e1', border: 'none', cursor: 'pointer', fontWeight: 'bold' }}>Cancel</button>
                            <button onClick={handleGithubImport} disabled={isFetchingGithub || !githubUrl} style={{ padding: '8px 16px', background: '#3b82f6', color: '#fff', border: 'none', borderRadius: 4, cursor: 'pointer', fontWeight: 'bold', display: 'flex', alignItems: 'center', gap: 6, opacity: (isFetchingGithub || !githubUrl) ? 0.5 : 1 }}>
                                {isFetchingGithub ? <Loader2 size={14} className="mlab-spin" /> : <Download size={14} />}
                                {isFetchingGithub ? 'Pulling...' : 'Import Repo'}
                            </button>
                        </div>
                    </div>
                </div>,
                portalTarget || document.body
            )}

            {/* ZIP OVERWRITE CONFIRMATION */}
            {pendingZipFile && createPortal(
                <div style={{ position: 'fixed', inset: 0, zIndex: MAX_LAYER, background: 'rgba(15, 23, 42, 0.8)', display: 'flex', alignItems: 'center', justifyContent: 'center' }}
                    onKeyDown={(e) => { if (e.key === 'Escape') setPendingZipFile(null); }}>
                    <div role="alertdialog" aria-modal="true" style={{ background: 'white', borderRadius: 8, width: '100%', maxWidth: 420, borderTop: '5px solid #d97706', boxShadow: '0 25px 50px rgba(0,0,0,0.5)', overflow: 'hidden' }}>
                        <div style={{ padding: '24px 24px 16px', textAlign: 'center', background: '#fffbeb', borderBottom: '1px solid #fde68a' }}>
                            <div style={{ display: 'inline-flex', padding: 12, background: 'white', border: '1px solid #d97706', borderRadius: 4, marginBottom: 12 }}><AlertTriangle size={28} color="#d97706" /></div>
                            <div style={{ fontSize: 12, fontWeight: 'bold', color: '#d97706', letterSpacing: '0.1em', textTransform: 'uppercase' }}>WARNING</div>
                        </div>
                        <div style={{ padding: 24, textAlign: 'center' }}>
                            <h3 style={{ margin: '0 0 12px 0', color: '#0f172a', fontSize: 18, textTransform: 'uppercase' }}>Overwrite Existing Code?</h3>
                            <p style={{ margin: '0 0 24px 0', fontSize: 14, color: '#475569', lineHeight: 1.5 }}>Importing this ZIP will completely replace your current project files. This action cannot be undone.</p>
                            <div style={{ display: 'flex', gap: 12, justifyContent: 'center' }}>
                                <button autoFocus onClick={() => setPendingZipFile(null)} style={{ flex: 1, padding: '10px 16px', background: 'white', color: '#64748b', border: '1px solid #cbd5e1', cursor: 'pointer', fontWeight: 'bold', borderRadius: 4, textTransform: 'uppercase' }}>Cancel</button>
                                <button onClick={confirmZipImport} style={{ flex: 1, padding: '10px 16px', background: '#d97706', color: 'white', border: 'none', borderRadius: 4, cursor: 'pointer', fontWeight: 'bold', textTransform: 'uppercase' }}>Yes, Import</button>
                            </div>
                        </div>
                    </div>
                </div>,
                portalTarget || document.body
            )}
        </div>
    );
};

export default CodeSandboxPlayer;



// // src/components/common/CodeSandboxPlayer/CodeSandboxPlayer.tsx

// import React, { useState, useEffect, useLayoutEffect, useRef, useMemo, useCallback } from 'react';
// import {
//     Play, Loader2, Trash2, Pencil, FilePlus, Download, Github,
//     RefreshCw, AlertTriangle, ScrollText, SquareTerminal,
//     ShieldAlert, CloudUpload, WifiOff, Cpu, Cloud, Files, Search, GitBranch,
//     ChevronRight, ChevronDown, ChevronUp, FolderPlus, FileJson, FileImage,
//     FileText, FileType2, FileLock, FileCog, Folder, FolderOpen, X, Wifi,
//     CheckCircle2, Smartphone, Tablet, Monitor, RotateCw,
//     Copy, Maximize2, Minimize2, Maximize, Minimize, PackagePlus, HelpCircle,
// } from 'lucide-react';
// import {
//     SandpackProvider, SandpackCodeEditor, useSandpack,
// } from "@codesandbox/sandpack-react";
// import { useToast } from '../Toast/Toast';
// import JSZip from 'jszip';
// import { Terminal } from 'xterm';
// import { FitAddon } from 'xterm-addon-fit';
// import 'xterm/css/xterm.css';
// import { getWebContainer } from './webcontainerManager';
// import type { FileSystemTree, WebContainer, WebContainerProcess } from '@webcontainer/api';
// import { createPortal } from 'react-dom';
// import { collection, addDoc, serverTimestamp } from 'firebase/firestore';
// import { getAnalytics, logEvent } from 'firebase/analytics';
// import { trace } from 'firebase/performance';
// import { getStorage, ref as fbStorageRef, getBytes, uploadBytes, deleteObject } from 'firebase/storage';
// import { getFunctions, httpsCallable } from 'firebase/functions';
// import { db, perf } from '../../../lib/firebase';

// // ════════════════════════════════════════════════════════════════════════════
// // TYPES
// // ════════════════════════════════════════════════════════════════════════════
// export interface SandboxFileMap { [path: string]: string; }
// export interface SandboxBlock {
//     id: string; title?: string; template?: string; question?: string;
//     initialFiles?: SandboxFileMap; initialFilesStoragePath?: string;
// }
// export interface SandboxAnswerPayload {
//     snapshot?: string | SandboxFileMap;
//     dependencies?: Record<string, string>;
//     immediate?: boolean; lastSavedAt?: string; storagePath?: string;
// }
// export interface CodeSandboxPlayerProps {
//     block: SandboxBlock;
//     learnerAns: SandboxAnswerPayload | null | undefined;
//     onChange?: (answer: SandboxAnswerPayload) => void | Promise<void>;
//     readOnly?: boolean;
//     portalTarget?: HTMLElement;
//     submissionId?: string;
//     /** Height of the inline (non-maximized) IDE. Default 750px. */
//     height?: number | string;
// }
// type ExecutionEngine = 'local-browser' | 'webcontainer' | 'daytona';

// const MAX_LAYER = 2147483647;

// // ════════════════════════════════════════════════════════════════════════════
// // INDEXEDDB OFFLINE DRAFT STORE
// // ════════════════════════════════════════════════════════════════════════════
// const IDB_NAME = 'mlab_offline_sandboxes';
// const IDB_STORE = 'drafts';
// const openDraftDb = (): Promise<IDBDatabase | null> =>
//     new Promise((resolve) => {
//         if (typeof indexedDB === 'undefined') return resolve(null);
//         try {
//             const req = indexedDB.open(IDB_NAME, 1);
//             req.onupgradeneeded = () => {
//                 if (!req.result.objectStoreNames.contains(IDB_STORE)) req.result.createObjectStore(IDB_STORE);
//             };
//             req.onsuccess = () => resolve(req.result);
//             req.onerror = () => resolve(null);
//         } catch { resolve(null); }
//     });
// const saveOfflineDraft = async (key: string, payload: { files: Record<string, string>; dirty: boolean; updatedAt: string }): Promise<void> => {
//     const idb = await openDraftDb(); if (!idb) return;
//     return new Promise((resolve) => {
//         try {
//             const tx = idb.transaction(IDB_STORE, 'readwrite');
//             tx.objectStore(IDB_STORE).put(payload, key);
//             tx.oncomplete = () => { idb.close(); resolve(); };
//             tx.onerror = () => { idb.close(); resolve(); };
//             tx.onabort = () => { idb.close(); resolve(); };
//         } catch { resolve(); }
//     });
// };
// const loadOfflineDraft = async (key: string): Promise<{ files: Record<string, string>; dirty: boolean; updatedAt: string } | null> => {
//     const idb = await openDraftDb(); if (!idb) return null;
//     return new Promise((resolve) => {
//         try {
//             const tx = idb.transaction(IDB_STORE, 'readonly');
//             const req = tx.objectStore(IDB_STORE).get(key);
//             req.onsuccess = () => { idb.close(); resolve(req.result || null); };
//             req.onerror = () => { idb.close(); resolve(null); };
//         } catch { resolve(null); }
//     });
// };

// // ════════════════════════════════════════════════════════════════════════════
// // TELEMETRY (best-effort, rate-limited so a crash loop can't flood Firestore)
// // ════════════════════════════════════════════════════════════════════════════
// let crashReportsThisSession = 0;
// const MAX_CRASH_REPORTS = 25;
// const reportSandboxCrash = async (errorName: string, errorMessage: string, errorStack?: string, extraCtx?: Record<string, any>) => {
//     if (crashReportsThisSession++ >= MAX_CRASH_REPORTS) return;
//     try { const analytics = getAnalytics(); logEvent(analytics, 'exception', { description: `[CodeSandbox:${errorName}] ${errorMessage}`.substring(0, 100), fatal: false }); } catch { }
//     try {
//         await addDoc(collection(db, 'system_crashes'), {
//             errorName: `CodeSandboxPlayer: ${errorName}`, errorMessage: errorMessage || 'Unknown IDE Exception',
//             errorStack: errorStack || '', componentStack: 'CodeSandboxPlayer Component', url: window.location.href,
//             userAgent: navigator.userAgent, extraContext: extraCtx || {}, timestamp: serverTimestamp(),
//             createdAt: new Date().toISOString(),
//         });
//     } catch { /* telemetry is best-effort */ }
// };
// const measurePerformance = async <T,>(traceName: string, asyncFn: () => Promise<T>, attributes?: Record<string, string>): Promise<T> => {
//     if (!perf) return await asyncFn();
//     let customTrace: ReturnType<typeof trace> | null = null;
//     try {
//         customTrace = trace(perf, traceName);
//         if (attributes) Object.entries(attributes).forEach(([k, v]) => { if (v !== undefined && v !== null) customTrace!.putAttribute(k, String(v).slice(0, 100)); });
//         customTrace.start();
//     } catch { customTrace = null; }
//     try { const r = await asyncFn(); try { customTrace?.stop(); } catch { } return r; }
//     catch (e: any) { try { customTrace?.putAttribute('has_error', 'true'); customTrace?.stop(); } catch { } throw e; }
// };

// // ════════════════════════════════════════════════════════════════════════════
// // UTILITIES, ASSET OPTIMIZERS & PLACEHOLDERS
// // ════════════════════════════════════════════════════════════════════════════
// const sanitizeBlockId = (id: string | undefined): string => {
//     const clean = String(id || '').replace(/[^a-zA-Z0-9_-]/g, '');
//     return clean || 'mlab-default';
// };
// const isSensitivePath = (relPath: string) => {
//     const fn = relPath.split('/').filter(Boolean).pop() || '';
//     return fn === '.env' || fn.startsWith('.env.');
// };
// const envConsentKey = (blockId: string, path: string) => `mlab_env_consent_${blockId}_${path}`;
// const envContentKey = (blockId: string, path: string) => `mlab_env_local_${blockId}_${path}`;
// const loadLocalOnlyEnvFiles = (blockId: string): Record<string, string> => {
//     const out: Record<string, string> = {};
//     try {
//         const prefix = `mlab_env_local_${blockId}_`;
//         for (let i = 0; i < localStorage.length; i++) {
//             const key = localStorage.key(i)!;
//             if (key.startsWith(prefix)) { const p = key.slice(prefix.length); const v = localStorage.getItem(key); if (v !== null) out[p] = v; }
//         }
//     } catch { }
//     return out;
// };

// const SYNC_IGNORE_SEGMENTS = ['node_modules', '.git', 'dist', '.next', '.bin', '.vite', '.cache', '.npm-cache', '__MACOSX'];
// const SYNC_IGNORE_FILES = ['package-lock.json', 'yarn.lock', 'pnpm-lock.yaml', '.DS_Store', 'Thumbs.db'];
// // .pdf / .mp4 / .mov kept out of SYNC_IGNORE_EXTS so they reach size checks & asset reporting instead of vanishing silently
// const SYNC_IGNORE_EXTS = ['.psd', '.ai', '.xd', '.sketch', '.fig', '.zip', '.rar', '.tar', '.gz', '.7z'];
// const ZIP_BAD_SEGMENTS = new Set(['__MACOSX', 'node_modules', '.git', 'dist', '.next', '.vite', '.cache']);

// const shouldIgnorePath = (relPath: string) => {
//     const parts = relPath.split('/').filter(Boolean);
//     if (parts.some(p => SYNC_IGNORE_SEGMENTS.includes(p))) return true;
//     const fn = parts[parts.length - 1] || '';
//     if (fn.startsWith('._')) return true;
//     if (SYNC_IGNORE_FILES.includes(fn)) return true;
//     if (SYNC_IGNORE_EXTS.some(ext => fn.toLowerCase().endsWith(ext))) return true;
//     return false;
// };

// const makeWellFormed = (str: string): string => {
//     if (typeof (str as any).toWellFormed === 'function') return (str as any).toWellFormed();
//     return str.replace(/[\uD800-\uDBFF](?![\uDC00-\uDFFF])|([^\uD800-\uDBFF]|^)[\uDC00-\uDFFF]/g, '$1\uFFFD');
// };

// const BINARY_EXTS = [
//     '.png', '.jpg', '.jpeg', '.gif', '.ico', '.webp', '.bmp', '.avif', '.tiff',
//     '.woff', '.woff2', '.ttf', '.otf', '.eot',
//     '.mp3', '.wav', '.ogg', '.oga', '.opus', '.m4a', '.aac', '.flac', '.weba',
//     '.mp4', '.mov', '.webm', '.pdf', '.wasm',
//     '.docx', '.xlsx', '.pptx', '.docm', '.xlsm', '.pptm', '.doc', '.xls', '.ppt', '.odt', '.ods', '.odp',
// ];
// const BASE64_PREFIX = '__mlab_base64__';

// // ── Import & Snapshot Budgets ──
// const MAX_TEXT_BYTES = 1 * 1024 * 1024;       // 1 MB per text file
// const MAX_BINARY_BYTES = 8 * 1024 * 1024;     // 8 MB raw per binary after optimization
// const MAX_TOTAL_BYTES = 20 * 1024 * 1024;     // 20 MB raw total workspace
// const MAX_TEXT_CHARS = 500_000;
// const MAX_BINARY_CHARS = 11_000_000;          // ~8 MB raw encoded as base64

// const decodeBase64ToBytes = (b64: string): Uint8Array => {
//     const s = atob(b64);
//     const arr = new Uint8Array(s.length);
//     for (let j = 0; j < s.length; j++) arr[j] = s.charCodeAt(j);
//     return arr;
// };

// const bytesToBase64 = (bytes: Uint8Array): string => {
//     const chunk = 0x8000;
//     const parts: string[] = [];
//     for (let i = 0; i < bytes.length; i += chunk) {
//         parts.push(String.fromCharCode.apply(null, Array.from(bytes.subarray(i, i + chunk))));
//     }
//     return btoa(parts.join(''));
// };

// // ── Image Compression (~500 KB target, preserves MIME & PNG alpha) ──
// const COMPRESSIBLE_MIME: Record<string, string> = {
//     '.png': 'image/png',
//     '.jpg': 'image/jpeg',
//     '.jpeg': 'image/jpeg',
//     '.webp': 'image/webp',
// };
// const IMAGE_TARGET_BYTES = 500 * 1024;
// const IMAGE_MAX_DIMENSION = 2000;
// const IMAGE_MIN_DIMENSION = 600;

// const getCompressMime = (path: string): string | null => {
//     const lower = path.toLowerCase();
//     const ext = Object.keys(COMPRESSIBLE_MIME).find(e => lower.endsWith(e));
//     return ext ? COMPRESSIBLE_MIME[ext] : null;
// };

// const compressImage = async (
//     bytes: Uint8Array,
//     mime: string,
//     targetBytes = IMAGE_TARGET_BYTES,
//     maxDim = IMAGE_MAX_DIMENSION
// ): Promise<Uint8Array | null> => {
//     if (typeof createImageBitmap === 'undefined') return null;
//     let bitmap: ImageBitmap;
//     try {
//         bitmap = await createImageBitmap(new Blob([bytes as unknown as BlobPart], { type: mime }));
//     } catch {
//         return null;
//     }
//     try {
//         let scale = Math.min(1, maxDim / Math.max(bitmap.width, bitmap.height));
//         let quality = 0.85;
//         let best: Blob | null = null;

//         for (let attempt = 0; attempt < 10; attempt++) {
//             const w = Math.max(1, Math.round(bitmap.width * scale));
//             const h = Math.max(1, Math.round(bitmap.height * scale));
//             const canvas = document.createElement('canvas');
//             canvas.width = w;
//             canvas.height = h;
//             const ctx = canvas.getContext('2d');
//             if (!ctx) return null;

//             if (mime === 'image/jpeg') {
//                 ctx.fillStyle = '#ffffff';
//                 ctx.fillRect(0, 0, w, h);
//             }
//             ctx.drawImage(bitmap, 0, 0, w, h);

//             const blob = await new Promise<Blob | null>(res => canvas.toBlob(res, mime, quality));
//             if (!blob) return null;
//             best = blob;
//             if (blob.size <= targetBytes) break;

//             if (mime !== 'image/png' && quality > 0.6) {
//                 quality = Math.max(0.6, quality - 0.1);
//             } else if (Math.max(w, h) * 0.8 >= IMAGE_MIN_DIMENSION) {
//                 scale *= 0.8;
//             } else {
//                 break;
//             }
//         }
//         if (!best || best.size >= bytes.length) return null;
//         return new Uint8Array(await best.arrayBuffer());
//     } finally {
//         bitmap.close();
//     }
// };

// // ── Audio Shortening (~500 KB target, header-safe WAV + frame-safe MP3/OGG) ──
// const AUDIO_TARGET_BYTES = 500 * 1024;
// const isAudioPath = (p: string) => /\.(mp3|wav|ogg|oga|opus|m4a|aac|flac|weba)$/i.test(p);
// const isVideoPath = (p: string) => /\.(mp4|mov|webm)$/i.test(p);

// const truncateWav = (b: Uint8Array, max: number): Uint8Array | null => {
//     const tag = (o: number) => String.fromCharCode(b[o], b[o + 1], b[o + 2], b[o + 3]);
//     if (b.length < 44 || tag(0) !== 'RIFF' || tag(8) !== 'WAVE') return null;
//     const dv = new DataView(b.buffer, b.byteOffset, b.byteLength);
//     let o = 12, blockAlign = 4, dataStart = -1;
//     while (o + 8 <= b.length) {
//         const id = tag(o), size = dv.getUint32(o + 4, true);
//         if (id === 'fmt ') blockAlign = dv.getUint16(o + 20, true) || 4;
//         if (id === 'data') { dataStart = o + 8; break; }
//         o += 8 + size + (size & 1);
//     }
//     if (dataStart < 0) return null;
//     const dataLen = Math.floor((max - dataStart) / blockAlign) * blockAlign;
//     if (dataLen <= 0) return null;
//     const out = b.slice(0, dataStart + dataLen);
//     const odv = new DataView(out.buffer);
//     odv.setUint32(4, out.length - 8, true);
//     odv.setUint32(dataStart - 4, dataLen, true);
//     return out;
// };

// const shrinkAudio = (bytes: Uint8Array, path: string): Uint8Array | null => {
//     if (bytes.length <= AUDIO_TARGET_BYTES) return bytes;
//     const p = path.toLowerCase();
//     if (p.endsWith('.mp3') || p.endsWith('.ogg') || p.endsWith('.oga') || p.endsWith('.opus')) {
//         return bytes.slice(0, AUDIO_TARGET_BYTES);
//     }
//     if (p.endsWith('.wav')) return truncateWav(bytes, AUDIO_TARGET_BYTES);
//     return null;
// };

// // ── Document & CSV Optimization + Safe In-Memory / Static Placeholders ──
// const DOC_TRIGGER_BYTES = 500 * 1024;
// const DOC_MAX_BYTES = 2 * 1024 * 1024;
// const DOC_IMAGE_TARGET = 150 * 1024;
// const DOC_IMAGE_MAX_DIM = 1600;
// const VIDEO_KEEP_BYTES = 3 * 1024 * 1024;

// const isPdfPath = (p: string) => /\.pdf$/i.test(p);
// const isOoxmlPath = (p: string) => /\.(docx|xlsx|pptx|docm|xlsm|pptm)$/i.test(p);
// const isDocPath = (p: string) => isPdfPath(p) || /\.(docx?|xlsx?|pptx?|docm|xlsm|pptm|odt|ods|odp)$/i.test(p);
// const isCsvPath = (p: string) => /\.(csv|tsv)$/i.test(p);

// const compressOoxml = async (bytes: Uint8Array, yieldFn: () => Promise<void>): Promise<Uint8Array | null> => {
//     let zip: JSZip;
//     try { zip = await JSZip.loadAsync(bytes); } catch { return null; }
//     for (const name of Object.keys(zip.files)) {
//         const entry = zip.files[name];
//         if (entry.dir || !/(^|\/)media\/[^/]+\.(png|jpe?g|webp)$/i.test(name)) continue;
//         const img = await entry.async('uint8array');
//         if (img.length < 100 * 1024) continue;
//         const mime = /\.png$/i.test(name) ? 'image/png' : /\.webp$/i.test(name) ? 'image/webp' : 'image/jpeg';
//         const smaller = await compressImage(img, mime, DOC_IMAGE_TARGET, DOC_IMAGE_MAX_DIM);
//         if (smaller) zip.file(name, smaller);
//         await yieldFn();
//     }
//     const out = await zip.generateAsync({
//         type: 'uint8array',
//         compression: 'DEFLATE',
//         compressionOptions: { level: 9 },
//     });
//     return out.length < bytes.length ? out : null;
// };

// /** Optional PDF rasterizer — uses @vite-ignore so missing optional packages never break Vite builds. */
// const rasterizePdf = async (bytes: Uint8Array, yieldFn: () => Promise<void>, maxPages = 15): Promise<Uint8Array | null> => {
//     try {
//         const pdfjsPkg = 'pdfjs-dist';
//         const pdfWorkerPkg = 'pdfjs-dist/build/pdf.worker.min.mjs?url';
//         const pdfLibPkg = 'pdf-lib';
//         const pdfjs: any = await import(/* @vite-ignore */ pdfjsPkg);
//         const workerUrl = (await import(/* @vite-ignore */ pdfWorkerPkg)).default;
//         pdfjs.GlobalWorkerOptions.workerSrc = workerUrl;
//         const { PDFDocument }: any = await import(/* @vite-ignore */ pdfLibPkg);

//         const src = await pdfjs.getDocument({ data: bytes.slice() }).promise;
//         const passes = [{ scale: 1.2, q: 0.55 }, { scale: 0.8, q: 0.45 }];
//         for (const { scale, q } of passes) {
//             const out = await PDFDocument.create();
//             const n = Math.min(src.numPages, maxPages);
//             for (let i = 1; i <= n; i++) {
//                 const page = await src.getPage(i);
//                 const base = page.getViewport({ scale: 1 });
//                 const vp = page.getViewport({ scale });
//                 const canvas = document.createElement('canvas');
//                 canvas.width = Math.round(vp.width);
//                 canvas.height = Math.round(vp.height);
//                 const ctx = canvas.getContext('2d')!;
//                 ctx.fillStyle = '#ffffff';
//                 ctx.fillRect(0, 0, canvas.width, canvas.height);
//                 await page.render({ canvasContext: ctx, viewport: vp }).promise;
//                 const blob = await new Promise<Blob | null>(r => canvas.toBlob(r, 'image/jpeg', q));
//                 if (!blob) return null;
//                 const jpg = await out.embedJpg(new Uint8Array(await blob.arrayBuffer()));
//                 out.addPage([base.width, base.height]).drawImage(jpg, { x: 0, y: 0, width: base.width, height: base.height });
//                 await yieldFn();
//             }
//             const result: Uint8Array = await out.save({ useObjectStreams: true });
//             if (result.length <= DOC_MAX_BYTES && result.length < bytes.length) return result;
//         }
//         return null;
//     } catch {
//         return null;
//     }
// };

// const makePlaceholderPdf = (name: string, originalKb: number): Uint8Array => {
//     const msg = `Assessment placeholder: ${name} (${originalKb} KB). See repository for original.`;
//     const esc = msg.replace(/[^\x20-\x7e]/g, '?').replace(/([\\()])/g, '\\$1');
//     const stream = `BT /F1 12 Tf 40 750 Td (${esc}) Tj ET`;
//     const objs = [
//         '<< /Type /Catalog /Pages 2 0 R >>',
//         '<< /Type /Pages /Kids [3 0 R] /Count 1 >>',
//         '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Contents 4 0 R /Resources << /Font << /F1 5 0 R >> >> >>',
//         `<< /Length ${stream.length} >>\nstream\n${stream}\nendstream`,
//         '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>',
//     ];
//     let pdf = '%PDF-1.4\n';
//     const offs: number[] = [];
//     objs.forEach((o, i) => { offs.push(pdf.length); pdf += `${i + 1} 0 obj\n${o}\nendobj\n`; });
//     const xref = pdf.length;
//     pdf += `xref\n0 ${objs.length + 1}\n0000000000 65535 f \n` + offs.map(o => `${String(o).padStart(10, '0')} 00000 n \n`).join('');
//     pdf += `trailer\n<< /Size ${objs.length + 1} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF`;
//     return new TextEncoder().encode(pdf);
// };

// const makeSilentWav = (): Uint8Array => {
//     const sampleRate = 8000, numSamples = 800;
//     const buf = new ArrayBuffer(44 + numSamples * 2);
//     const dv = new DataView(buf);
//     const w = (off: number, s: string) => { for (let i = 0; i < s.length; i++) dv.setUint8(off + i, s.charCodeAt(i)); };
//     w(0, 'RIFF'); dv.setUint32(4, 36 + numSamples * 2, true); w(8, 'WAVE');
//     w(12, 'fmt '); dv.setUint32(16, 16, true); dv.setUint16(20, 1, true); dv.setUint16(22, 1, true);
//     dv.setUint32(24, sampleRate, true); dv.setUint32(28, sampleRate * 2, true); dv.setUint16(32, 2, true); dv.setUint16(34, 16, true);
//     w(36, 'data'); dv.setUint32(40, numSamples * 2, true);
//     return new Uint8Array(buf);
// };

// const PLACEHOLDER_URLS: Record<string, string> = {
//     '.mp4': '/placeholders/placeholder.mp4',
//     '.mov': '/placeholders/placeholder.mp4',
//     '.webm': '/placeholders/placeholder.webm',
//     '.m4a': '/placeholders/placeholder.m4a',
//     '.aac': '/placeholders/placeholder.m4a',
//     '.docx': '/placeholders/placeholder.docx',
//     '.docm': '/placeholders/placeholder.docx',
//     '.doc': '/placeholders/placeholder.doc',
//     '.xlsx': '/placeholders/placeholder.xlsx',
//     '.xlsm': '/placeholders/placeholder.xlsx',
//     '.xls': '/placeholders/placeholder.xls',
//     '.pptx': '/placeholders/placeholder.pptx',
//     '.pptm': '/placeholders/placeholder.pptx',
//     '.ppt': '/placeholders/placeholder.ppt',
// };

// const getPlaceholder = async (path: string): Promise<Uint8Array | null> => {
//     const lower = path.toLowerCase();
//     const ext = Object.keys(PLACEHOLDER_URLS).find(e => lower.endsWith(e));
//     if (ext) {
//         try {
//             const r = await fetch(PLACEHOLDER_URLS[ext]);
//             // Guard against SPA fallback returning index.html with 200 OK
//             const ct = (r.headers.get('content-type') || '').toLowerCase();
//             if (r.ok && !ct.includes('text/html')) {
//                 return new Uint8Array(await r.arrayBuffer());
//             }
//         } catch { /* fall through */ }
//     }
//     if (isAudioPath(lower)) return makeSilentWav();
//     return null;
// };

// const truncateCsv = (txt: string, maxChars: number): string => {
//     if (txt.length <= maxChars) return txt;
//     const cut = txt.lastIndexOf('\n', maxChars);
//     return txt.slice(0, cut > 0 ? cut : maxChars);
// };

// const ASSET_REF_RE = /(?:from\s+|import\s+|import\(\s*|url\(\s*|src=["']|href=["'])(\.{1,2}\/[^'")\s]+\.(?:png|jpe?g|gif|webp|avif|bmp|svg|ico|mp3|wav|ogg|opus|m4a|aac|flac|mp4|webm|mov|pdf|docx?|xlsx?|pptx?|woff2?|ttf|otf))['")]?/gi;

// const findMissingAssets = (files: Record<string, string>): string[] => {
//     const missing = new Set<string>();
//     for (const [fp, code] of Object.entries(files)) {
//         if (!/\.(jsx?|tsx?|css|scss|html)$/i.test(fp) || code.startsWith(BASE64_PREFIX)) continue;
//         const dir = fp.split('/').filter(Boolean).slice(0, -1);
//         ASSET_REF_RE.lastIndex = 0;
//         let m: RegExpExecArray | null;
//         while ((m = ASSET_REF_RE.exec(code))) {
//             const parts = [...dir];
//             for (const seg of decodeURIComponent(m[1]).split('/')) {
//                 if (!seg || seg === '.') continue;
//                 if (seg === '..') parts.pop();
//                 else parts.push(seg);
//             }
//             const target = '/' + parts.join('/');
//             if (files[target] === undefined) {
//                 missing.add(`${target.split('/').pop()} (in ${fp})`);
//             }
//         }
//     }
//     return [...missing];
// };

// export const sanitizeProjectFiles = (rawFiles: Record<string, string>): Record<string, string> => {
//     if (!rawFiles || typeof rawFiles !== 'object') return {};
//     const cleanMap: Record<string, string> = {};
//     const validPaths: string[] = [];
//     Object.keys(rawFiles).forEach((path) => {
//         const normalized = '/' + path.replace(/^\/+/, '').replace(/\/+/g, '/');
//         if (shouldIgnorePath(normalized)) return;
//         cleanMap[normalized] = rawFiles[path];
//         validPaths.push(normalized);
//     });
//     if (validPaths.length === 0) return {};
//     const rootSegments = new Set(validPaths.map((p) => p.split('/').filter(Boolean)[0]));
//     let prefixToStrip = '';
//     if (rootSegments.size === 1) {
//         const single = Array.from(rootSegments)[0];
//         const allHaveSub = validPaths.every((p) => { const parts = p.split('/').filter(Boolean); return parts.length > 1 && parts[0] === single; });
//         if (allHaveSub) prefixToStrip = `/${single}`;
//     }
//     const finalMap: Record<string, string> = {};
//     Object.keys(cleanMap).forEach((path) => {
//         let np = path;
//         if (prefixToStrip && np.startsWith(prefixToStrip)) np = np.slice(prefixToStrip.length);
//         np = '/' + np.replace(/^\/+/, '').replace(/\/+/g, '/');
//         finalMap[np] = cleanMap[path];
//     });
//     return finalMap;
// };

// const getRelativePath = (fromFile: string, toFile: string): string => {
//     const fromParts = fromFile.split('/').filter(Boolean).slice(0, -1);
//     const toParts = toFile.split('/').filter(Boolean);
//     while (fromParts.length > 0 && toParts.length > 0 && fromParts[0] === toParts[0]) { fromParts.shift(); toParts.shift(); }
//     const up = fromParts.map(() => '..');
//     const rel = [...up, ...toParts].join('/');
//     return rel.startsWith('.') ? rel : `./${rel}`;
// };
// const NODE_BUILTINS = new Set(['fs', 'path', 'crypto', 'http', 'https', 'events', 'os', 'util', 'stream', 'url', 'child_process', 'buffer', 'zlib', 'net', 'tls', 'readline', 'assert', 'vm', 'worker_threads', 'process', 'querystring', 'timers', 'dns', 'cluster']);
// const discoverPackageDependencies = (files: Record<string, string>): Record<string, string> => {
//     const detected: Record<string, string> = {};
//     const importRegex = /(?:import|from|require)\s*\(?\s*['"]([^'"\.\/][^'"]*)['"]\s*\)?/g;
//     Object.entries(files).forEach(([path, code]) => {
//         if (path.includes('.config.') || path.includes('eslint') || path.includes('tailwind') || path.includes('postcss') || path.endsWith('.d.ts')) return;
//         if (!/\.(jsx?|tsx?|mjs)$/i.test(path)) return;
//         let match: RegExpExecArray | null;
//         importRegex.lastIndex = 0;
//         while ((match = importRegex.exec(code)) !== null) {
//             let pkg = match[1];
//             if (pkg.startsWith('@/') || pkg.startsWith('~') || pkg.startsWith('#') || pkg.startsWith('node:')) continue;
//             if (pkg.startsWith('@')) pkg = pkg.split('/').slice(0, 2).join('/');
//             else pkg = pkg.split('/')[0];
//             if (pkg && pkg !== '@' && !NODE_BUILTINS.has(pkg) && !['react', 'react-dom'].includes(pkg)) detected[pkg] = '*';
//         }
//     });
//     return detected;
// };
// const IMPORT_EXTS = ['', '.js', '.jsx', '.ts', '.tsx', '.mjs', '.json', '.css', '/index.js', '/index.jsx', '/index.ts', '/index.tsx'];
// const repairRelativeImports = (files: Record<string, string>): void => {
//     const fileKeys = Object.keys(files);
//     const exists = (target: string) => IMPORT_EXTS.some(ext => files[target + ext] !== undefined);
//     fileKeys.forEach((filePath) => {
//         if (!/\.(jsx?|tsx?|html|css)$/i.test(filePath)) return;
//         const importRegex = /(import\s+(?:[\s\S]*?\s+from\s+)?['"]|src=["'])(\.\/[^'"]+|\.\.\/[^'"]+)(['"])/g;
//         files[filePath] = files[filePath].replace(importRegex, (full, prefix, relPath, suffix) => {
//             const currentDir = filePath.split('/').filter(Boolean).slice(0, -1);
//             const relParts = relPath.split('/');
//             const resolved = [...currentDir];
//             for (const part of relParts) { if (part === '.') continue; if (part === '..') resolved.pop(); else resolved.push(part); }
//             const target = '/' + resolved.filter(Boolean).join('/');
//             if (exists(target)) return full;
//             const base = relPath.split('/').pop() || '';
//             const onDisk = fileKeys.find(k => k.endsWith('/' + base) || k === '/' + base);
//             if (onDisk) return `${prefix}${getRelativePath(filePath, onDisk)}${suffix}`;
//             return full;
//         });
//     });
// };
// const repairHtmlEntryPoint = (files: Record<string, string>): void => {
//     const htmlKey = Object.keys(files).find(p => p.toLowerCase().endsWith('/index.html') || p.toLowerCase() === '/index.html');
//     if (!htmlKey || !files[htmlKey]) return;
//     const html = files[htmlKey];
//     const m = html.match(/<script[^>]+src=["']([^"']+)["']/i);
//     if (!m) return;
//     const rawSrc = m[1];
//     if (/^https?:\/\//i.test(rawSrc)) return;
//     const norm = '/' + rawSrc.replace(/^\/+/, '');
//     if (files[norm]) return;
//     const candidates = Object.keys(files).filter(p => /\.(jsx?|tsx?)$/i.test(p));
//     const best = candidates.find(p => { const c = files[p] || ''; return c.includes('createRoot') || c.includes('ReactDOM') || c.includes('render('); })
//         || candidates.find(p => p.includes('main') || p.includes('index')) || candidates[0];
//     if (best) files[htmlKey] = html.replace(rawSrc, getRelativePath(htmlKey, best));
// };
// const createSafeSnapshot = (files: Record<string, string>, consentMap: Record<string, 'saved' | 'local'> = {}, onDropped?: (path: string) => void) => {
//     const safe: Record<string, string> = {};
//     for (const [path, content] of Object.entries(files)) {
//         if (shouldIgnorePath(path)) continue;
//         if (isSensitivePath(path) && consentMap[path] !== 'saved') continue;
//         const limit = content.startsWith(BASE64_PREFIX) ? MAX_BINARY_CHARS : MAX_TEXT_CHARS;
//         if (content.length > limit) { onDropped?.(path); continue; }
//         safe[path] = content;
//     }
//     return JSON.stringify(safe);
// };
// const isValidSnapshot = (obj: unknown): obj is SandboxFileMap => {
//     if (!obj || typeof obj !== 'object' || Array.isArray(obj)) return false;
//     return Object.entries(obj as Record<string, unknown>).every(([p, c]) => typeof p === 'string' && p.length < 500 && typeof c === 'string');
// };
// export const safeParseSnapshot = (raw: string): SandboxFileMap | null => {
//     try { const p = JSON.parse(raw); return isValidSnapshot(p) ? p : null; } catch { return null; }
// };
// export const parseAndRepairLearnerSnapshot = (raw: any, blockTemplate?: string): SandboxFileMap | null => {
//     if (!raw) return null;
//     if (typeof raw === 'string' && raw.trim().length > 0) {
//         try {
//             const parsed = JSON.parse(raw);
//             if (parsed && typeof parsed === 'object') return parseAndRepairLearnerSnapshot(parsed, blockTemplate);
//         } catch {
//             const isHtml = raw.includes('<html') || raw.includes('<!DOCTYPE') || raw.includes('</body>');
//             return { [isHtml ? '/index.html' : '/index.js']: raw };
//         }
//     }
//     if (typeof raw === 'object' && !Array.isArray(raw)) {
//         if (raw.snapshot) return parseAndRepairLearnerSnapshot(raw.snapshot, blockTemplate);
//         if (raw.codeData) return parseAndRepairLearnerSnapshot(raw.codeData, blockTemplate);
//         const safe: SandboxFileMap = {};
//         let hasFiles = false;
//         const ignore = ['lastSavedAt', 'storagePath', 'dependencies', 'snapshot', 'codeData', 'immediate'];
//         for (const [k, v] of Object.entries(raw)) {
//             if (ignore.includes(k)) continue;
//             if (typeof k === 'string' && typeof v === 'string') {
//                 safe[k.startsWith('/') ? k : `/${k}`] = v; hasFiles = true;
//             }
//         }
//         if (hasFiles) return safe;
//         if (typeof raw.code === 'string' && raw.code.trim().length > 0) {
//             const isHtml = blockTemplate === 'html' || raw.code.includes('<html') || raw.code.includes('<!DOCTYPE');
//             return { [isHtml ? '/index.html' : '/index.js']: raw.code };
//         }
//     }
//     return null;
// };
// const convertToTree = (files: Record<string, string>): FileSystemTree => {
//     const tree: FileSystemTree = {};
//     for (const [path, content] of Object.entries(files)) {
//         const parts = path.split('/').filter(Boolean);
//         let cur = tree;
//         for (let i = 0; i < parts.length; i++) {
//             const part = parts[i];
//             if (i === parts.length - 1) {
//                 let fc: string | Uint8Array = content;
//                 if (typeof content === 'string') {
//                     if (content.startsWith(BASE64_PREFIX)) fc = decodeBase64ToBytes(content.substring(BASE64_PREFIX.length));
//                     else fc = makeWellFormed(content);
//                 }
//                 cur[part] = { file: { contents: fc } };
//             } else {
//                 if (!cur[part]) cur[part] = { directory: {} };
//                 cur = (cur[part] as any).directory;
//             }
//         }
//     }
//     return tree;
// };
// const getEffectiveTemplate = (files: Record<string, string>, fallback: string | undefined): string => {
//     const e = fallback?.toLowerCase();
//     if (e === 'javascript' || e === 'html' || e === 'vanilla') return 'vanilla';
//     if (e === 'typescript' || e === 'vanilla-ts') return 'vanilla-ts';
//     if (e === 'node') return 'node';
//     if (e === 'vite-react' || e === 'create-react-app' || e === 'react') return 'vite-react';
//     if (e === 'python') return 'python';
//     if (e === 'sql') return 'sql';
//     const hasReact = Object.keys(files).some(p => p.endsWith('.jsx') || p.endsWith('.tsx'));
//     return hasReact ? 'vite-react' : 'vanilla';
// };
// const resolveSandpackTemplate = (t?: string): any => {
//     if (!t) return 'vanilla';
//     const map: Record<string, string> = {
//         javascript: 'vanilla', html: 'vanilla', typescript: 'vanilla-ts',
//         'create-react-app': 'react', 'vite-react': 'vite-react', 'vite-react-ts': 'vite-react-ts',
//         node: 'node', python: 'vanilla', sql: 'vanilla',
//     };
//     return map[t] || t;
// };
// const mapToDaytonaTemplate = (raw?: string): string => {
//     const t = String(raw || '').toLowerCase();
//     if (t.includes('react')) return 'vite-react';
//     if (t === 'node') return 'node';
//     if (t === 'python') return 'python';
//     if (t === 'sql') return 'sql';
//     if (t === 'html') return 'html';
//     return 'vanilla';
// };
// const buildLocalHtmlBundle = (files: Record<string, string>, blockId: string): string => {
//     const htmlKey = Object.keys(files).find((p) => p.toLowerCase().endsWith('.html'));
//     const rawHtml = htmlKey ? files[htmlKey] : '<div id="app"></div>';
//     const stripped = rawHtml
//         .replace(/<link[^>]+href=["'](?!https?:)[^"']+["'][^>]*>/gi, '')
//         .replace(/<script[^>]+src=["'](?!https?:)[^"']+["'][^>]*>\s*<\/script>/gi, '');
//     const css = Object.entries(files).filter(([k]) => k.endsWith('.css')).map(([, v]) => v).join('\n').replace(/<\/style/gi, '<\\/style');
//     const js = Object.entries(files)
//         .filter(([k]) => k.endsWith('.js') && !k.endsWith('.config.js'))
//         .map(([, v]) =>
//             v
//                 .replace(/^\s*import\s+(?:[\s\S]*?\s+from\s+)?['"]\.\/[^'"]+['"]\s*;?\s*$/gm, '')
//                 .replace(/^\s*export\s+(default\s+)?/gm, '')
//         )
//         .join('\n')
//         .replace(/<\/script/gi, '<\\/script');
//     const shim = `<script>(function(){const o={...console};['log','warn','error','info'].forEach(m=>{console[m]=(...a)=>{o[m](...a);try{window.parent.postMessage({source:'preview-console',blockId:'${blockId}',m,p:a.map(x=>typeof x==='object'?JSON.stringify(x):String(x)).join(' ')},'*')}catch(e){}}});window.addEventListener('error',e=>window.parent.postMessage({source:'preview-console',blockId:'${blockId}',m:'error',p:e.message},'*'));})();</script>`;
//     const head = `<style>${css}</style>${shim}`;
//     const script = js.trim() ? `<script>${js}</script>` : '';
//     if (/<html/i.test(stripped)) {
//         let out = /<\/head>/i.test(stripped) ? stripped.replace(/<\/head>/i, `${head}</head>`) : stripped.replace(/<html[^>]*>/i, (m) => `${m}<head>${head}</head>`);
//         out = /<\/body>/i.test(out) ? out.replace(/<\/body>/i, `${script}</body>`) : `${out}${script}`;
//         return out;
//     }
//     return `<!DOCTYPE html><html><head><meta charset="UTF-8">${head}</head><body>${stripped}${script}</body></html>`;
// };

// const CORE_KEEP_DEPS = new Set(['react', 'react-dom', 'react-router-dom', 'lucide-react', 'clsx', 'tailwind-merge']);

// const processProjectData = (rawFiles: Record<string, string>, targetPort: number, templateType: string, blockId: string): Record<string, string> => {
//     const out = sanitizeProjectFiles(rawFiles);
//     repairRelativeImports(out);
//     repairHtmlEntryPoint(out);

//     // 1. Normalize Lovable / SWC Vite configs so WebContainer doesn't crash on native SWC binaries or lovable-tagger
//     const viteConfigKey = Object.keys(out).find(p => /^\/vite\.config\.(js|ts|mjs)$/i.test(p));
//     if (viteConfigKey && out[viteConfigKey]) {
//         const cfg = out[viteConfigKey];
//         if (cfg.includes('@vitejs/plugin-react-swc') || cfg.includes('lovable-tagger')) {
//             out[viteConfigKey] = cfg
//                 .replace(/['"]@vitejs\/plugin-react-swc['"]/g, "'@vitejs/plugin-react'")
//                 .replace(/^\s*import\s+.*['"]lovable-tagger['"]\s*;?\s*$/gm, '')
//                 .replace(/,?\s*mode\s*===\s*['"]development['"]\s*&&\s*componentTagger\(\)\s*,?/g, '');
//         }
//     }

//     // 2. Inject React import in JSX/TSX files if missing
//     Object.keys(out).forEach(fp => {
//         if (/\.(jsx|tsx)$/i.test(fp)) {
//             if (!out[fp].includes("from 'react'") && !out[fp].includes('from "react"')) {
//                 out[fp] = `import React from 'react';\n${out[fp]}`;
//             }
//         }
//     });

//     // 3. Purge root-level Sandpack starter ghosts when a /src app exists
//     const hasSrcApp = Object.keys(out).some(p => p.startsWith('/src/App.') || p.startsWith('/src/main.') || p.startsWith('/src/index.'));
//     if (hasSrcApp) {
//         ['/App.js', '/App.jsx', '/App.ts', '/App.tsx', '/index.js', '/index.jsx', '/index.ts', '/index.tsx', '/styles.css', '/style.css'].forEach(g => {
//             if (out[g]) delete out[g];
//         });
//     }

//     // 4. Discover imported packages & prune unused boilerplate deps so local WebContainer npm install stays fast & low-RAM
//     const discovered = discoverPackageDependencies(out);
//     if (!out['/package.json']) out['/package.json'] = JSON.stringify({ name: 'mlab-workspace-project', type: 'module' }, null, 2);

//     try {
//         const pkg = JSON.parse(out['/package.json']);
//         pkg.type = pkg.type || 'module';
//         pkg.dependencies = pkg.dependencies || {};
//         pkg.devDependencies = pkg.devDependencies || {};
//         pkg.scripts = pkg.scripts || {};

//         Object.keys(pkg.dependencies).forEach(dep => {
//             if (!discovered[dep] && !CORE_KEEP_DEPS.has(dep)) {
//                 delete pkg.dependencies[dep];
//             }
//         });

//         Object.keys(discovered).forEach(dep => {
//             if (!pkg.dependencies[dep] && !pkg.devDependencies[dep]) pkg.dependencies[dep] = '*';
//         });

//         if (!pkg.scripts.dev && !pkg.scripts.start) {
//             if (templateType === 'node') pkg.scripts.dev = 'node index.js';
//             else {
//                 pkg.scripts.dev = `vite --port ${targetPort}`;
//                 pkg.devDependencies.vite = pkg.devDependencies.vite || '^4.5.3';
//             }
//         } else if (pkg.scripts.dev) {
//             if (pkg.scripts.dev.includes('next dev')) {
//                 pkg.scripts.dev = pkg.scripts.dev
//                     .replace(/--turbopack|--turbo/g, '')
//                     .trim();
//                 if (!pkg.scripts.dev.includes('--webpack')) {
//                     pkg.scripts.dev = `${pkg.scripts.dev} --webpack`;
//                 }
//             } else if (pkg.scripts.dev.includes('vite') && !pkg.scripts.dev.includes('--port')) {
//                 pkg.scripts.dev = `${pkg.scripts.dev} --port ${targetPort}`;
//             }
//         }

//         const hasVite = pkg.devDependencies.vite || pkg.dependencies.vite || out['/vite.config.js'] || out['/vite.config.ts'] || out['/vite.config.mjs'];
//         const hasReact = pkg.dependencies.react || pkg.devDependencies.react || templateType.includes('react') || discovered.react || Object.keys(out).some(p => /\.(jsx|tsx)$/i.test(p));

//         if (hasVite && hasReact) {
//             pkg.dependencies.react = pkg.dependencies.react || '*';
//             pkg.dependencies['react-dom'] = pkg.dependencies['react-dom'] || '*';
//             pkg.devDependencies['@vitejs/plugin-react'] = pkg.devDependencies['@vitejs/plugin-react'] || '^4.2.1';
//             delete pkg.devDependencies['@vitejs/plugin-react-swc'];
//             delete pkg.dependencies['@vitejs/plugin-react-swc'];
//             delete pkg.devDependencies['lovable-tagger'];
//             delete pkg.dependencies['lovable-tagger'];
//         }

//         delete pkg.engines;
//         delete pkg.packageManager;
//         out['/package.json'] = JSON.stringify(pkg, null, 2);
//     } catch { }

//     // 5. Generate a default vite.config.js (with @/ alias support) if none exists
//     const hasConfig = Object.keys(out).some(p => p.includes('.config.') || p.endsWith('rc') || p.endsWith('rc.js') || p.endsWith('rc.json'));
//     if (!hasConfig && out['/package.json']?.includes('vite')) {
//         const hasReact = out['/package.json']?.includes('react');
//         out['/vite.config.js'] = hasReact
//             ? `import { defineConfig } from 'vite';\nimport react from '@vitejs/plugin-react';\nimport path from 'path';\nexport default defineConfig({ plugins: [react()], resolve: { alias: { '@': path.resolve(__dirname, './src') } }, esbuild: { jsx: 'automatic' }, server: { port: ${targetPort}, hmr: { clientPort: 443 } } });\n`
//             : `import { defineConfig } from 'vite';\nimport path from 'path';\nexport default defineConfig({ resolve: { alias: { '@': path.resolve(__dirname, './src') } }, server: { port: ${targetPort}, hmr: { clientPort: 443 } } });\n`;
//     }

//     // 6. Inject console interceptor into index.html
//     const interceptor = `\n<script>\n(function(){var o={...console};['log','warn','error','info'].forEach(function(m){console[m]=function(){var a=[].slice.call(arguments);o[m].apply(console,a);try{window.parent.postMessage({source:'preview-console',blockId:'${blockId}',m:m,p:a.map(function(x){return typeof x==='object'?JSON.stringify(x):String(x)}).join(' ')},'*')}catch(e){}}});window.addEventListener('error',function(e){window.parent.postMessage({source:'preview-console',blockId:'${blockId}',m:'error',p:e.message},'*')});})();\n</script>\n`;
//     const htmlKey = Object.keys(out).find(p => p.toLowerCase().endsWith('/index.html') || p.toLowerCase() === '/index.html');
//     if (htmlKey && out[htmlKey]) {
//         let html = out[htmlKey];
//         if (!html.includes('</body>') && !html.includes('</html>')) {
//             html = `<!DOCTYPE html>\n<html lang="en">\n<head>\n<meta charset="UTF-8"><title>App</title>\n</head>\n<body>\n<div id="root">\n${html}\n</div>\n</body>\n</html>`;
//         }

//         if (!html.includes("preview-console")) {
//             out[htmlKey] = html.includes('<head>') ? html.replace('<head>', `<head>${interceptor}`) : `${interceptor}${html}`;
//         } else {
//             out[htmlKey] = html;
//         }
//     }

//     return out;
// };

// const GIT_SHIM_SCRIPT = `#!/usr/bin/env node\nconsole.log("\\n\\x1b[1;33m⚠️  Git runs on the cloud container when you click 'Push'.\\x1b[0m");\nconsole.log("  • Commit & Build: Click Push in the top bar.");\nconsole.log("  • Auto-Save: IndexedDB + Firestore.");\nconsole.log("  • Export: Click ZIP in the toolbar.\\n");\n`;

// const printShellWelcomeGuide = (term: Terminal, mode: 'hybrid' | 'webcontainer') => {
//     term.writeln('\x1b[1;36m╔════════════════════════════════════════════════════════════════╗\x1b[0m');
//     term.writeln('\x1b[1;36m║\x1b[0m  \x1b[1;37mmLab Workspace Terminal — Quick Start & Command Guide\x1b[0m         \x1b[1;36m║\x1b[0m');
//     term.writeln('\x1b[1;36m╚════════════════════════════════════════════════════════════════╝\x1b[0m');
//     if (mode === 'webcontainer') {
//         term.writeln('  \x1b[1;32m• Install packages :\x1b[0m \x1b[1;33mnpm install <package>\x1b[0m  (e.g. npm install axios)');
//         term.writeln('  \x1b[1;32m• Start dev server :\x1b[0m \x1b[1;33mnpm run dev\x1b[0m          (auto-starts on boot)');
//         term.writeln('  \x1b[1;32m• Stop a process   :\x1b[0m \x1b[1;33mCtrl + C\x1b[0m');
//         term.writeln('  \x1b[1;32m• Sync to Cloud    :\x1b[0m Click \x1b[1;36mPush\x1b[0m in the top bar to save & build in Linux\r\n');
//     } else {
//         term.writeln('  \x1b[1;32m• Install packages :\x1b[0m \x1b[1;33mnpm install <package>\x1b[0m  (adds to package.json & syncs)');
//         term.writeln('  \x1b[1;32m• Start / Run code :\x1b[0m \x1b[1;33mnpm run dev\x1b[0m  or  \x1b[1;33mrun\x1b[0m  (or press Ctrl+Enter)');
//         term.writeln('  \x1b[1;32m• Push to Daytona  :\x1b[0m \x1b[1;33mpush\x1b[0m                 (commits & runs in Linux VM)');
//         term.writeln('  \x1b[1;32m• Inspect files    :\x1b[0m \x1b[1;33mls\x1b[0m  |  \x1b[1;33mcat <file>\x1b[0m  |  \x1b[1;33mhelp\x1b[0m  |  \x1b[1;33mclear\x1b[0m\r\n');
//     }
// };

// // ════════════════════════════════════════════════════════════════════════════
// // RESIZABLE PANEL HOOK  (pixel based, pointer-captured, VS Code style)
// // ════════════════════════════════════════════════════════════════════════════
// type Axis = 'x' | 'y';
// interface UseResizableOptions {
//     axis: Axis;
//     initial: number;
//     min: number;
//     max: number;
//     reverse?: boolean;
//     storageKey?: string;
//     reserve?: number;
//     collapseAt?: number;
// }
// interface ResizableState { size: number; collapsed: boolean; }
// const readStoredPanel = (key: string | undefined, min: number, max: number): ResizableState | null => {
//     if (!key || typeof window === 'undefined') return null;
//     try {
//         const raw = localStorage.getItem(key); if (!raw) return null;
//         const p = JSON.parse(raw);
//         if (typeof p?.size === 'number' && Number.isFinite(p.size) && p.size >= min && p.size <= max) return { size: p.size, collapsed: Boolean(p.collapsed) };
//     } catch { }
//     return null;
// };
// function useResizable({ axis, initial, min, max, reverse = false, storageKey, reserve = 0, collapseAt }: UseResizableOptions) {
//     const [state, setState] = useState<ResizableState>(() => readStoredPanel(storageKey, min, max) ?? { size: initial, collapsed: false });
//     const [dragging, setDragging] = useState(false);
//     const containerRef = useRef<HTMLDivElement | null>(null);
//     const stateRef = useRef(state); stateRef.current = state;
//     const drag = useRef<{ startPos: number; startSize: number; pointerId: number } | null>(null);
//     const raf = useRef<number | null>(null);
//     const pending = useRef<number | null>(null);

//     const clamp = useCallback((v: number) => {
//         let hi = max;
//         const el = containerRef.current;
//         if (el) {
//             const total = axis === 'x' ? el.clientWidth : el.clientHeight;
//             if (total > 0) hi = Math.min(hi, Math.max(min, total - reserve));
//         }
//         return Math.round(Math.max(min, Math.min(hi, v)));
//     }, [axis, max, min, reserve]);

//     useEffect(() => {
//         if (!storageKey || dragging) return;
//         try { localStorage.setItem(storageKey, JSON.stringify(state)); } catch { }
//     }, [state, storageKey, dragging]);

//     const applyRaw = useCallback((raw: number) => {
//         if (collapseAt != null && raw < collapseAt) setState((s) => (s.collapsed ? s : { ...s, collapsed: true }));
//         else setState({ size: clamp(raw), collapsed: false });
//     }, [clamp, collapseAt]);

//     const resetBodyStyles = () => { document.body.style.cursor = ''; document.body.style.userSelect = ''; };

//     const endDrag = useCallback((e?: React.PointerEvent<HTMLElement>) => {
//         const d = drag.current; if (!d) return;
//         if (raf.current != null) { cancelAnimationFrame(raf.current); raf.current = null; }
//         if (pending.current != null) { applyRaw(pending.current); pending.current = null; }
//         if (e) { try { e.currentTarget.releasePointerCapture(d.pointerId); } catch { } }
//         drag.current = null;
//         setDragging(false);
//         resetBodyStyles();
//     }, [applyRaw]);

//     const onPointerDown = useCallback((e: React.PointerEvent<HTMLElement>) => {
//         if (e.pointerType === 'mouse' && e.button !== 0) return;
//         e.preventDefault();
//         try { e.currentTarget.setPointerCapture(e.pointerId); } catch { }
//         const s = stateRef.current;
//         drag.current = { startPos: axis === 'x' ? e.clientX : e.clientY, startSize: s.collapsed ? 0 : s.size, pointerId: e.pointerId };
//         setDragging(true);
//         document.body.style.cursor = axis === 'x' ? 'col-resize' : 'row-resize';
//         document.body.style.userSelect = 'none';
//     }, [axis]);

//     const onPointerMove = useCallback((e: React.PointerEvent<HTMLElement>) => {
//         const d = drag.current; if (!d || e.pointerId !== d.pointerId) return;
//         const pos = axis === 'x' ? e.clientX : e.clientY;
//         pending.current = d.startSize + (pos - d.startPos) * (reverse ? -1 : 1);
//         if (raf.current == null) {
//             raf.current = requestAnimationFrame(() => {
//                 raf.current = null;
//                 if (pending.current != null) { applyRaw(pending.current); pending.current = null; }
//             });
//         }
//     }, [axis, reverse, applyRaw]);

//     const setSize = useCallback((v: number | ((s: number) => number)) => {
//         setState((s) => ({ size: clamp(typeof v === 'function' ? v(s.size) : v), collapsed: false }));
//     }, [clamp]);
//     const setCollapsed = useCallback((c: boolean) => setState((s) => (s.collapsed === c ? s : { ...s, collapsed: c })), []);
//     const toggleCollapsed = useCallback(() => setState((s) => ({ ...s, collapsed: !s.collapsed })), []);
//     const reset = useCallback(() => setState({ size: clamp(initial), collapsed: false }), [clamp, initial]);

//     const onKeyDown = useCallback((e: React.KeyboardEvent<HTMLElement>) => {
//         const fwd = axis === 'x' ? 'ArrowRight' : 'ArrowDown';
//         const back = axis === 'x' ? 'ArrowLeft' : 'ArrowUp';
//         const step = e.shiftKey ? 64 : 16;
//         if (e.key === fwd || e.key === back) {
//             e.preventDefault();
//             const dir = (e.key === fwd ? 1 : -1) * (reverse ? -1 : 1);
//             const cur = stateRef.current.collapsed ? 0 : stateRef.current.size;
//             applyRaw(cur + dir * step);
//         } else if (e.key === 'Home') { e.preventDefault(); setSize(min); }
//         else if (e.key === 'End') { e.preventDefault(); setSize(max); }
//         else if (e.key === 'Enter') { e.preventDefault(); toggleCollapsed(); }
//     }, [axis, reverse, applyRaw, setSize, min, max, toggleCollapsed]);

//     useEffect(() => () => {
//         if (raf.current != null) cancelAnimationFrame(raf.current);
//         if (drag.current) resetBodyStyles();
//     }, []);

//     const handleProps = useMemo(() => ({
//         onPointerDown, onPointerMove,
//         onPointerUp: endDrag, onPointerCancel: endDrag, onLostPointerCapture: endDrag,
//         onDoubleClick: reset, onKeyDown,
//         tabIndex: 0, role: 'separator' as const,
//         'aria-orientation': (axis === 'x' ? 'vertical' : 'horizontal') as 'vertical' | 'horizontal',
//         'aria-valuenow': state.collapsed ? 0 : state.size, 'aria-valuemin': 0, 'aria-valuemax': max,
//     }), [onPointerDown, onPointerMove, endDrag, reset, onKeyDown, axis, state, max]);

//     return { size: state.size, collapsed: state.collapsed, dragging, setSize, setCollapsed, toggleCollapsed, reset, handleProps, containerRef };
// }

// /** A thin 1px sash with a generous invisible hit area (see .mlab-sash CSS). */
// const Sash: React.FC<{ axis: Axis; dragging: boolean; handleProps: React.HTMLAttributes<HTMLDivElement>; label: string; }> = ({ axis, dragging, handleProps, label }) => (
//     <div {...handleProps} aria-label={label} title="Drag to resize · Double-click to reset"
//         className={`mlab-sash mlab-sash-${axis}${dragging ? ' active' : ''}`} />
// );

// // ════════════════════════════════════════════════════════════════════════════
// // FILE TREE BUILDER
// // ════════════════════════════════════════════════════════════════════════════
// interface FileNode { name: string; path: string; type: 'file' | 'folder'; children?: FileNode[]; }
// function buildFileTree(files: Record<string, string>): FileNode[] {
//     const root: Record<string, any> = {};
//     for (const rawPath of Object.keys(files)) {
//         const parts = rawPath.split('/').filter(Boolean);
//         let cur = root;
//         parts.forEach((part, idx) => {
//             if (!cur[part]) cur[part] = idx === parts.length - 1 ? { __file: true, __path: '/' + parts.join('/') } : {};
//             cur = cur[part];
//         });
//     }
//     const walk = (obj: Record<string, any>, parent = ''): FileNode[] =>
//         Object.entries(obj).filter(([k]) => !k.startsWith('__')).map(([name, val]: [string, any]) => {
//             const fullPath = parent + '/' + name;
//             if (val.__file) return { name, path: fullPath, type: 'file' as const };
//             return { name, path: fullPath, type: 'folder' as const, children: walk(val, fullPath) };
//         }).sort((a, b) => a.type !== b.type ? (a.type === 'folder' ? -1 : 1) : a.name.localeCompare(b.name));
//     return walk(root);
// }
// function splitParent(path: string): { parent: string; name: string } {
//     const clean = path.startsWith('/') ? path : `/${path}`;
//     const parts = clean.split('/').filter(Boolean);
//     const name = parts.pop() || '';
//     return { parent: '/' + parts.join('/'), name };
// }
// const joinPath = (dir: string, name: string) => (dir === '/' ? `/${name}` : `${dir}/${name}`);
// const validateEntryName = (name: string): string | null => {
//     const n = name.trim();
//     if (!n) return 'Name cannot be empty.';
//     if (n.includes('\\')) return 'Name cannot contain backslashes.';
//     const segs = n.split('/');
//     if (segs.some(s => s === '' || s === '.' || s === '..')) return 'Invalid path.';
//     if (n.length > 200) return 'Name is too long.';
//     return null;
// };

// // ════════════════════════════════════════════════════════════════════════════
// // FILE ICONS
// // ════════════════════════════════════════════════════════════════════════════
// const FILE_ICON_MAP: Record<string, { Icon: any; color: string }> = {
//     js: { Icon: FileText, color: '#f1e05a' }, mjs: { Icon: FileText, color: '#f1e05a' }, cjs: { Icon: FileText, color: '#f1e05a' },
//     jsx: { Icon: FileText, color: '#61dafb' }, ts: { Icon: FileText, color: '#3178c6' }, tsx: { Icon: FileText, color: '#61dafb' },
//     json: { Icon: FileJson, color: '#cbcb41' }, html: { Icon: FileText, color: '#e34c26' }, htm: { Icon: FileText, color: '#e34c26' },
//     css: { Icon: FileText, color: '#42a5f5' }, scss: { Icon: FileText, color: '#c6538c' }, sass: { Icon: FileText, color: '#c6538c' },
//     md: { Icon: FileText, color: '#9e9e9e' }, txt: { Icon: FileText, color: '#9e9e9e' },
//     png: { Icon: FileImage, color: '#a855f7' }, jpg: { Icon: FileImage, color: '#a855f7' }, jpeg: { Icon: FileImage, color: '#a855f7' },
//     gif: { Icon: FileImage, color: '#a855f7' }, svg: { Icon: FileImage, color: '#a855f7' }, webp: { Icon: FileImage, color: '#a855f7' },
//     avif: { Icon: FileImage, color: '#a855f7' }, bmp: { Icon: FileImage, color: '#a855f7' },
//     env: { Icon: FileLock, color: '#f87171' }, yml: { Icon: FileCog, color: '#8dd6f9' }, yaml: { Icon: FileCog, color: '#8dd6f9' },
//     toml: { Icon: FileCog, color: '#8dd6f9' }, py: { Icon: FileText, color: '#3776ab' }, sql: { Icon: FileType2, color: '#f97316' },
// };
// function getFileIcon(name: string) {
//     const ext = name.split('.').pop()?.toLowerCase() ?? '';
//     return FILE_ICON_MAP[ext] ?? { Icon: FileText, color: '#94a3b8' };
// }

// // ════════════════════════════════════════════════════════════════════════════
// // VS CODE COLOR TOKENS
// // ════════════════════════════════════════════════════════════════════════════
// const VS = {
//     activityBg: '#333333', sidebarBg: '#252526', editorBg: '#1e1e1e',
//     tabBg: '#2d2d2d', tabActiveBg: '#1e1e1e', menubarBg: '#3c3c3c',
//     statusBg: '#007acc', border: '#2d2d2d', borderStrong: '#3c3c3c',
//     text: '#cccccc', textDim: '#969696', textBright: '#ffffff',
//     accent: '#007acc', hover: '#2a2d2e', selection: '#094771',
// };

// // ════════════════════════════════════════════════════════════════════════════
// // ACTIVITY BAR
// // ════════════════════════════════════════════════════════════════════════════
// type ActivityView = 'explorer' | 'search' | 'scm' | 'run';
// const ACTIVITY_ITEMS: Array<{ id: ActivityView; icon: any; label: string }> = [
//     { id: 'explorer', icon: Files, label: 'Explorer' },
//     { id: 'search', icon: Search, label: 'Search' },
//     { id: 'scm', icon: GitBranch, label: 'Source Control' },
//     { id: 'run', icon: Play, label: 'Run' },
// ];
// const ActivityBar: React.FC<{ active: ActivityView; panelOpen: boolean; onChange: (v: ActivityView) => void }> = ({ active, panelOpen, onChange }) => (
//     <div style={{ width: 48, flexShrink: 0, background: VS.activityBg, display: 'flex', flexDirection: 'column', alignItems: 'center' }}>
//         {ACTIVITY_ITEMS.map(({ id, icon: Icon, label }) => {
//             const on = active === id && panelOpen;
//             return (
//                 <button key={id} title={label} aria-label={label} aria-pressed={on} onClick={() => onChange(id)}
//                     style={{ width: 48, height: 48, background: 'transparent', border: 'none', borderLeft: `2px solid ${on ? '#ffffff' : 'transparent'}`, color: on ? '#ffffff' : '#858585', cursor: 'pointer', display: 'flex', alignItems: 'center', justifyContent: 'center' }}>
//                     <Icon size={22} strokeWidth={1.6} />
//                 </button>
//             );
//         })}
//     </div>
// );

// // ════════════════════════════════════════════════════════════════════════════
// // EXPLORER
// // ════════════════════════════════════════════════════════════════════════════
// interface ExplorerProps {
//     readOnly: boolean;
//     activeFile: string | null;
//     onOpen: (path: string) => void;
//     onAddTab: (path: string) => void;
//     onRemoveTab: (path: string) => void;
//     onRenameTab: (from: string, to: string) => void;
//     onFileOpsNotify: (op: 'add' | 'remove' | 'rename', path: string, oldPath?: string) => void;
//     onSensitiveFileDetected?: (path: string, content: string) => void;
//     notify: (type: 'error' | 'info', message: string) => void;
// }
// const ROW_H = 22; const INDENT = 12;
// const Explorer: React.FC<ExplorerProps> = ({ readOnly, activeFile, onOpen, onAddTab, onRemoveTab, onRenameTab, onFileOpsNotify, onSensitiveFileDetected, notify }) => {
//     const { sandpack } = useSandpack();
//     const files: Record<string, string> = useMemo(() => {
//         const f: Record<string, string> = {};
//         for (const [k, v] of Object.entries(sandpack.files)) {
//             const p = k.startsWith('/') ? k : `/${k}`;
//             f[p] = v.code;
//         }
//         return f;
//     }, [sandpack.files]);
//     const tree = useMemo(() => buildFileTree(files), [files]);
//     const [expanded, setExpanded] = useState<Set<string>>(() => new Set());
//     const [pending, setPending] = useState<null | { type: 'file' | 'folder'; parentPath: string }>(null);
//     const [renamePath, setRenamePath] = useState<string | null>(null);
//     const [draft, setDraft] = useState('');
//     const [dragSrc, setDragSrc] = useState<string | null>(null);
//     const [dropTarget, setDropTarget] = useState<string | null>(null);
//     const [ctx, setCtx] = useState<{ x: number; y: number; node: FileNode } | null>(null);
//     const inputRef = useRef<HTMLInputElement>(null);
//     const settledRef = useRef(false);

//     const isDir = (path: string) => Object.keys(files).some((p) => p.startsWith(path + '/'));
//     const writeSandpackFile = (path: string, content: string) => {
//         if (sandpack.addFile) sandpack.addFile(path, content);
//         else sandpack.updateFile(path, content);
//     };
//     const deleteSandpackFile = (path: string) => { sandpack.deleteFile?.(path); };

//     useEffect(() => {
//         settledRef.current = false;
//         if ((pending || renamePath) && inputRef.current) { inputRef.current.focus(); inputRef.current.select?.(); }
//     }, [pending, renamePath]);
//     useEffect(() => {
//         if (!activeFile) return;
//         setExpanded((prev) => {
//             const next = new Set(prev); let acc = '';
//             const parts = activeFile.split('/').filter(Boolean);
//             for (let i = 0; i < parts.length - 1; i++) { acc += '/' + parts[i]; next.add(acc); }
//             return next;
//         });
//     }, [activeFile]);
//     useEffect(() => {
//         if (!ctx) return;
//         const close = () => setCtx(null);
//         const esc = (e: KeyboardEvent) => { if (e.key === 'Escape') close(); };
//         window.addEventListener('click', close); window.addEventListener('scroll', close, true); window.addEventListener('keydown', esc);
//         return () => { window.removeEventListener('click', close); window.removeEventListener('scroll', close, true); window.removeEventListener('keydown', esc); };
//     }, [ctx]);

//     const toggleFolder = (path: string) => setExpanded((prev) => { const n = new Set(prev); n.has(path) ? n.delete(path) : n.add(path); return n; });
//     const beginCreate = (type: 'file' | 'folder', parentPath: string) => {
//         setRenamePath(null); setDraft('');
//         setExpanded((prev) => new Set(prev).add(parentPath));
//         setPending({ type, parentPath });
//     };
//     const beginRename = (node: FileNode) => { setPending(null); setRenamePath(node.path); setDraft(node.name); };

//     const moveEntry = (oldPath: string, newPath: string): boolean => {
//         if (oldPath === newPath) return true;
//         const dir = isDir(oldPath);
//         if (dir && newPath.startsWith(oldPath + '/')) { notify('error', "A folder can't be moved into itself."); return false; }
//         const pairs: Array<[string, string]> = dir
//             ? Object.keys(files).filter((p) => p.startsWith(oldPath + '/')).map((p) => [p, newPath + p.slice(oldPath.length)] as [string, string])
//             : [[oldPath, newPath]];
//         if (isDir(newPath) || pairs.some(([, to]) => files[to] !== undefined)) { notify('error', 'A file or folder with this name already exists.'); return false; }
//         pairs.forEach(([from, to]) => writeSandpackFile(to, files[from]));
//         pairs.forEach(([from]) => deleteSandpackFile(from));
//         pairs.forEach(([from, to]) => { onFileOpsNotify('rename', to, from); onRenameTab(from, to); });
//         if (dir) setExpanded((prev) => new Set(Array.from(prev).map((p) => (p === oldPath || p.startsWith(oldPath + '/')) ? newPath + p.slice(oldPath.length) : p)));
//         return true;
//     };

//     const commitCreate = (fromBlur = false) => {
//         if (settledRef.current) return;
//         if (!pending) return;
//         const name = draft.trim();
//         if (!name) { settledRef.current = true; setPending(null); setDraft(''); return; }
//         const err = validateEntryName(name);
//         const full = joinPath(pending.parentPath, name);
//         const exists = files[full] !== undefined || isDir(full);
//         if (err || exists) {
//             notify('error', err || 'A file or folder with this name already exists.');
//             if (fromBlur) { settledRef.current = true; setPending(null); setDraft(''); }
//             return;
//         }
//         settledRef.current = true;
//         if (pending.type === 'folder') {
//             const placeholder = `${full}/.gitkeep`;
//             writeSandpackFile(placeholder, '');
//             onFileOpsNotify('add', placeholder);
//             setExpanded((prev) => new Set(prev).add(full));
//         } else {
//             const content = getDefaultContent(full);
//             writeSandpackFile(full, content);
//             onFileOpsNotify('add', full);
//             if (isSensitivePath(full)) onSensitiveFileDetected?.(full, content);
//             onAddTab(full); onOpen(full);
//         }
//         setExpanded((prev) => new Set(prev).add(pending.parentPath));
//         setPending(null); setDraft('');
//     };

//     const commitRename = (fromBlur = false) => {
//         if (settledRef.current) return;
//         if (!renamePath) return;
//         const name = draft.trim();
//         if (!name || name === splitParent(renamePath).name) { settledRef.current = true; setRenamePath(null); return; }
//         const err = validateEntryName(name);
//         if (err) {
//             notify('error', err);
//             if (fromBlur) { settledRef.current = true; setRenamePath(null); }
//             return;
//         }
//         const next = joinPath(splitParent(renamePath).parent, name);
//         const ok = moveEntry(renamePath, next);
//         if (ok || fromBlur) { settledRef.current = true; setRenamePath(null); }
//     };

//     const deleteNode = (path: string) => {
//         if (isDir(path)) {
//             Object.keys(files).forEach((p) => {
//                 if (p === path || p.startsWith(path + '/')) { deleteSandpackFile(p); onFileOpsNotify('remove', p); onRemoveTab(p); }
//             });
//         } else { deleteSandpackFile(path); onFileOpsNotify('remove', path); onRemoveTab(path); }
//     };

//     const duplicateFile = (path: string) => {
//         const base = path.replace(/\.[^.]+$/, ''); const ext = path.slice(base.length);
//         let copy = `${base}-copy${ext}`; let i = 1;
//         while (files[copy] !== undefined) { i++; copy = `${base}-copy${i}${ext}`; }
//         writeSandpackFile(copy, files[path]);
//         onFileOpsNotify('add', copy); onAddTab(copy); onOpen(copy);
//     };

//     const handleDrop = (targetDir: string) => {
//         const src = dragSrc;
//         setDragSrc(null); setDropTarget(null);
//         if (!src) return;
//         const name = splitParent(src).name;
//         const final = joinPath(targetDir, name);
//         if (final === src) return;
//         if (moveEntry(src, final)) setExpanded((prev) => new Set(prev).add(targetDir));
//     };

//     const renderInlineInput = (onCommit: (fromBlur: boolean) => void, onCancel: () => void, placeholder?: string) => (
//         <input ref={inputRef} value={draft} onChange={(e) => setDraft(e.target.value)} placeholder={placeholder}
//             onBlur={() => onCommit(true)} onClick={(e) => e.stopPropagation()}
//             onKeyDown={(e) => {
//                 if (e.key === 'Enter') onCommit(false);
//                 if (e.key === 'Escape') { settledRef.current = true; onCancel(); }
//             }}
//             style={{ flex: 1, minWidth: 0, background: VS.editorBg, color: '#fff', border: `1px solid ${VS.accent}`, outline: 'none', fontSize: 12, padding: '2px 4px', borderRadius: 2 }} />
//     );

//     const renderRow = (node: FileNode, depth: number): React.ReactNode => {
//         const isFolder = node.type === 'folder';
//         const isOpen = expanded.has(node.path);
//         const isActive = activeFile === node.path;
//         const isRenaming = renamePath === node.path;
//         const dropDir = isFolder ? node.path : splitParent(node.path).parent;
//         const isDrop = dropTarget === node.path;
//         const { Icon, color } = isFolder ? { Icon: Folder, color: '#94a3b8' } : getFileIcon(node.name);
//         return (
//             <React.Fragment key={node.path}>
//                 <div
//                     draggable={!readOnly && !isRenaming}
//                     onDragStart={(e) => { e.dataTransfer.effectAllowed = 'move'; try { e.dataTransfer.setData('text/plain', node.path); } catch { } setDragSrc(node.path); }}
//                     onDragEnd={() => { setDragSrc(null); setDropTarget(null); }}
//                     onDragOver={(e) => { if (!dragSrc) return; e.preventDefault(); e.stopPropagation(); setDropTarget(isFolder ? node.path : dropDir); }}
//                     onDragLeave={() => setDropTarget((t) => (t === node.path || t === dropDir ? null : t))}
//                     onDrop={(e) => { e.preventDefault(); e.stopPropagation(); handleDrop(dropDir); }}
//                     onClick={() => (isFolder ? toggleFolder(node.path) : onOpen(node.path))}
//                     onContextMenu={(e) => { e.preventDefault(); if (!readOnly) setCtx({ x: e.clientX, y: e.clientY, node }); }}
//                     title={node.path}
//                     style={{
//                         display: 'flex', alignItems: 'center', height: ROW_H, paddingLeft: 8 + depth * INDENT, paddingRight: 8,
//                         background: isActive ? '#37373d' : isDrop ? VS.selection : 'transparent',
//                         color: VS.text, fontSize: 12.5, cursor: 'pointer', userSelect: 'none', whiteSpace: 'nowrap', overflow: 'hidden',
//                     }}
//                     onMouseEnter={(e) => { if (!isActive && !isDrop) (e.currentTarget as HTMLDivElement).style.background = VS.hover; }}
//                     onMouseLeave={(e) => { if (!isActive && !isDrop) (e.currentTarget as HTMLDivElement).style.background = 'transparent'; }}
//                 >
//                     {isFolder ? (<span style={{ width: 14, display: 'flex', alignItems: 'center' }}>{isOpen ? <ChevronDown size={12} /> : <ChevronRight size={12} />}</span>) : (<span style={{ width: 14 }} />)}
//                     {isFolder && isOpen ? <FolderOpen size={14} color={color} style={{ marginRight: 6, flexShrink: 0 }} /> : <Icon size={14} color={color} style={{ marginRight: 6, flexShrink: 0 }} />}
//                     {isRenaming ? renderInlineInput(commitRename, () => setRenamePath(null))
//                         : (<span style={{ overflow: 'hidden', textOverflow: 'ellipsis' }}>{node.name}</span>)}
//                 </div>
//                 {isFolder && isOpen && pending?.parentPath === node.path && (
//                     <div style={{ paddingLeft: 8 + (depth + 1) * INDENT, height: ROW_H, display: 'flex', alignItems: 'center' }}>
//                         {renderInlineInput(commitCreate, () => setPending(null), pending.type === 'folder' ? 'folder name' : 'file name')}
//                     </div>
//                 )}
//                 {isFolder && isOpen && node.children?.map((c) => renderRow(c, depth + 1))}
//             </React.Fragment>
//         );
//     };

//     const ctxItems = ctx ? [
//         { label: 'New File…', icon: FilePlus, action: () => beginCreate('file', ctx.node.type === 'folder' ? ctx.node.path : splitParent(ctx.node.path).parent) },
//         { label: 'New Folder…', icon: FolderPlus, action: () => beginCreate('folder', ctx.node.type === 'folder' ? ctx.node.path : splitParent(ctx.node.path).parent) },
//         { label: 'Rename…', icon: Pencil, action: () => beginRename(ctx.node) },
//         { label: 'Duplicate', icon: Copy, action: () => ctx.node.type === 'file' && duplicateFile(ctx.node.path), disabled: ctx.node.type !== 'file' },
//         { label: 'Delete', icon: Trash2, action: () => { if (confirm(`Delete ${ctx.node.path}?`)) deleteNode(ctx.node.path); }, danger: true },
//     ] : [];

//     return (
//         <div style={{ display: 'flex', flexDirection: 'column', height: '100%', background: VS.sidebarBg, color: VS.text, fontSize: 12 }}>
//             <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', padding: '6px 10px', textTransform: 'uppercase', fontSize: 11, letterSpacing: '0.5px', color: '#bbbbbb' }}>
//                 <span>Explorer</span>
//                 {!readOnly && (
//                     <div style={{ display: 'flex', gap: 4 }}>
//                         <button title="New File" aria-label="New File" onClick={() => beginCreate('file', '/')} style={miniBtn}><FilePlus size={14} /></button>
//                         <button title="New Folder" aria-label="New Folder" onClick={() => beginCreate('folder', '/')} style={miniBtn}><FolderPlus size={14} /></button>
//                     </div>
//                 )}
//             </div>
//             <div style={{ flex: 1, overflow: 'auto', background: dropTarget === '/' ? 'rgba(9,71,113,0.35)' : 'transparent' }}
//                 onDragOver={(e) => { if (!dragSrc) return; e.preventDefault(); setDropTarget('/'); }}
//                 onDragLeave={(e) => { if (e.currentTarget === e.target) setDropTarget((t) => (t === '/' ? null : t)); }}
//                 onDrop={(e) => { e.preventDefault(); handleDrop('/'); }}>
//                 {pending?.parentPath === '/' && (
//                     <div style={{ paddingLeft: 8, height: ROW_H, display: 'flex', alignItems: 'center' }}>
//                         {renderInlineInput(commitCreate, () => setPending(null), pending.type === 'folder' ? 'folder name' : 'file name')}
//                     </div>
//                 )}
//                 {tree.map((n) => renderRow(n, 0))}
//             </div>
//             {ctx && createPortal(
//                 <div style={{ position: 'fixed', top: Math.min(ctx.y, window.innerHeight - 190), left: Math.min(ctx.x, window.innerWidth - 200), zIndex: MAX_LAYER, background: '#252526', border: '1px solid #454545', borderRadius: 4, boxShadow: '0 4px 16px rgba(0,0,0,0.5)', minWidth: 180, padding: '4px 0' }} onClick={(e) => e.stopPropagation()}>
//                     {ctxItems.map((item, i) => (
//                         <div key={i} onClick={() => { if (!(item as any).disabled) { item.action(); setCtx(null); } }}
//                             style={{ padding: '6px 12px', cursor: (item as any).disabled ? 'not-allowed' : 'pointer', color: (item as any).disabled ? '#5a5a5a' : ((item as any).danger ? '#f87171' : VS.text), display: 'flex', alignItems: 'center', gap: 8, fontSize: 12.5 }}
//                             onMouseEnter={(e) => !(item as any).disabled && (e.currentTarget.style.background = VS.selection)}
//                             onMouseLeave={(e) => (e.currentTarget.style.background = 'transparent')}>
//                             <item.icon size={14} /> {item.label}
//                         </div>
//                     ))}
//                 </div>, document.body)}
//         </div>
//     );
// };
// const miniBtn: React.CSSProperties = { background: 'transparent', border: 'none', color: VS.text, cursor: 'pointer', padding: 2, borderRadius: 3, display: 'flex', alignItems: 'center' };
// function getDefaultContent(path: string): string {
//     if (path.endsWith('.json')) return '{}\n';
//     if (path.endsWith('.md')) return `# ${path.split('/').pop()}\n`;
//     if (path.endsWith('.css')) return '/* styles */\n';
//     if (path.endsWith('.html')) return '<!DOCTYPE html>\n<html>\n<head></head>\n<body></body>\n</html>\n';
//     return '// new file\n';
// }

// // ════════════════════════════════════════════════════════════════════════════
// // SEARCH VIEW
// // ════════════════════════════════════════════════════════════════════════════
// const SearchView: React.FC<{ onOpen: (p: string) => void }> = ({ onOpen }) => {
//     const { sandpack } = useSandpack();
//     const [q, setQ] = useState('');
//     const results = useMemo(() => {
//         if (!q.trim()) return [];
//         const needle = q.toLowerCase();
//         const out: Array<{ path: string; line: number; text: string }> = [];
//         for (const [path, obj] of Object.entries(sandpack.files)) {
//             if (typeof obj.code !== 'string' || obj.code.startsWith(BASE64_PREFIX)) continue;
//             const lines = obj.code.split('\n');
//             for (let i = 0; i < lines.length; i++) {
//                 if (lines[i].toLowerCase().includes(needle)) out.push({ path: path.startsWith('/') ? path : '/' + path, line: i + 1, text: lines[i].trim().slice(0, 120) });
//                 if (out.length >= 200) return out;
//             }
//         }
//         return out;
//     }, [q, sandpack.files]);
//     return (
//         <div style={{ display: 'flex', flexDirection: 'column', height: '100%', background: VS.sidebarBg }}>
//             <div style={{ padding: '8px 10px', textTransform: 'uppercase', fontSize: 11, letterSpacing: '0.5px', color: '#bbbbbb', fontWeight: 600 }}>Search</div>
//             <input value={q} onChange={(e) => setQ(e.target.value)} placeholder="Search files…" aria-label="Search files"
//                 style={{ margin: '0 10px 8px', padding: '5px 8px', background: VS.editorBg, color: '#fff', border: `1px solid ${VS.borderStrong}`, outline: 'none', borderRadius: 3, fontSize: 12 }} />
//             <div style={{ flex: 1, overflow: 'auto', fontSize: 12 }}>
//                 {q && <div style={{ padding: '4px 10px', color: VS.textDim }}>{results.length}{results.length >= 200 ? '+' : ''} results</div>}
//                 {results.map((r, i) => (
//                     <div key={i} onClick={() => onOpen(r.path)}
//                         style={{ padding: '4px 10px', cursor: 'pointer', color: VS.text }}
//                         onMouseEnter={(e) => (e.currentTarget.style.background = VS.hover)}
//                         onMouseLeave={(e) => (e.currentTarget.style.background = 'transparent')}>
//                         <div style={{ fontSize: 11, color: VS.textDim }}>{r.path}:{r.line}</div>
//                         <div style={{ fontSize: 12, whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>{r.text}</div>
//                     </div>
//                 ))}
//             </div>
//         </div>
//     );
// };

// // ════════════════════════════════════════════════════════════════════════════
// // SCM / RUN VIEWS
// // ════════════════════════════════════════════════════════════════════════════
// const SCMView: React.FC<{ onPush: () => void; isPushing: boolean }> = ({ onPush, isPushing }) => (
//     <div style={{ display: 'flex', flexDirection: 'column', height: '100%', background: VS.sidebarBg, padding: 16 }}>
//         <div style={{ textTransform: 'uppercase', fontSize: 11, letterSpacing: '0.5px', color: '#bbbbbb', fontWeight: 600, marginBottom: 12 }}>Source Control</div>
//         <div style={{ color: VS.textDim, fontSize: 12, marginBottom: 16 }}>Commit & push your workspace to Daytona Cloud.</div>
//         <button onClick={onPush} disabled={isPushing} style={{ padding: '8px 12px', background: VS.accent, color: '#fff', border: 'none', borderRadius: 3, cursor: isPushing ? 'wait' : 'pointer', fontWeight: 600, fontSize: 12, display: 'flex', alignItems: 'center', gap: 6, justifyContent: 'center' }}>
//             {isPushing ? <Loader2 size={13} className="mlab-spin" /> : <CloudUpload size={13} />} {isPushing ? 'Pushing…' : 'Push to Cloud'}
//         </button>
//     </div>
// );

// const RunView: React.FC<{ onRun: () => void; onShowTerminal: () => void }> = ({ onRun, onShowTerminal }) => (
//     <div style={{ display: 'flex', flexDirection: 'column', height: '100%', background: VS.sidebarBg, padding: 16 }}>
//         <div style={{ textTransform: 'uppercase', fontSize: 11, letterSpacing: '0.5px', color: '#bbbbbb', fontWeight: 600, marginBottom: 12 }}>Run</div>
//         <div style={{ color: VS.textDim, fontSize: 12, marginBottom: 16 }}>Execute your code or open the terminal to install dependencies.</div>
//         <button onClick={onRun} style={{ padding: '8px 12px', background: '#94c73d', color: '#073f4e', border: 'none', borderRadius: 3, cursor: 'pointer', fontWeight: 800, fontSize: 12, display: 'flex', alignItems: 'center', gap: 6, justifyContent: 'center', marginBottom: 10 }}>
//             <Play size={13} fill="#073f4e" /> Run Code
//         </button>
//         <button onClick={onShowTerminal} style={{ padding: '8px 12px', background: VS.borderStrong, color: '#fff', border: 'none', borderRadius: 3, cursor: 'pointer', fontWeight: 600, fontSize: 12, display: 'flex', alignItems: 'center', gap: 6, justifyContent: 'center' }}>
//             <SquareTerminal size={13} /> Show Terminal
//         </button>
//     </div>
// );

// // ════════════════════════════════════════════════════════════════════════════
// // BINARY ASSET VIEWER + EDITOR TABS + BREADCRUMBS
// // ════════════════════════════════════════════════════════════════════════════
// const BinaryAssetViewer: React.FC<{ path: string }> = ({ path }) => {
//     const { sandpack } = useSandpack();
//     const raw = sandpack.files[path]?.code || sandpack.files[path.replace(/^\/+/, '')]?.code || '';
//     if (!raw.startsWith(BASE64_PREFIX)) return null;

//     const b64 = raw.slice(BASE64_PREFIX.length);
//     const sizeKb = Math.round((b64.length * 0.75) / 1024);
//     const lower = path.toLowerCase();
//     const imgMime =
//         getCompressMime(lower) ||
//         (lower.endsWith('.gif') ? 'image/gif' : lower.endsWith('.ico') ? 'image/x-icon' : lower.endsWith('.bmp') ? 'image/bmp' : lower.endsWith('.avif') ? 'image/avif' : null);
//     const isAud = isAudioPath(lower);

//     return (
//         <div style={{ height: '100%', width: '100%', display: 'flex', flexDirection: 'column', alignItems: 'center', justifyContent: 'center', gap: 12, padding: 24, boxSizing: 'border-box', background: VS.editorBg, color: VS.text, overflow: 'auto' }}>
//             {imgMime ? (
//                 <img
//                     src={`data:${imgMime};base64,${b64}`}
//                     alt={path}
//                     style={{ maxWidth: '100%', maxHeight: '75%', objectFit: 'contain', borderRadius: 4, background: 'repeating-conic-gradient(#2d2d2d 0% 25%, #1e1e1e 0% 50%) 50% / 16px 16px' }}
//                 />
//             ) : isAud ? (
//                 <audio controls src={`data:audio/${lower.endsWith('.wav') ? 'wav' : lower.endsWith('.ogg') || lower.endsWith('.opus') ? 'ogg' : 'mpeg'};base64,${b64}`} />
//             ) : (
//                 <FileImage size={40} color="#94a3b8" />
//             )}
//             <div style={{ fontSize: 12, color: VS.textDim }}>
//                 {path.split('/').pop()} · Binary Asset ({sizeKb} KB in sandbox)
//             </div>
//         </div>
//     );
// };

// const ActiveEditorSurface: React.FC<{ activeTab: string; readOnly: boolean }> = ({ activeTab, readOnly }) => {
//     const { sandpack } = useSandpack();
//     const code = sandpack.files[activeTab]?.code ?? sandpack.files[activeTab.replace(/^\/+/, '')]?.code ?? '';
//     if (typeof code === 'string' && code.startsWith(BASE64_PREFIX)) {
//         return <BinaryAssetViewer path={activeTab} />;
//     }
//     return <SandpackCodeEditor showTabs={false} style={{ height: '100%', width: '100%', minWidth: 0 }} readOnly={readOnly} />;
// };

// const EditorTabs: React.FC<{ open: string[]; active: string | null; onSelect: (p: string) => void; onClose: (p: string) => void; }> = ({ open, active, onSelect, onClose }) => {
//     const activeRef = useRef<HTMLDivElement | null>(null);
//     useEffect(() => { activeRef.current?.scrollIntoView?.({ block: 'nearest', inline: 'nearest' }); }, [active, open.length]);
//     return (
//         <div style={{ display: 'flex', background: VS.tabBg, borderBottom: `1px solid ${VS.editorBg}`, overflowX: 'auto', overflowY: 'hidden', flexShrink: 0, minHeight: 34, width: '100%', maxWidth: '100%' }}>
//             {open.map((p) => {
//                 const name = p.split('/').pop() || p;
//                 const isActive = p === active;
//                 const { Icon, color } = getFileIcon(name);
//                 return (
//                     <div key={p} ref={isActive ? activeRef : undefined} className="mlab-tab" title={p}
//                         onClick={() => onSelect(p)}
//                         onAuxClick={(e) => { if (e.button === 1) { e.preventDefault(); onClose(p); } }}
//                         style={{ display: 'flex', alignItems: 'center', gap: 6, padding: '0 10px', height: 34, flexShrink: 0, background: isActive ? VS.tabActiveBg : VS.tabBg, color: isActive ? VS.textBright : VS.textDim, borderRight: `1px solid ${VS.editorBg}`, borderTop: `1px solid ${isActive ? VS.accent : 'transparent'}`, cursor: 'pointer', fontSize: 12.5, whiteSpace: 'nowrap' }}>
//                         <Icon size={13} color={color} />
//                         <span>{name}</span>
//                         <button className="mlab-tab-close" onClick={(e) => { e.stopPropagation(); onClose(p); }} title="Close" aria-label={`Close ${name}`}
//                             style={{ background: 'transparent', border: 'none', color: 'inherit', cursor: 'pointer', padding: 0, display: 'flex', opacity: isActive ? 1 : 0 }}>
//                             <X size={13} />
//                         </button>
//                     </div>
//                 );
//             })}
//         </div>
//     );
// };
// const Breadcrumbs: React.FC<{ path: string | null }> = ({ path }) => {
//     if (!path) return <div style={{ height: 22, background: VS.editorBg }} />;
//     const parts = path.split('/').filter(Boolean);
//     return (
//         <div style={{ height: 22, display: 'flex', alignItems: 'center', padding: '0 12px', fontSize: 11.5, color: VS.textDim, background: VS.editorBg, borderBottom: `1px solid ${VS.tabBg}`, overflow: 'hidden', flexShrink: 0, width: '100%' }}>
//             {parts.map((p, i) => (
//                 <React.Fragment key={i}>
//                     <span style={{ color: i === parts.length - 1 ? '#d4d4d4' : VS.textDim, whiteSpace: 'nowrap' }}>{p}</span>
//                     {i < parts.length - 1 && <ChevronRight size={12} style={{ margin: '0 2px', flexShrink: 0 }} />}
//                 </React.Fragment>
//             ))}
//         </div>
//     );
// };

// // ════════════════════════════════════════════════════════════════════════════
// // PREVIEW PANEL
// // ════════════════════════════════════════════════════════════════════════════
// type Device = 'fit' | 'mobile' | 'tablet' | 'desktop';
// const DEVICES: Record<Exclude<Device, 'fit'>, { w: number; h: number; label: string; icon: any }> = {
//     mobile: { w: 375, h: 667, label: 'Mobile', icon: Smartphone },
//     tablet: { w: 768, h: 1024, label: 'Tablet', icon: Tablet },
//     desktop: { w: 1280, h: 800, label: 'Desktop', icon: Monitor },
// };
// interface Rect { x: number; y: number; w: number; h: number; }
// const FS_MIN_W = 320; const FS_MIN_H = 240;
// const clampNum = (v: number, lo: number, hi: number) => Math.max(lo, Math.min(hi, v));

// interface PreviewPanelProps {
//     src?: string | null;
//     srcDoc?: string;
//     title?: string;
//     reloadKey?: number;
//     onRefresh?: () => void;
//     onRun?: () => void;
//     isRunning?: boolean;
//     statusText?: string;
//     onFullscreenChange?: (fs: boolean) => void;
//     header?: React.ReactNode;
// }
// const PreviewPanel: React.FC<PreviewPanelProps> = ({ src, srcDoc, title = 'Preview', reloadKey = 0, onRefresh, onRun, isRunning, statusText, onFullscreenChange, header }) => {
//     const [fullscreen, setFullscreen] = useState(false);
//     const [device, setDevice] = useState<Device>('fit');
//     const [rotated, setRotated] = useState(false);
//     const [rect, setRect] = useState<Rect | null>(null);
//     const [interacting, setInteracting] = useState(false);
//     const [boxEl, setBoxEl] = useState<HTMLDivElement | null>(null);
//     const [box, setBox] = useState({ w: 0, h: 0 });
//     const areaRef = useRef<HTMLDivElement | null>(null);
//     const interaction = useRef<null | { mode: 'move' | 'resize'; dir: string; sx: number; sy: number; r0: Rect; pointerId: number }>(null);

//     useEffect(() => { onFullscreenChange?.(fullscreen); }, [fullscreen, onFullscreenChange]);

//     useEffect(() => {
//         if (!boxEl) return;
//         const measure = () => setBox({ w: boxEl.clientWidth, h: boxEl.clientHeight });
//         measure();
//         const ro = new ResizeObserver(measure);
//         ro.observe(boxEl);
//         return () => ro.disconnect();
//     }, [boxEl]);

//     useLayoutEffect(() => {
//         if (!fullscreen || rect || !areaRef.current) return;
//         const aw = areaRef.current.clientWidth; const ah = areaRef.current.clientHeight;
//         const w = Math.min(1100, Math.round(aw * 0.9)); const h = Math.min(780, Math.round(ah * 0.92));
//         setRect({ x: Math.round((aw - w) / 2), y: Math.round((ah - h) / 2), w, h });
//     }, [fullscreen, rect]);

//     useEffect(() => {
//         if (!fullscreen) return;
//         const onResize = () => {
//             const a = areaRef.current; if (!a) return;
//             setRect((r) => {
//                 if (!r) return r;
//                 const w = Math.min(r.w, a.clientWidth); const h = Math.min(r.h, a.clientHeight);
//                 return { w, h, x: clampNum(r.x, 0, Math.max(0, a.clientWidth - w)), y: clampNum(r.y, 0, Math.max(0, a.clientHeight - h)) };
//             });
//         };
//         const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') setFullscreen(false); };
//         window.addEventListener('resize', onResize); window.addEventListener('keydown', onKey);
//         return () => { window.removeEventListener('resize', onResize); window.removeEventListener('keydown', onKey); };
//     }, [fullscreen]);

//     const begin = (mode: 'move' | 'resize', dir: string) => (e: React.PointerEvent<HTMLElement>) => {
//         if (!rect) return;
//         if (e.pointerType === 'mouse' && e.button !== 0) return;
//         e.preventDefault(); e.stopPropagation();
//         try { e.currentTarget.setPointerCapture(e.pointerId); } catch { }
//         interaction.current = { mode, dir, sx: e.clientX, sy: e.clientY, r0: { ...rect }, pointerId: e.pointerId };
//         setInteracting(true);
//         document.body.style.userSelect = 'none';
//     };
//     const onMove = (e: React.PointerEvent<HTMLElement>) => {
//         const it = interaction.current; const area = areaRef.current;
//         if (!it || !area || e.pointerId !== it.pointerId) return;
//         const bw = area.clientWidth; const bh = area.clientHeight;
//         const dx = e.clientX - it.sx; const dy = e.clientY - it.sy;
//         let { x, y, w, h } = it.r0;
//         if (it.mode === 'move') {
//             x = clampNum(x + dx, 0, Math.max(0, bw - w)); y = clampNum(y + dy, 0, Math.max(0, bh - h));
//         } else {
//             const d = it.dir;
//             if (d.includes('e')) w = it.r0.w + dx;
//             if (d.includes('s')) h = it.r0.h + dy;
//             if (d.includes('w')) { w = it.r0.w - dx; x = it.r0.x + dx; }
//             if (d.includes('n')) { h = it.r0.h - dy; y = it.r0.y + dy; }
//             if (d.includes('e')) w = Math.min(w, bw - x);
//             if (d.includes('s')) h = Math.min(h, bh - y);
//             if (d.includes('w') && x < 0) { w += x; x = 0; }
//             if (d.includes('n') && y < 0) { h += y; y = 0; }
//             if (w < FS_MIN_W) { if (d.includes('w')) x -= (FS_MIN_W - w); w = FS_MIN_W; }
//             if (h < FS_MIN_H) { if (d.includes('n')) y -= (FS_MIN_H - h); h = FS_MIN_H; }
//         }
//         setRect({ x, y, w, h });
//     };
//     const onEnd = (e: React.PointerEvent<HTMLElement>) => {
//         const it = interaction.current; if (!it) return;
//         try { e.currentTarget.releasePointerCapture(it.pointerId); } catch { }
//         interaction.current = null; setInteracting(false);
//         document.body.style.userSelect = '';
//     };
//     useEffect(() => () => { document.body.style.userSelect = ''; }, []);

//     const cycleDevice = (k: Exclude<Device, 'fit'>) => { setDevice((d) => (d === k ? 'fit' : k)); setRotated(false); };

//     const dims = device === 'fit' ? null : (rotated ? { w: DEVICES[device].h, h: DEVICES[device].w } : { w: DEVICES[device].w, h: DEVICES[device].h });
//     const scale = dims && box.w > 0 && box.h > 0 ? Math.min(1, (box.w - 16) / dims.w, (box.h - 16) / dims.h) : 1;
//     const sandboxAttr = srcDoc !== undefined && !src
//         ? 'allow-scripts allow-modals allow-forms allow-popups'
//         : 'allow-scripts allow-same-origin allow-modals allow-forms allow-popups';

//     const iframeEl = (
//         <iframe key={reloadKey} src={src || undefined} srcDoc={src ? undefined : srcDoc} title="Preview" sandbox={sandboxAttr}
//             style={{ width: '100%', height: '100%', border: 'none', display: 'block', background: '#fff', pointerEvents: interacting ? 'none' : 'auto' }} />
//     );

//     const toolbar = (
//         <div style={{ display: 'flex', alignItems: 'center', gap: 6, background: VS.editorBg, borderBottom: `1px solid ${VS.border}`, padding: '4px 8px', flexShrink: 0, height: 34, minWidth: 0, width: '100%', boxSizing: 'border-box', overflow: 'hidden' }}>
//             <div onPointerDown={fullscreen ? begin('move', '') : undefined} onPointerMove={fullscreen ? onMove : undefined} onPointerUp={fullscreen ? onEnd : undefined} onPointerCancel={fullscreen ? onEnd : undefined}
//                 style={{ flex: 1, minWidth: 0, height: '100%', display: 'flex', alignItems: 'center', gap: 8, cursor: fullscreen ? 'move' : 'default', touchAction: 'none' }}>
//                 <span style={{ color: VS.text, fontSize: 12, fontWeight: 600, flexShrink: 0 }}>{title}</span>
//                 {dims && <span style={{ color: VS.textDim, fontSize: 11, whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>{dims.w}×{dims.h}{scale < 1 ? ` · ${Math.round(scale * 100)}%` : ''}</span>}
//             </div>
//             {fullscreen && onRun && (
//                 <button onClick={onRun} disabled={isRunning} title="Run Code (Ctrl+Enter)"
//                     style={{ background: '#94c73d', border: 'none', color: '#073f4e', cursor: isRunning ? 'wait' : 'pointer', padding: '4px 10px', borderRadius: 3, fontSize: 11.5, fontWeight: 800, display: 'flex', alignItems: 'center', gap: 5, flexShrink: 0 }}>
//                     {isRunning ? <Loader2 size={12} className="mlab-spin" /> : <Play size={12} fill="#073f4e" />}
//                     {isRunning ? 'Running…' : 'Run'}
//                 </button>
//             )}
//             {fullscreen && onRun && <div style={{ width: 1, height: 16, background: VS.borderStrong, margin: '0 4px', flexShrink: 0 }} />}
//             {(Object.keys(DEVICES) as Array<Exclude<Device, 'fit'>>).map((k) => {
//                 const D = DEVICES[k];
//                 const on = device === k;
//                 return (
//                     <button key={k} title={`${D.label} (${D.w}×${D.h}) — click again to fit`} aria-label={D.label} aria-pressed={on} onClick={() => cycleDevice(k)}
//                         style={{ background: on ? '#0e639c' : 'transparent', border: 'none', color: on ? '#fff' : VS.text, padding: 4, borderRadius: 3, cursor: 'pointer', display: 'flex', alignItems: 'center', flexShrink: 0 }}>
//                         <D.icon size={14} />
//                     </button>
//                 );
//             })}
//             <div style={{ width: 1, height: 16, background: VS.borderStrong, margin: '0 4px', flexShrink: 0 }} />
//             <button title="Rotate" aria-label="Rotate" disabled={device === 'fit'} onClick={() => setRotated((r) => !r)} style={{ ...tbBtn, opacity: device === 'fit' ? 0.4 : 1, cursor: device === 'fit' ? 'not-allowed' : 'pointer' }}><RotateCw size={14} /></button>
//             <button title="Reload" aria-label="Reload" onClick={onRefresh} style={tbBtn}><RefreshCw size={14} /></button>
//             <button title={fullscreen ? 'Exit fullscreen (Esc)' : 'Fullscreen preview'} aria-label="Toggle fullscreen preview" onClick={() => setFullscreen((v) => !v)} style={tbBtn}>
//                 {fullscreen ? <Minimize2 size={14} /> : <Maximize2 size={14} />}
//             </button>
//         </div>
//     );

//     const iframeBox = (
//         <div ref={setBoxEl} style={{ flex: 1, display: 'flex', alignItems: 'center', justifyContent: 'center', background: device === 'fit' ? '#fff' : '#111', overflow: 'hidden', minHeight: 0, minWidth: 0, position: 'relative' }}>
//             {(src || srcDoc) ? (
//                 dims ? (
//                     <div style={{ width: dims.w * scale, height: dims.h * scale, flexShrink: 0, boxShadow: '0 0 0 1px #3c3c3c', overflow: 'hidden' }}>
//                         <div style={{ width: dims.w, height: dims.h, transform: `scale(${scale})`, transformOrigin: '0 0' }}>{iframeEl}</div>
//                     </div>
//                 ) : (<div style={{ width: '100%', height: '100%' }}>{iframeEl}</div>)
//             ) : isRunning ? (
//                 <div style={{ color: '#e2e8f0', fontSize: 12.5, textAlign: 'center', padding: 16, margin: 'auto', background: VS.editorBg, width: '100%', height: '100%', display: 'flex', flexDirection: 'column', alignItems: 'center', justifyContent: 'center', gap: 10 }}>
//                     <Loader2 size={28} className="mlab-spin" color="#94c73d" />
//                     <div style={{ fontWeight: 600 }}>{statusText || 'Booting local runtime & dev server…'}</div>
//                     <div style={{ color: VS.textDim, fontSize: 11.5 }}>Installing packages and starting preview server</div>
//                 </div>
//             ) : (
//                 <div style={{ color: '#666', fontSize: 12, textAlign: 'center', padding: 16, margin: 'auto', background: VS.editorBg, width: '100%', height: '100%', display: 'flex', alignItems: 'center', justifyContent: 'center' }}>
//                     <span>Preview not ready — press <b>Run Code</b>.</span>
//                 </div>
//             )}
//         </div>
//     );

//     if (fullscreen) {
//         const dirs = ['n', 's', 'e', 'w', 'ne', 'nw', 'se', 'sw'];
//         return createPortal(
//             <div style={{ position: 'fixed', inset: 0, zIndex: MAX_LAYER, background: 'rgba(0,0,0,0.55)', display: 'flex', flexDirection: 'column' }}>
//                 {header && <div style={{ flexShrink: 0, background: VS.editorBg }}>{header}</div>}
//                 <div ref={areaRef} style={{ flex: 1, position: 'relative', minHeight: 0, overflow: 'hidden' }}>
//                     {rect && (
//                         <div style={{ position: 'absolute', left: rect.x, top: rect.y, width: rect.w, height: rect.h, background: VS.editorBg, display: 'flex', flexDirection: 'column', border: `1px solid ${VS.borderStrong}`, boxShadow: '0 24px 64px rgba(0,0,0,0.6)', boxSizing: 'border-box' }}>
//                             {toolbar}{iframeBox}
//                             {dirs.map((dir) => (
//                                 <div key={dir} onPointerDown={begin('resize', dir)} onPointerMove={onMove} onPointerUp={onEnd} onPointerCancel={onEnd} style={handleStyle(dir)} />
//                             ))}
//                         </div>
//                     )}
//                 </div>
//             </div>,
//             document.body
//         );
//     }
//     return (
//         <div style={{ display: 'flex', flexDirection: 'column', width: '100%', height: '100%', background: VS.editorBg, minHeight: 0, minWidth: 0, overflow: 'hidden' }}>
//             {toolbar}{iframeBox}
//         </div>
//     );
// };
// const tbBtn: React.CSSProperties = { background: 'transparent', border: 'none', color: VS.text, padding: 4, borderRadius: 3, cursor: 'pointer', display: 'flex', alignItems: 'center', flexShrink: 0 };
// function handleStyle(dir: string): React.CSSProperties {
//     const edge = 8; const corner = 16;
//     const isN = dir.includes('n'), isS = dir.includes('s'), isE = dir.includes('e'), isW = dir.includes('w');
//     const isCorner = dir.length === 2;
//     const cursor = ((isN && isW) || (isS && isE)) ? 'nwse-resize' : ((isN && isE) || (isS && isW)) ? 'nesw-resize' : (isN || isS) ? 'ns-resize' : 'ew-resize';
//     const s: React.CSSProperties = { position: 'absolute', background: 'transparent', cursor, zIndex: isCorner ? 12 : 11, touchAction: 'none' };
//     if (isCorner) {
//         s.width = corner; s.height = corner;
//         if (isN) s.top = -corner / 2; if (isS) s.bottom = -corner / 2;
//         if (isW) s.left = -corner / 2; if (isE) s.right = -corner / 2;
//     } else if (isN || isS) {
//         s.height = edge; s.left = corner / 2; s.right = corner / 2;
//         if (isN) s.top = -edge / 2; else s.bottom = -edge / 2;
//     } else {
//         s.width = edge; s.top = corner / 2; s.bottom = corner / 2;
//         if (isW) s.left = -edge / 2; else s.right = -edge / 2;
//     }
//     return s;
// }

// // ════════════════════════════════════════════════════════════════════════════
// // STATUS BAR
// // ════════════════════════════════════════════════════════════════════════════
// interface StatusBarProps {
//     engine: ExecutionEngine;
//     online: boolean;
//     bootComplete?: boolean;
//     loadingCloud?: boolean;
//     saving?: boolean;
//     saved?: boolean;
//     dirty?: boolean;
//     port?: number;
//     branch?: string;
//     files?: number;
//     isTerminalOpen?: boolean;
//     onToggleTerminal?: () => void;
// }
// const StatusBar: React.FC<StatusBarProps> = ({ engine, online, bootComplete = true, loadingCloud, saving, saved, dirty, port, branch = 'main', files, isTerminalOpen, onToggleTerminal }) => (
//     <div style={{ height: 22, background: VS.statusBg, color: '#ffffff', display: 'flex', alignItems: 'center', fontSize: 11.5, padding: '0 10px', gap: 14, flexShrink: 0, width: '100%', boxSizing: 'border-box', overflow: 'hidden', whiteSpace: 'nowrap' }}>
//         <span style={{ display: 'flex', alignItems: 'center', gap: 4, flexShrink: 0 }}><GitBranch size={12} /> {branch}</span>
//         <span style={{ display: 'flex', alignItems: 'center', gap: 4, opacity: 0.9, flexShrink: 0 }}>
//             {engine === 'daytona' ? <Cloud size={12} /> : <Cpu size={12} />}
//             {engine === 'daytona' ? 'Daytona Cloud' : engine === 'webcontainer' ? 'WebContainer' : 'Local Sandbox'}
//         </span>
//         {files != null && <span style={{ opacity: 0.9, flexShrink: 0 }}>{files} files</span>}
//         <div style={{ flex: 1, minWidth: 0 }} />
//         {!bootComplete && <span style={{ display: 'flex', alignItems: 'center', gap: 4, flexShrink: 0 }}><Loader2 size={11} className="mlab-spin" /> Loading project…</span>}
//         {bootComplete && loadingCloud && <span style={{ display: 'flex', alignItems: 'center', gap: 4, flexShrink: 0 }}><Loader2 size={11} className="mlab-spin" /> Loading saved files…</span>}
//         {bootComplete && !loadingCloud && saving && <span style={{ display: 'flex', alignItems: 'center', gap: 4, flexShrink: 0 }}><Loader2 size={11} className="mlab-spin" /> Saving…</span>}
//         {bootComplete && !loadingCloud && !saving && dirty && <span style={{ opacity: 0.9, flexShrink: 0 }}>Unsaved…</span>}
//         {bootComplete && !loadingCloud && !saving && !dirty && saved && <span style={{ display: 'flex', alignItems: 'center', gap: 4, flexShrink: 0 }}><CheckCircle2 size={11} /> Saved</span>}
//         <span style={{ display: 'flex', alignItems: 'center', gap: 4, flexShrink: 0 }}>{online ? <Wifi size={11} /> : <WifiOff size={11} />} {online ? 'Online' : 'Offline draft'}</span>
//         {port != null && <span style={{ flexShrink: 0 }}>Port {port}</span>}
//         <span style={{ flexShrink: 0 }}>UTF-8</span><span style={{ flexShrink: 0 }}>LF</span>
//         {onToggleTerminal && (
//             <button onClick={onToggleTerminal} style={{ background: 'rgba(255,255,255,0.14)', border: 'none', color: '#fff', cursor: 'pointer', display: 'flex', alignItems: 'center', gap: 4, flexShrink: 0, padding: '1px 7px', borderRadius: 3, fontWeight: 600 }} title="Toggle Terminal (Ctrl+`)">
//                 <SquareTerminal size={12} /> {isTerminalOpen ? 'Hide Terminal' : 'Show Terminal'}
//             </button>
//         )}
//     </div>
// );

// // ════════════════════════════════════════════════════════════════════════════
// // COMMAND PALETTE
// // ════════════════════════════════════════════════════════════════════════════
// interface PaletteCmd { id: string; label: string; category?: string; shortcut?: string; run: () => void; }
// const CommandPalette: React.FC<{ open: boolean; commands: PaletteCmd[]; onClose: () => void; }> = ({ open, commands, onClose }) => {
//     const [q, setQ] = useState(''); const [idx, setIdx] = useState(0);
//     const inputRef = useRef<HTMLInputElement>(null);
//     const listRef = useRef<HTMLDivElement>(null);
//     useEffect(() => { if (open) { setQ(''); setIdx(0); setTimeout(() => inputRef.current?.focus(), 20); } }, [open]);
//     const filtered = useMemo(() => { const n = q.toLowerCase().trim(); if (!n) return commands; return commands.filter(c => c.label.toLowerCase().includes(n) || (c.category || '').toLowerCase().includes(n)); }, [q, commands]);
//     useEffect(() => { (listRef.current?.children[idx] as HTMLElement | undefined)?.scrollIntoView?.({ block: 'nearest' }); }, [idx]);
//     if (!open) return null;
//     return createPortal(
//         <div onClick={onClose} style={{ position: 'fixed', inset: 0, zIndex: MAX_LAYER, background: 'rgba(0,0,0,0.35)', display: 'flex', justifyContent: 'center', alignItems: 'flex-start', paddingTop: '10vh' }}>
//             <div onClick={(e) => e.stopPropagation()} role="dialog" aria-label="Command palette" style={{ width: 'min(600px, 90vw)', background: VS.sidebarBg, border: '1px solid #454545', borderRadius: 4, boxShadow: '0 20px 60px rgba(0,0,0,0.6)', overflow: 'hidden' }}>
//                 <input ref={inputRef} value={q} onChange={(e) => { setQ(e.target.value); setIdx(0); }} placeholder="Type a command…"
//                     onKeyDown={(e) => {
//                         if (e.key === 'Escape') onClose();
//                         if (e.key === 'ArrowDown') { e.preventDefault(); setIdx(i => Math.min(filtered.length - 1, i + 1)); }
//                         if (e.key === 'ArrowUp') { e.preventDefault(); setIdx(i => Math.max(0, i - 1)); }
//                         if (e.key === 'Enter') { const c = filtered[idx]; if (c) { onClose(); c.run(); } }
//                     }}
//                     style={{ width: '100%', border: 'none', outline: 'none', background: VS.borderStrong, color: VS.textBright, fontSize: 14, padding: '10px 12px', boxSizing: 'border-box' }} />
//                 <div ref={listRef} style={{ maxHeight: 320, overflow: 'auto' }}>
//                     {filtered.length === 0 && <div style={{ padding: 16, color: '#858585', fontSize: 12 }}>No matching commands.</div>}
//                     {filtered.map((c, i) => (
//                         <div key={c.id} onMouseEnter={() => setIdx(i)} onClick={() => { onClose(); c.run(); }}
//                             style={{ padding: '8px 12px', cursor: 'pointer', background: i === idx ? VS.selection : 'transparent', color: i === idx ? VS.textBright : VS.text, display: 'flex', justifyContent: 'space-between', fontSize: 13 }}>
//                             <span>{c.category && <span style={{ color: '#858585', marginRight: 6 }}>{c.category}:</span>}{c.label}</span>
//                             {c.shortcut && <span style={{ color: '#858585', fontSize: 11 }}>{c.shortcut}</span>}
//                         </div>
//                     ))}
//                 </div>
//             </div>
//         </div>,
//         document.body
//     );
// };

// // ════════════════════════════════════════════════════════════════════════════
// // MENUBAR
// // ════════════════════════════════════════════════════════════════════════════
// interface MenuItem { label: string; shortcut?: string; onClick: () => void; disabled?: boolean; }
// interface MenuDef { label: string; items: MenuItem[]; }
// const Menubar: React.FC<{ menus: MenuDef[]; onCommandPalette: () => void; rightSlot?: React.ReactNode; }> = ({ menus, onCommandPalette, rightSlot }) => {
//     const [openIdx, setOpenIdx] = useState<number | null>(null);
//     useEffect(() => {
//         if (openIdx === null) return;
//         const close = () => setOpenIdx(null);
//         const esc = (e: KeyboardEvent) => { if (e.key === 'Escape') close(); };
//         window.addEventListener('click', close); window.addEventListener('keydown', esc);
//         return () => { window.removeEventListener('click', close); window.removeEventListener('keydown', esc); };
//     }, [openIdx]);
//     return (
//         <div style={{ display: 'flex', alignItems: 'center', background: VS.menubarBg, color: VS.text, padding: '0 8px', height: 30, borderBottom: `1px solid ${VS.editorBg}`, flexShrink: 0, fontSize: 12.5, width: '100%', boxSizing: 'border-box', position: 'relative', zIndex: 50 }}>
//             <div style={{ display: 'flex', alignItems: 'center', gap: 2, position: 'relative', flexShrink: 0 }}>
//                 {menus.map((m, i) => (
//                     <div key={m.label} style={{ position: 'relative' }}>
//                         <button onClick={(e) => { e.stopPropagation(); setOpenIdx(openIdx === i ? null : i); }}
//                             onMouseEnter={() => { if (openIdx !== null) setOpenIdx(i); }}
//                             style={{ background: openIdx === i ? VS.selection : 'transparent', border: 'none', color: VS.text, padding: '4px 8px', cursor: 'pointer', fontSize: 12.5, borderRadius: 3 }}>
//                             {m.label}
//                         </button>
//                         {openIdx === i && (
//                             <div style={{ position: 'absolute', top: '100%', left: 0, marginTop: 2, background: VS.sidebarBg, border: `1px solid ${VS.borderStrong}`, borderRadius: 4, minWidth: 240, boxShadow: '0 6px 24px rgba(0,0,0,0.5)', zIndex: 100, padding: '4px 0' }}>
//                                 {m.items.map((it, j) => (
//                                     <div key={j} onClick={() => { if (!it.disabled) { setOpenIdx(null); it.onClick(); } }}
//                                         style={{ padding: '6px 16px', cursor: it.disabled ? 'not-allowed' : 'pointer', color: it.disabled ? '#5a5a5a' : VS.text, display: 'flex', justifyContent: 'space-between', gap: 24, whiteSpace: 'nowrap' }}
//                                         onMouseEnter={(e) => !it.disabled && (e.currentTarget.style.background = VS.selection)}
//                                         onMouseLeave={(e) => (e.currentTarget.style.background = 'transparent')}>
//                                         <span>{it.label}</span>{it.shortcut && <span style={{ color: '#858585', fontSize: 11 }}>{it.shortcut}</span>}
//                                     </div>
//                                 ))}
//                             </div>
//                         )}
//                     </div>
//                 ))}
//             </div>
//             <div style={{ flex: 1, display: 'flex', justifyContent: 'center', minWidth: 0, padding: '0 16px' }}>
//                 <button onClick={onCommandPalette}
//                     style={{ background: 'rgba(255,255,255,0.1)', border: '1px solid rgba(255,255,255,0.15)', color: VS.text, padding: '3px 12px', fontSize: 11.5, borderRadius: 12, cursor: 'pointer', display: 'flex', alignItems: 'center', gap: 6, width: '100%', maxWidth: 400, justifyContent: 'center', minWidth: 0 }}>
//                     <Search size={11} style={{ flexShrink: 0 }} />
//                     <span style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>Search commands (Ctrl+Shift+P)</span>
//                 </button>
//             </div>
//             <div style={{ display: 'flex', gap: 6, alignItems: 'center', flexShrink: 0 }}>
//                 {rightSlot}
//             </div>
//         </div>
//     );
// };

// // ════════════════════════════════════════════════════════════════════════════
// // KEYBOARD SHORTCUTS HOOK
// // ════════════════════════════════════════════════════════════════════════════
// interface ShortcutHandlers { onSave?: () => void; onRun?: () => void; onPush?: () => void; onPalette?: () => void; onToggleTerminal?: () => void; onToggleSidebar?: () => void; }
// function useKeyboardShortcuts(targetRef: React.RefObject<HTMLElement | null>, handlers: ShortcutHandlers) {
//     const h = useRef(handlers); h.current = handlers;
//     useEffect(() => {
//         const el = targetRef.current; if (!el) return;
//         const onKey = (e: KeyboardEvent) => {
//             const mod = e.ctrlKey || e.metaKey;
//             if (!mod) return;
//             const k = e.key.toLowerCase();
//             let fn: (() => void) | undefined;
//             if (k === 's' && !e.shiftKey) fn = h.current.onSave;
//             else if (e.key === 'Enter') fn = h.current.onRun;
//             else if (k === 'p' && e.shiftKey) fn = h.current.onPalette;
//             else if (k === 'g' && e.shiftKey) fn = h.current.onPush;
//             else if (e.key === '`') fn = h.current.onToggleTerminal;
//             else if (k === 'b' && !e.shiftKey) fn = h.current.onToggleSidebar;
//             if (fn) { e.preventDefault(); e.stopPropagation(); fn(); }
//         };
//         el.addEventListener('keydown', onKey, true);
//         return () => el.removeEventListener('keydown', onKey, true);
//     }, [targetRef]);
// }

// // ════════════════════════════════════════════════════════════════════════════
// // ACTIVE FILE & PACKAGE INSTALL BRIDGE
// // ════════════════════════════════════════════════════════════════════════════
// const ActiveFileSync: React.FC<{
//     path: string | null;
//     installPkgRef: React.MutableRefObject<((pkgName: string) => void) | null>;
// }> = ({ path, installPkgRef }) => {
//     const { sandpack } = useSandpack();
//     const spRef = useRef(sandpack); spRef.current = sandpack;

//     useEffect(() => {
//         const sp = spRef.current;
//         if (path && sp.files[path] && sp.activeFile !== path) sp.setActiveFile?.(path);
//     }, [path, sandpack.files, sandpack.activeFile]);

//     useEffect(() => {
//         installPkgRef.current = (rawPkg: string) => {
//             const sp = spRef.current;
//             const cleanPkg = rawPkg.trim().split(/\s+/)[0];
//             if (!cleanPkg) return;
//             const pkgPath = '/package.json';
//             const rawJson = sp.files[pkgPath]?.code || JSON.stringify({ name: 'mlab-workspace-project', type: 'module', dependencies: {} }, null, 2);
//             try {
//                 const parsed = JSON.parse(rawJson);
//                 parsed.dependencies = parsed.dependencies || {};
//                 const atIdx = cleanPkg.lastIndexOf('@');
//                 const pkgName = atIdx > 0 ? cleanPkg.slice(0, atIdx) : cleanPkg;
//                 const pkgVer = atIdx > 0 ? cleanPkg.slice(atIdx + 1) : '*';
//                 parsed.dependencies[pkgName] = pkgVer;
//                 const updated = JSON.stringify(parsed, null, 2);
//                 if (sp.addFile) sp.addFile(pkgPath, updated);
//                 else sp.updateFile(pkgPath, updated);
//             } catch {
//                 /* ignore malformed package.json */
//             }
//         };
//         return () => { installPkgRef.current = null; };
//     }, [installPkgRef]);

//     return null;
// };

// // ════════════════════════════════════════════════════════════════════════════
// // WEBCONTAINER SYNC BRIDGE
// // ════════════════════════════════════════════════════════════════════════════
// const WebContainerSyncBridge: React.FC<{ wcInstance: WebContainer | null; blockId: string; readOnly: boolean; canonicalKeysRef: React.MutableRefObject<Set<string>>; onSensitiveFileDetected?: (path: string, content: string) => void; }> = ({ wcInstance, blockId, readOnly, canonicalKeysRef, onSensitiveFileDetected }) => {
//     const { sandpack } = useSandpack();
//     const spRef = useRef(sandpack); spRef.current = sandpack;
//     const sensitiveRef = useRef(onSensitiveFileDetected); sensitiveRef.current = onSensitiveFileDetected;
//     const lastCodeRef = useRef<Record<string, string>>({});
//     const writingCount = useRef(0);
//     if (Object.keys(lastCodeRef.current).length === 0) Object.entries(sandpack.files).forEach(([p, f]) => { lastCodeRef.current[p] = f.code; });

//     // sandpack → WebContainer
//     useEffect(() => {
//         if (!wcInstance || readOnly) return;
//         const tid = setTimeout(() => {
//             const WORK_DIR = `/${blockId}`;
//             const beginWrite = () => { writingCount.current++; };
//             const endWrite = () => { writingCount.current = Math.max(0, writingCount.current - 1); };
//             Object.entries(sandpack.files).forEach(([path, fileObj]) => {
//                 const code = fileObj.code;
//                 if (code !== undefined && lastCodeRef.current[path] !== code) {
//                     lastCodeRef.current[path] = code;
//                     let outCode: string | Uint8Array = code;
//                     if (typeof code === 'string') {
//                         if (code.startsWith(BASE64_PREFIX)) outCode = decodeBase64ToBytes(code.substring(BASE64_PREFIX.length));
//                         else outCode = makeWellFormed(code);
//                     }
//                     const full = `${WORK_DIR}${path.startsWith('/') ? path : `/${path}`}`;
//                     const rel = path.split('/').filter(Boolean);
//                     beginWrite();
//                     if (rel.length > 1) {
//                         wcInstance.fs.mkdir(`${WORK_DIR}/` + rel.slice(0, -1).join('/'), { recursive: true })
//                             .then(() => wcInstance.fs.writeFile(full, outCode))
//                             .catch(() => wcInstance.fs.writeFile(full, outCode).catch(() => { }))
//                             .finally(endWrite);
//                     } else wcInstance.fs.writeFile(full, outCode).catch(() => { }).finally(endWrite);
//                 }
//             });
//             Object.keys(lastCodeRef.current).forEach((path) => {
//                 if (sandpack.files[path] === undefined) {
//                     delete lastCodeRef.current[path];
//                     const full = `${WORK_DIR}${path.startsWith('/') ? path : `/${path}`}`;
//                     wcInstance.fs.rm(full, { force: true }).catch(() => { });
//                 }
//             });
//         }, 500);
//         return () => clearTimeout(tid);
//     }, [sandpack.files, wcInstance, blockId, readOnly]);

//     // WebContainer → sandpack (npm install, generated files, etc.)
//     useEffect(() => {
//         if (!wcInstance || readOnly) return;
//         let mounted = true; let inFlight = false; let intervalId: any = null; let debounce: any = null; let watcher: any = null;
//         const walk = async (dir: string, rel: string, acc: Record<string, string>, seen: Set<string>) => {
//             let entries: any[]; try { entries = await wcInstance.fs.readdir(dir, { withFileTypes: true } as any); } catch { return; }
//             for (const e of entries) {
//                 const name = typeof e === 'string' ? e : e.name;
//                 const isDir = typeof e === 'string' ? false : e.isDirectory?.();
//                 const rp = `${rel}/${name}`;
//                 if (shouldIgnorePath(rp)) continue;
//                 seen.add(rp);
//                 if (isDir) await walk(`${dir}/${name}`, rp, acc, seen);
//                 else {
//                     const isBin = BINARY_EXTS.some(x => name.toLowerCase().endsWith(x));
//                     try {
//                         if (isBin) {
//                             const buf = await wcInstance.fs.readFile(`${dir}/${name}`);
//                             if (buf.length > MAX_BINARY_BYTES) continue;
//                             acc[rp] = `${BASE64_PREFIX}${bytesToBase64(buf)}`;
//                         } else {
//                             const txt = await wcInstance.fs.readFile(`${dir}/${name}`, 'utf-8');
//                             if (txt.length > MAX_TEXT_BYTES) continue;
//                             acc[rp] = txt;
//                         }
//                     } catch { }
//                 }
//             }
//         };
//         const sync = async () => {
//             if (writingCount.current > 0 || inFlight || !mounted) return;
//             inFlight = true;
//             try {
//                 const sp = spRef.current;
//                 const disk: Record<string, string> = {}; const seen = new Set<string>();
//                 await walk(`/${blockId}`, '', disk, seen);
//                 for (const [rp, c] of Object.entries(disk)) {
//                     if (!mounted) break;
//                     const cur = sp.files[rp]?.code;
//                     if (c !== cur && c !== lastCodeRef.current[rp]) {
//                         lastCodeRef.current[rp] = c; canonicalKeysRef.current.add(rp);
//                         if (isSensitivePath(rp)) sensitiveRef.current?.(rp, c);
//                         if (sp.files[rp] !== undefined) sp.updateFile(rp, c);
//                         else sp.addFile?.(rp, c);
//                     }
//                 }
//                 for (const spPath of Object.keys(sp.files)) {
//                     const cp = spPath.startsWith('/') ? spPath : `/${spPath}`;
//                     if (!seen.has(cp) && !shouldIgnorePath(cp)) {
//                         delete lastCodeRef.current[cp]; canonicalKeysRef.current.delete(cp);
//                         sp.deleteFile?.(cp);
//                     }
//                 }
//             } catch { }
//             inFlight = false;
//         };
//         const setup = async () => {
//             try {
//                 const w = (wcInstance.fs as any).watch?.(`/${blockId}`, { recursive: true }, () => { if (debounce) clearTimeout(debounce); debounce = setTimeout(sync, 400); });
//                 if (w && typeof w.close === 'function') watcher = w;
//                 else throw new Error('no watch');
//             } catch { intervalId = setInterval(sync, 2500); }
//         };
//         setup();
//         return () => { mounted = false; if (intervalId) clearInterval(intervalId); if (debounce) clearTimeout(debounce); if (watcher?.close) try { watcher.close(); } catch { } };
//     }, [wcInstance, blockId, canonicalKeysRef, readOnly]);
//     return null;
// };

// // ════════════════════════════════════════════════════════════════════════════
// // STATE HARVESTER
// // ════════════════════════════════════════════════════════════════════════════
// const StateHarvester: React.FC<{
//     readOnly: boolean;
//     onChange: (a: { snapshot: string; dependencies: Record<string, string>; immediate: boolean }) => void;
//     onLiveFiles?: (f: Record<string, string>) => void;
//     envConsentRef: React.MutableRefObject<Record<string, 'saved' | 'local'>>;
// }> = ({ readOnly, onChange, onLiveFiles, envConsentRef }) => {
//     const { sandpack } = useSandpack();
//     const spRef = useRef(sandpack); spRef.current = sandpack;
//     const onChangeRef = useRef(onChange); onChangeRef.current = onChange;
//     const onLiveRef = useRef(onLiveFiles); onLiveRef.current = onLiveFiles;
//     const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
//     const baselineRef = useRef<Record<string, string> | null>(null);
//     const touchedRef = useRef(false);

//     const collect = useCallback((): Record<string, string> => {
//         const cur: Record<string, string> = {};
//         for (const [p, f] of Object.entries(spRef.current.files)) {
//             const cp = p.startsWith('/') ? p : `/${p}`;
//             if (f && !f.hidden && typeof f.code === 'string') cur[cp] = f.code;
//         }
//         return cur;
//     }, []);

//     const harvest = useCallback(() => {
//         const cur = collect();
//         onLiveRef.current?.(cur);
//         let deps = {}; try { if (cur['/package.json']) deps = JSON.parse(cur['/package.json']).dependencies || {}; } catch { }
//         const snapshot = createSafeSnapshot(cur, envConsentRef.current);
//         onChangeRef.current({ snapshot, dependencies: deps, immediate: false });
//     }, [collect, envConsentRef]);

//     useEffect(() => {
//         if (readOnly) return;
//         const cur = collect();
//         if (baselineRef.current === null) { baselineRef.current = cur; return; }
//         if (!touchedRef.current) {
//             const base = baselineRef.current;
//             const keys = new Set([...Object.keys(base), ...Object.keys(cur)]);
//             let same = true;
//             for (const k of keys) { if (base[k] !== cur[k]) { same = false; break; } }
//             if (same) return;
//             touchedRef.current = true;
//         }
//         if (timer.current) clearTimeout(timer.current);
//         timer.current = setTimeout(harvest, 250);
//         return () => { if (timer.current) clearTimeout(timer.current); };
//     }, [sandpack.files, readOnly, collect, harvest]);

//     return null;
// };

// let globalNpmMutex: Promise<void> = Promise.resolve();

// const yieldToMain = () =>
//     new Promise<void>((resolve) => {
//         if (typeof requestAnimationFrame !== 'undefined') {
//             requestAnimationFrame(() => setTimeout(resolve, 0));
//         } else {
//             setTimeout(resolve, 0);
//         }
//     });

// // ════════════════════════════════════════════════════════════════════════════
// // MAIN COMPONENT
// // ════════════════════════════════════════════════════════════════════════════
// export const CodeSandboxPlayer: React.FC<CodeSandboxPlayerProps> = ({
//     block, learnerAns, onChange, readOnly = false, portalTarget, submissionId, height = 750,
// }) => {
//     const toast = useToast();
//     const [isMaximized, setIsMaximized] = useState(false);
//     const [previewFullscreen, setPreviewFullscreen] = useState(false);
//     const [pendingZipFile, setPendingZipFile] = useState<Blob | null>(null);
//     const [importingStatus, setImportingStatus] = useState<string | null>(null);
//     const onChangeRef = useRef(onChange);
//     const blockRef = useRef(block); blockRef.current = block;

//     const [showGithubModal, setShowGithubModal] = useState(false);
//     const [githubUrl, setGithubUrl] = useState('');
//     const [isFetchingGithub, setIsFetchingGithub] = useState(false);

//     const [isOnline, setIsOnline] = useState<boolean>(() => (typeof navigator !== 'undefined' ? navigator.onLine : true));
//     const [isPushingDaytona, setIsPushingDaytona] = useState(false);
//     const [queuedDaytonaPush, setQueuedDaytonaPush] = useState(false);
//     const [cloudPreview, setCloudPreview] = useState<{ url: string; token?: string } | null>(null);
//     const [localHtmlSrcDoc, setLocalHtmlSrcDoc] = useState<string>('');
//     const [forceDaytonaFallback, setForceDaytonaFallback] = useState(false);
//     const [loadingCloudSnapshot, setLoadingCloudSnapshot] = useState(false);

//     // Shell state
//     const [activeView, setActiveView] = useState<ActivityView>('explorer');
//     const [openTabs, setOpenTabs] = useState<string[]>([]);
//     const [activeTab, setActiveTab] = useState<string | null>(null);
//     const openTabsRef = useRef<string[]>([]); openTabsRef.current = openTabs;
//     const [cmdOpen, setCmdOpen] = useState(false);
//     const [saving, setSaving] = useState(false);
//     const [justSaved, setJustSaved] = useState(false);
//     const [dirty, setDirty] = useState(false);
//     const [isTerminalOpen, setIsTerminalOpen] = useState(true);

//     const [pendingEnvQueue, setPendingEnvQueue] = useState<Array<{ path: string; content: string }>>([]);
//     const envConsentRef = useRef<Record<string, 'saved' | 'local'>>({});
//     const installPkgRef = useRef<((pkgName: string) => void) | null>(null);
//     const hasLocalEditsRef = useRef<boolean>(false);
//     const hydratedStoragePathRef = useRef<string>('');
//     const previewUrlRef = useRef('');

//     useEffect(() => { onChangeRef.current = onChange; }, [onChange]);
//     const safeBlockId = useMemo(() => sanitizeBlockId(block?.id), [block?.id]);
//     const resolvedSubmissionId = useMemo(() => {
//         if (submissionId) return submissionId;
//         if (typeof window === 'undefined') return '';
//         return new URLSearchParams(window.location.search).get('submissionId') || '';
//     }, [submissionId]);

//     const assignedPort = useMemo(() => {
//         let h = 0; const s = safeBlockId;
//         for (let i = 0; i < s.length; i++) h = s.charCodeAt(i) + ((h << 5) - h);
//         return 5000 + (Math.abs(h) % 1000);
//     }, [safeBlockId]);

//     const starterKey = useMemo(() => {
//         const f = block?.initialFiles || {};
//         const keys = Object.keys(f);
//         const total = keys.reduce((n, k) => n + (f[k]?.length || 0), 0);
//         return `${keys.length}:${total}`;
//     }, [block?.initialFiles]);

//     const notify = useCallback((type: 'error' | 'info', message: string) => {
//         (toast as any)?.[type]?.(message);
//     }, [toast]);

//     const queueEnvConsent = useCallback((path: string, content: string) => {
//         const cp = path.startsWith('/') ? path : `/${path}`;
//         if (!isSensitivePath(cp)) return;
//         if (envConsentRef.current[cp]) return;
//         let stored: 'saved' | 'local' | null = null;
//         try { stored = localStorage.getItem(envConsentKey(safeBlockId, cp)) as 'saved' | 'local' | null; } catch { }
//         if (stored === 'saved' || stored === 'local') { envConsentRef.current[cp] = stored; return; }
//         setPendingEnvQueue(prev => prev.some(i => i.path === cp) ? prev : [...prev, { path: cp, content }]);
//     }, [safeBlockId]);

//     const resolveEnvConsent = useCallback((choice: 'saved' | 'local') => {
//         if (pendingEnvQueue.length === 0) return;
//         const { path, content } = pendingEnvQueue[0];
//         envConsentRef.current[path] = choice;
//         try {
//             localStorage.setItem(envConsentKey(safeBlockId, path), choice);
//             if (choice === 'local') localStorage.setItem(envContentKey(safeBlockId, path), content);
//             else localStorage.removeItem(envContentKey(safeBlockId, path));
//         } catch { }
//         setPendingEnvQueue(prev => prev.slice(1));
//         flushSaveRef.current(true);
//     }, [pendingEnvQueue, safeBlockId]);

//     const initialBootData = useMemo(() => {
//         const parsedFiles = parseAndRepairLearnerSnapshot(learnerAns?.snapshot || learnerAns, block?.template);
//         const hasInlineSnapshot = Boolean(parsedFiles && Object.keys(parsedFiles).length > 0 && !learnerAns?.storagePath);
//         const raw = hasInlineSnapshot ? parsedFiles! : { ...(block?.initialFiles || {}) };
//         const filesToLoad = sanitizeProjectFiles(raw);
//         const localEnv = loadLocalOnlyEnvFiles(safeBlockId);
//         Object.entries(localEnv).forEach(([p, c]) => { filesToLoad[p] = c; envConsentRef.current[p] = 'local'; });
//         const tpl = getEffectiveTemplate(filesToLoad, block?.template);
//         return {
//             files: processProjectData(filesToLoad, assignedPort, tpl, safeBlockId),
//             template: tpl,
//             hasSnapshot: hasInlineSnapshot,
//         };
//         // eslint-disable-next-line react-hooks/exhaustive-deps
//     }, [safeBlockId]);

//     const [lockedFiles, setLockedFiles] = useState(() => initialBootData.files);
//     const lockedFilesRef = useRef(lockedFiles);
//     useEffect(() => { lockedFilesRef.current = lockedFiles; }, [lockedFiles]);

//     const [bootComplete, setBootComplete] = useState<boolean>(() => {
//         if (learnerAns?.storagePath) return false;
//         const hasInlineStarter = Boolean(block?.initialFiles && Object.keys(block.initialFiles).length > 0);
//         if (block?.initialFilesStoragePath && !hasInlineStarter && !initialBootData.hasSnapshot) return false;
//         return true;
//     });

//     const [template, setTemplate] = useState<any>(() => initialBootData.template);
//     const latestFrontendFilesRef = useRef<Record<string, string>>(initialBootData.files);
//     const hadInitialSnapshotRef = useRef<boolean>(initialBootData.hasSnapshot);
//     const [runId, setRunId] = useState(Date.now().toString());

//     const executionEngine: ExecutionEngine = useMemo(() => {
//         const rawTpl = String(block?.template || template || '').toLowerCase();
//         if (forceDaytonaFallback) return 'daytona';
//         if (['node', 'python', 'sql'].includes(rawTpl)) return 'daytona';
//         const isReact = rawTpl.includes('react') || Object.keys(lockedFiles).some(p => /\.(jsx|tsx)$/i.test(p));
//         if (isReact) return (typeof window !== 'undefined' && Boolean((window as any).crossOriginIsolated)) ? 'webcontainer' : 'daytona';
//         return 'local-browser';
//     }, [block?.template, template, lockedFiles, forceDaytonaFallback]);

//     const canonicalKeysRef = useRef<Set<string>>(new Set(Object.keys(initialBootData.files).map(p => p.startsWith('/') ? p : '/' + p)));

//     const saveDebounceRef = useRef<ReturnType<typeof setTimeout> | null>(null);
//     const lastSavedSnapshotRef = useRef<string>(
//         initialBootData.hasSnapshot ? createSafeSnapshot(initialBootData.files, envConsentRef.current) : ''
//     );
//     const warnedDroppedFilesRef = useRef<Set<string>>(new Set());

//     // 1. Recover unflushed offline draft from IndexedDB once on mount
//     useEffect(() => {
//         let mounted = true;
//         loadOfflineDraft(`web_sandbox_${safeBlockId}`).then((cached) => {
//             if (!mounted || !cached || !cached.dirty || !cached.files || Object.keys(cached.files).length === 0) return;
//             const remoteMs = learnerAns?.lastSavedAt ? new Date(learnerAns.lastSavedAt).getTime() : 0;
//             const localMs = cached.updatedAt ? new Date(cached.updatedAt).getTime() : 0;
//             if (localMs > remoteMs && !hasLocalEditsRef.current) {
//                 const sanitized = sanitizeProjectFiles(cached.files);
//                 const tpl = getEffectiveTemplate(sanitized, block?.template);
//                 const processed = processProjectData(sanitized, assignedPort, tpl, safeBlockId);
//                 setLockedFiles(processed);
//                 setTemplate(resolveSandpackTemplate(tpl));
//                 latestFrontendFilesRef.current = processed;
//                 canonicalKeysRef.current = new Set(Object.keys(processed).map(p => p.startsWith('/') ? p : '/' + p));
//                 hadInitialSnapshotRef.current = true;
//                 hasLocalEditsRef.current = true;
//                 setOpenTabs([]);
//                 setActiveTab(null);
//                 setRunId(Date.now().toString());
//                 setBootComplete(true);
//                 setLoadingCloudSnapshot(false);
//                 setTimeout(() => flushSaveRef.current(true), 500);
//             }
//         });
//         return () => { mounted = false; };
//         // eslint-disable-next-line react-hooks/exhaustive-deps
//     }, [safeBlockId]);

//     // 2. Hydrate from learnerAns.storagePath / inline learnerAns.snapshot / starter code
//     useEffect(() => {
//         let cancelled = false;

//         const loadProject = async () => {
//             try {
//                 if (hasLocalEditsRef.current) return;

//                 const blk = blockRef.current;
//                 const learnerStoragePath = learnerAns?.storagePath || '';
//                 const needsStorageFetch = Boolean(learnerStoragePath && hydratedStoragePathRef.current !== learnerStoragePath);

//                 if (hadInitialSnapshotRef.current && !needsStorageFetch) return;

//                 setLoadingCloudSnapshot(true);

//                 let rawFilesToLoad: Record<string, string> = {};
//                 let isLearnerAnswer = false;

//                 // Priority 1: Offloaded learner snapshot in Firebase Storage
//                 if (needsStorageFetch) {
//                     try {
//                         const fetchedRaw = await measurePerformance(
//                             'learner_snapshot_storage_fetch',
//                             async () => {
//                                 const storage = getStorage();
//                                 const jsonRef = fbStorageRef(storage, learnerStoragePath);
//                                 const buffer = await getBytes(jsonRef);
//                                 return new TextDecoder().decode(buffer);
//                             },
//                             { storagePath: learnerStoragePath, blockId: safeBlockId }
//                         );
//                         const parsedOffloaded = parseAndRepairLearnerSnapshot(fetchedRaw, blk?.template);
//                         if (parsedOffloaded && Object.keys(parsedOffloaded).length > 0) {
//                             rawFilesToLoad = parsedOffloaded;
//                             isLearnerAnswer = true;
//                             hydratedStoragePathRef.current = learnerStoragePath;
//                         }
//                     } catch (err: any) {
//                         reportSandboxCrash('LearnerSnapshotFetchError', err.message || 'Failed to fetch learner snapshot from Storage', err.stack, { storagePath: learnerStoragePath });
//                     }
//                 }

//                 // Priority 2: Inline learner snapshot in Firestore
//                 if (!isLearnerAnswer) {
//                     const parsedInline = parseAndRepairLearnerSnapshot(learnerAns?.snapshot || learnerAns, blk?.template);
//                     if (parsedInline && Object.keys(parsedInline).length > 0) {
//                         rawFilesToLoad = parsedInline;
//                         isLearnerAnswer = true;
//                     }
//                 }

//                 // Priority 3: Starter files (inline or offloaded)
//                 if (!isLearnerAnswer) {
//                     rawFilesToLoad = { ...(blk?.initialFiles || {}) };
//                     if (Object.keys(rawFilesToLoad).length === 0 && blk?.initialFilesStoragePath) {
//                         try {
//                             rawFilesToLoad = await measurePerformance(
//                                 'starter_code_storage_fetch',
//                                 async () => {
//                                     const storage = getStorage();
//                                     const jsonRef = fbStorageRef(storage, blk.initialFilesStoragePath!);
//                                     const buffer = await getBytes(jsonRef);
//                                     const jsonStr = new TextDecoder().decode(buffer);
//                                     return JSON.parse(jsonStr);
//                                 },
//                                 { storagePath: blk.initialFilesStoragePath || '', blockId: safeBlockId }
//                             );
//                         } catch (err: any) {
//                             reportSandboxCrash('StarterCodeFetchError', err.message || 'Failed to fetch offloaded starter code', err.stack, { storagePath: blk.initialFilesStoragePath });
//                         }
//                     }
//                 }

//                 if (cancelled || hasLocalEditsRef.current) return;
//                 if (Object.keys(rawFilesToLoad).length === 0) return;

//                 const filesToLoad = sanitizeProjectFiles(rawFilesToLoad);
//                 const localEnvFiles = loadLocalOnlyEnvFiles(safeBlockId);
//                 Object.entries(localEnvFiles).forEach(([path, content]) => {
//                     filesToLoad[path] = content;
//                     envConsentRef.current[path] = 'local';
//                 });

//                 const tpl = getEffectiveTemplate(filesToLoad, blk?.template);
//                 const processed = processProjectData(filesToLoad, assignedPort, tpl, safeBlockId);
//                 const processedSerialized = createSafeSnapshot(processed, envConsentRef.current);

//                 if (processedSerialized === createSafeSnapshot(latestFrontendFilesRef.current, envConsentRef.current)) {
//                     if (isLearnerAnswer) {
//                         hadInitialSnapshotRef.current = true;
//                         lastSavedSnapshotRef.current = processedSerialized;
//                     }
//                     return;
//                 }

//                 setLockedFiles(processed);
//                 setTemplate(resolveSandpackTemplate(tpl));
//                 canonicalKeysRef.current = new Set(Object.keys(processed).map(p => p.startsWith('/') ? p : '/' + p));
//                 latestFrontendFilesRef.current = processed;
//                 if (isLearnerAnswer) {
//                     hadInitialSnapshotRef.current = true;
//                     lastSavedSnapshotRef.current = processedSerialized;
//                 }
//                 setOpenTabs([]);
//                 setActiveTab(null);
//                 setRunId(Date.now().toString());
//             } finally {
//                 if (!cancelled) {
//                     setLoadingCloudSnapshot(false);
//                     setBootComplete(true);
//                 }
//             }
//         };

//         loadProject();
//         return () => { cancelled = true; };
//         // eslint-disable-next-line react-hooks/exhaustive-deps
//     }, [learnerAns?.storagePath, starterKey, block?.initialFilesStoragePath, block?.template, assignedPort, safeBlockId]);

//     useEffect(() => {
//         if (executionEngine === 'local-browser') {
//             setLocalHtmlSrcDoc(buildLocalHtmlBundle(latestFrontendFilesRef.current, safeBlockId));
//         }
//     }, [executionEngine, lockedFiles, safeBlockId]);

//     useEffect(() => {
//         if (openTabs.length > 0) return;
//         const files = Object.keys(latestFrontendFilesRef.current);
//         if (files.length === 0) return;
//         const preferred = ['/src/App.tsx', '/src/App.jsx', '/src/App.js', '/index.html', '/index.js', '/src/main.tsx', '/src/main.jsx'];
//         const first = preferred.find(p => files.includes(p)) || files[0];
//         setOpenTabs([first]); setActiveTab(first);
//     }, [lockedFiles, openTabs.length]);

//     const [previewUrl, setPreviewUrl] = useState<string>('');
//     useEffect(() => { previewUrlRef.current = previewUrl; }, [previewUrl]);
//     const [wcInstance, setWcInstance] = useState<WebContainer | null>(null);
//     const [statusText, setStatusText] = useState('Ready');
//     const [wcReady, setWcReady] = useState(false);
//     const [iframeKey, setIframeKey] = useState(0);
//     const [bootFailed, setBootFailed] = useState(false);
//     const [isStartingServer, setIsStartingServer] = useState(false);
//     const previewOriginRef = useRef<string>('');
//     const wcInstanceRef = useRef<WebContainer | null>(null);

//     const [activeTerminalTab, setActiveTerminalTab] = useState<'logs' | 'shell'>('shell');
//     const debugTerminalRef = useRef<HTMLDivElement>(null);
//     const shellTerminalRef = useRef<HTMLDivElement>(null);
//     const debugXtermRef = useRef<Terminal | null>(null);
//     const shellXtermRef = useRef<Terminal | null>(null);
//     const debugFitRef = useRef<FitAddon | null>(null);
//     const shellFitRef = useRef<FitAddon | null>(null);
//     const devProcessRef = useRef<WebContainerProcess | null>(null);
//     const shellProcessRef = useRef<WebContainerProcess | null>(null);
//     const shellWriterRef = useRef<WritableStreamDefaultWriter<string> | null>(null);
//     const resizeObserverRef = useRef<ResizeObserver | null>(null);
//     const shellResizeObserverRef = useRef<ResizeObserver | null>(null);

//     const flushSave = useCallback((isImmediate = false) => {
//         if (!hasLocalEditsRef.current && !hadInitialSnapshotRef.current) return;
//         if (loadingCloudSnapshot) return;

//         const filtered: Record<string, string> = {};
//         for (const [p, c] of Object.entries(latestFrontendFilesRef.current)) {
//             filtered[p] = c;
//             if (isSensitivePath(p) && envConsentRef.current[p] === 'local') try { localStorage.setItem(envContentKey(safeBlockId, p), c); } catch { }
//         }
//         if (Object.keys(filtered).length === 0) return;
//         if (!readOnly) {
//             saveOfflineDraft(`web_sandbox_${safeBlockId}`, { files: filtered, dirty: !navigator.onLine, updatedAt: new Date().toISOString() });
//         }
//         if (!onChangeRef.current || readOnly) return;

//         const serialized = createSafeSnapshot(filtered, envConsentRef.current, (path) => {
//             if (!warnedDroppedFilesRef.current.has(path)) {
//                 warnedDroppedFilesRef.current.add(path);
//                 toast?.error(`"${path}" exceeds the maximum assessment file size and was omitted from cloud save.`);
//             }
//         });
//         const unchanged = !isImmediate && serialized === lastSavedSnapshotRef.current;
//         if (unchanged) {
//             setDirty(false);
//             setSaving(false);
//             return;
//         }
//         let deps = {}; try { if (filtered['/package.json']) deps = JSON.parse(filtered['/package.json']).dependencies || {}; } catch { }
//         const pending = serialized;

//         measurePerformance('ide_autosave_commit', async () => {
//             const r = onChangeRef.current!({ snapshot: serialized, dependencies: deps, immediate: isImmediate });
//             if (r && typeof (r as any).then === 'function') await (r as Promise<void>);
//         }, { blockId: safeBlockId, fileCount: String(Object.keys(filtered).length) })
//             .then(() => {
//                 lastSavedSnapshotRef.current = pending;
//                 hadInitialSnapshotRef.current = true;
//                 setSaving(false);
//                 setDirty(false);
//                 setJustSaved(true);
//                 saveOfflineDraft(`web_sandbox_${safeBlockId}`, { files: filtered, dirty: false, updatedAt: new Date().toISOString() });
//             })
//             .catch((err: any) => {
//                 setSaving(false);
//                 reportSandboxCrash('AutoSaveError', err.message || 'Firestore auto-save rejected', err.stack, { blockId: block?.id });
//             });
//     }, [block?.id, safeBlockId, readOnly, toast, loadingCloudSnapshot]);
//     const flushSaveRef = useRef(flushSave);
//     useEffect(() => { flushSaveRef.current = flushSave; }, [flushSave]);

//     const scheduleSave = useCallback(() => {
//         if (saveDebounceRef.current) clearTimeout(saveDebounceRef.current);
//         saveDebounceRef.current = setTimeout(() => {
//             flushSaveRef.current(false);
//             saveDebounceRef.current = null;
//         }, 400);
//     }, []);

//     const handleLiveFilesUpdate = useCallback((liveFiles: Record<string, string>) => {
//         if (executionEngine === 'local-browser') setLocalHtmlSrcDoc(buildLocalHtmlBundle(liveFiles, safeBlockId));
//     }, [executionEngine, safeBlockId]);

//     const handleFilesChange = useCallback((answer: { snapshot: string }) => {
//         if (readOnly || loadingCloudSnapshot) return;
//         const files = safeParseSnapshot(answer.snapshot);
//         if (!files || Object.keys(files).length === 0) return;

//         const prevSerialized = createSafeSnapshot(latestFrontendFilesRef.current, envConsentRef.current);
//         latestFrontendFilesRef.current = files;

//         saveOfflineDraft(`web_sandbox_${safeBlockId}`, {
//             files,
//             dirty: true,
//             updatedAt: new Date().toISOString(),
//         });

//         const differsFromPrev = answer.snapshot !== prevSerialized;
//         const differsFromLastSaved = answer.snapshot !== lastSavedSnapshotRef.current;

//         if (differsFromPrev && differsFromLastSaved) {
//             hasLocalEditsRef.current = true;
//             setDirty(true);
//             setSaving(true);
//             scheduleSave();
//         }
//     }, [scheduleSave, readOnly, safeBlockId, loadingCloudSnapshot]);

//     const handleFileOpsNotify = useCallback((op: 'add' | 'remove' | 'rename', path: string, oldPath?: string) => {
//         hasLocalEditsRef.current = true;
//         setDirty(true);
//         if (op === 'add') canonicalKeysRef.current.add(path);
//         else if (op === 'remove') canonicalKeysRef.current.delete(path);
//         else if (op === 'rename' && oldPath) { canonicalKeysRef.current.delete(oldPath); canonicalKeysRef.current.add(path); }
//     }, []);

//     const pushToDaytona = useCallback(async () => {
//         if (!bootComplete || readOnly || isPushingDaytona) return;
//         if (!navigator.onLine) {
//             setQueuedDaytonaPush(true);
//             debugXtermRef.current?.writeln('\r\n\x1b[1;33m>> Offline: Push queued. Will retry when back online.\x1b[0m');
//             toast?.info('Offline: Push queued.');
//             return;
//         }
//         if (!resolvedSubmissionId) {
//             debugXtermRef.current?.writeln('\r\n\x1b[1;33m>> Preview Mode: Daytona needs an active submission.\x1b[0m');
//             toast?.info('Preview Mode: open as an enrolled learner to run on Daytona.');
//             return;
//         }

//         const missingAssets = findMissingAssets(latestFrontendFilesRef.current);
//         if (missingAssets.length > 0) {
//             debugXtermRef.current?.writeln(`\r\n\x1b[1;33m>> Warning: Missing referenced assets: ${missingAssets.slice(0, 4).join(', ')}\x1b[0m`);
//         }

//         setIsPushingDaytona(true); setQueuedDaytonaPush(false);
//         setIsTerminalOpen(true);
//         setActiveTerminalTab('logs');
//         debugXtermRef.current?.writeln('\r\n\x1b[1;36m>> Syncing workspace to Daytona Cloud Sandbox...\x1b[0m');

//         const clean: Record<string, string> = {};
//         const binaryRefs: Record<string, string> = {};
//         const storage = getStorage();

//         for (const [k, v] of Object.entries(latestFrontendFilesRef.current)) {
//             if (shouldIgnorePath(k) || typeof v !== 'string') continue;
//             const normKey = k.startsWith('/') ? k : `/${k}`;
//             if (v.startsWith(BASE64_PREFIX)) {
//                 try {
//                     const storagePath = `sandbox_push/${resolvedSubmissionId}/${safeBlockId}${normKey}`;
//                     await uploadBytes(fbStorageRef(storage, storagePath), decodeBase64ToBytes(v.slice(BASE64_PREFIX.length)));
//                     binaryRefs[normKey] = storagePath;
//                 } catch {
//                     /* Storage rules may not yet allow sandbox_push; text files still proceed */
//                 }
//             } else {
//                 clean[normKey] = v;
//             }
//         }

//         try {
//             const fn = httpsCallable(getFunctions(), 'pushToDaytonaSandbox');
//             const res: any = await fn({
//                 submissionId: resolvedSubmissionId,
//                 blockId: block.id,
//                 template: mapToDaytonaTemplate(block?.template || template),
//                 files: clean,
//                 binaryRefs,
//                 commitMessage: `Web IDE push (${new Date().toLocaleTimeString()})`,
//             });
//             if (res.data?.output) debugXtermRef.current?.writeln(`\x1b[0;37m${res.data.output}\x1b[0m`);
//             debugXtermRef.current?.writeln('\x1b[1;32m>> Daytona build & commit completed.\x1b[0m');
//             if (res.data?.previewUrl) { setCloudPreview({ url: res.data.previewUrl, token: res.data.previewToken }); setIframeKey(k => k + 1); }
//             flushSaveRef.current(true);
//             toast?.success('Code pushed & executed on Daytona!');
//         } catch (err: any) {
//             debugXtermRef.current?.writeln(`\r\n\x1b[1;31m>> Daytona Error: ${err.message || 'Execution failed'}\x1b[0m`);
//             toast?.error(err.message || 'Failed to push code to Daytona.');
//         } finally { setIsPushingDaytona(false); }
//     }, [bootComplete, readOnly, isPushingDaytona, resolvedSubmissionId, safeBlockId, block?.id, block?.template, template, toast]);
//     const pushToDaytonaRef = useRef(pushToDaytona);
//     useEffect(() => { pushToDaytonaRef.current = pushToDaytona; }, [pushToDaytona]);

//     const handleRunCode = useCallback(async () => {
//         if (!bootComplete) return;
//         if (!readOnly) flushSaveRef.current(true);
//         setIsTerminalOpen(true);
//         setActiveTerminalTab('logs');
//         debugXtermRef.current?.writeln(`\r\n\x1b[1;32m>> Running code (${new Date().toLocaleTimeString()})...\x1b[0m`);

//         if (executionEngine === 'local-browser') {
//             setLocalHtmlSrcDoc(buildLocalHtmlBundle(latestFrontendFilesRef.current, safeBlockId));
//             setIframeKey(k => k + 1);
//             return;
//         }

//         if (executionEngine === 'webcontainer') {
//             const wc = wcInstanceRef.current;
//             if (bootFailed || !wc) {
//                 setBootFailed(false);
//                 setRunId(Date.now().toString());
//                 return;
//             }

//             setIsStartingServer(true);
//             setPreviewUrl('');
//             setStatusText('Installing & starting dev server...');
//             const WORK_DIR = `/${safeBlockId}`;

//             try {
//                 if (devProcessRef.current) {
//                     try { devProcessRef.current.kill(); } catch { }
//                     devProcessRef.current = null;
//                 }

//                 // Sync latest sanitized files to WebContainer before running
//                 const processed = processProjectData(latestFrontendFilesRef.current, assignedPort, template, safeBlockId);
//                 for (const [relPath, content] of Object.entries(processed)) {
//                     const fullPath = `${WORK_DIR}${relPath.startsWith('/') ? relPath : `/${relPath}`}`;
//                     const parts = relPath.split('/').filter(Boolean);
//                     if (parts.length > 1) {
//                         await wc.fs.mkdir(`${WORK_DIR}/` + parts.slice(0, -1).join('/'), { recursive: true }).catch(() => { });
//                     }
//                     const payload = typeof content === 'string' && content.startsWith(BASE64_PREFIX)
//                         ? decodeBase64ToBytes(content.substring(BASE64_PREFIX.length))
//                         : makeWellFormed(String(content));
//                     await wc.fs.writeFile(fullPath, payload).catch(() => { });
//                 }

//                 debugXtermRef.current?.writeln('\x1b[1;33m>> Installing dependencies (low-memory mode)...\x1b[0m');
//                 const inst = await wc.spawn(
//                     'npm',
//                     ['install', '--no-package-lock', '--no-audit', '--no-fund', '--prefer-offline', '--legacy-peer-deps', '--force'],
//                     { cwd: WORK_DIR, env: { npm_config_cache: '/tmp/.npm', NODE_OPTIONS: '--max-old-space-size=1024' } }
//                 );
//                 inst.output.pipeTo(new WritableStream({ write: d => debugXtermRef.current?.write(d) })).catch(() => { });
//                 await inst.exit;
//                 await wc.fs.rm('/tmp/.npm', { recursive: true, force: true }).catch(() => { });

//                 debugXtermRef.current?.writeln('\x1b[1;36m>> Starting Vite dev server...\x1b[0m');
//                 const dev = await wc.spawn('npm', ['run', 'dev'], { cwd: WORK_DIR });
//                 devProcessRef.current = dev;
//                 dev.output.pipeTo(new WritableStream({ write: d => debugXtermRef.current?.write(d) })).catch(() => { });
//                 dev.exit.then((code) => {
//                     setIsStartingServer(false);
//                     if (code !== 0 && !previewUrlRef.current) {
//                         setStatusText('Server Error');
//                         debugXtermRef.current?.writeln(`\r\n\x1b[1;31m>> Dev server exited with code ${code}.\x1b[0m`);
//                     }
//                 });
//             } catch (err: any) {
//                 setIsStartingServer(false);
//                 debugXtermRef.current?.writeln(`\r\n\x1b[1;31m>> Run failed: ${err?.message || err}\x1b[0m`);
//             }
//             return;
//         }

//         pushToDaytonaRef.current();
//     }, [bootComplete, readOnly, executionEngine, safeBlockId, bootFailed, assignedPort, template]);

//     const handleRunCodeRef = useRef(handleRunCode);
//     useEffect(() => { handleRunCodeRef.current = handleRunCode; }, [handleRunCode]);

//     useEffect(() => {
//         const online = () => { setIsOnline(true); flushSaveRef.current(true); if (queuedDaytonaPush) pushToDaytonaRef.current(); };
//         const offline = () => setIsOnline(false);
//         window.addEventListener('online', online); window.addEventListener('offline', offline);
//         return () => { window.removeEventListener('online', online); window.removeEventListener('offline', offline); };
//     }, [queuedDaytonaPush]);

//     useEffect(() => {
//         const shouldFlush = () => hasLocalEditsRef.current || hadInitialSnapshotRef.current;
//         const before = () => { if (shouldFlush()) flushSaveRef.current(true); };
//         const vis = () => { if (document.visibilityState === 'hidden' && shouldFlush()) flushSaveRef.current(true); };
//         window.addEventListener('beforeunload', before); document.addEventListener('visibilitychange', vis);
//         return () => { window.removeEventListener('beforeunload', before); document.removeEventListener('visibilitychange', vis); };
//     }, []);

//     useEffect(() => () => {
//         if (saveDebounceRef.current) clearTimeout(saveDebounceRef.current);
//         if (hasLocalEditsRef.current || hadInitialSnapshotRef.current) {
//             flushSaveRef.current(true);
//         }
//     }, []);

//     useEffect(() => { const id = setInterval(() => flushSaveRef.current(false), 15000); return () => clearInterval(id); }, []);

//     useEffect(() => {
//         const onMsg = (e: MessageEvent) => {
//             if (e.data && e.data.type === 'REQUEST_CODE') {
//                 if (e.source && e.source === window.parent && window.parent !== window && e.origin && e.origin !== 'null') {
//                     window.parent.postMessage({ type: 'RECEIVE_CODE', code: JSON.stringify(latestFrontendFilesRef.current || {}) }, e.origin);
//                 }
//                 return;
//             }
//             if (previewOriginRef.current && e.origin && e.origin !== 'null' && e.origin !== previewOriginRef.current) return;
//             if (e.data?.source === 'preview-console' && e.data?.blockId === safeBlockId && debugXtermRef.current) {
//                 let prefix = '\x1b[34m[LOG]\x1b[0m';
//                 if (e.data.m === 'warn') prefix = '\x1b[33m[WARN]\x1b[0m';
//                 if (e.data.m === 'error') prefix = '\x1b[31m[ERROR]\x1b[0m';
//                 if (e.data.m === 'info') prefix = '\x1b[36m[INFO]\x1b[0m';
//                 debugXtermRef.current.writeln(`${prefix} ${String(e.data.p).slice(0, 2000)}`);
//             }
//         };
//         window.addEventListener('message', onMsg);
//         return () => window.removeEventListener('message', onMsg);
//     }, [safeBlockId]);

//     const containerRef = useRef<HTMLDivElement>(null);
//     const [hasBeenVisible, setHasBeenVisible] = useState(false);
//     useEffect(() => {
//         if (hasBeenVisible || !containerRef.current) return;
//         const io = new IntersectionObserver((es) => { if (es[0]?.isIntersecting) { setHasBeenVisible(true); io.disconnect(); } }, { threshold: 0.1 });
//         io.observe(containerRef.current);
//         return () => io.disconnect();
//     }, [hasBeenVisible]);

//     // ── Panel splitters (pixel based) ────────────────────────────────────────
//     const sideSplit = useResizable({ axis: 'x', initial: 240, min: 170, max: 640, collapseAt: 110, reserve: 48 + 320, storageKey: 'mlab_ide_side_px_v2' });
//     const rightSplit = useResizable({ axis: 'x', initial: 460, min: 240, max: 1600, reverse: true, collapseAt: 140, reserve: 240 + 1, storageKey: 'mlab_ide_preview_px_v2' });
//     const bottomSplit = useResizable({ axis: 'y', initial: 220, min: 90, max: 900, reverse: true, collapseAt: 56, reserve: 140, storageKey: 'mlab_ide_term_px_v2' });
//     const anyDragging = sideSplit.dragging || rightSplit.dragging || bottomSplit.dragging;
//     const { setCollapsed: setTermCollapsed, toggleCollapsed: toggleTermCollapsed } = bottomSplit;
//     const { toggleCollapsed: toggleSideCollapsed, setCollapsed: setSideCollapsed } = sideSplit;
//     const sidebarOpen = !sideSplit.collapsed;
//     const termCollapsed = bottomSplit.collapsed;

//     useEffect(() => {
//         if (!hasBeenVisible || !bootComplete) return;
//         let mounted = true;
//         const abort = new AbortController();
//         setPreviewUrl('');
//         const debugTerm = new Terminal({ theme: { background: '#0f172a', foreground: '#38bdf8' }, fontFamily: 'monospace', fontSize: 12, convertEol: true });
//         const debugFit = new FitAddon(); debugTerm.loadAddon(debugFit);
//         debugXtermRef.current = debugTerm; debugFitRef.current = debugFit;
//         const shellTerm = new Terminal({ theme: { background: '#0f172a', foreground: '#e2e8f0' }, fontFamily: 'monospace', fontSize: 12, convertEol: true, cursorBlink: true });
//         const shellFit = new FitAddon(); shellTerm.loadAddon(shellFit);
//         shellXtermRef.current = shellTerm; shellFitRef.current = shellFit;
//         if (debugTerminalRef.current) { try { debugTerm.open(debugTerminalRef.current); } catch { } resizeObserverRef.current = new ResizeObserver(() => { if (mounted && debugTerminalRef.current?.clientWidth) try { debugFit.fit(); } catch { } }); resizeObserverRef.current.observe(debugTerminalRef.current); }
//         if (shellTerminalRef.current) { try { shellTerm.open(shellTerminalRef.current); } catch { } shellResizeObserverRef.current = new ResizeObserver(() => { if (mounted && shellTerminalRef.current?.clientWidth) try { shellFit.fit(); shellProcessRef.current?.resize({ cols: shellTerm.cols, rows: shellTerm.rows }); } catch { } }); shellResizeObserverRef.current.observe(shellTerminalRef.current); }
//         let shellInputListener: { dispose: () => void } | null = null;
//         let serverReadyUnsub: (() => void) | null = null;

//         if (executionEngine !== 'webcontainer') {
//             setWcReady(false); setWcInstance(null); setIsStartingServer(false);
//             if (executionEngine === 'local-browser') {
//                 setStatusText('Local Sandbox Ready ($0)');
//                 debugTerm.writeln('\x1b[1;32m>> LOCAL BROWSER SANDBOX ONLINE (Instant Live Preview • $0 Cloud Cost)\x1b[0m');
//                 debugTerm.writeln('\x1b[0;37m>> Click "Run" (Ctrl+Enter) anytime to re-execute, or switch to the Shell tab to run commands.\x1b[0m\n');
//             } else {
//                 setStatusText('Daytona Cloud Ready (On-Demand)');
//                 debugTerm.writeln('\x1b[1;36m>> DAYTONA HYBRID MODE READY (Linux MicroVM • On-Demand)\x1b[0m');
//                 debugTerm.writeln('\x1b[0;37m>> Click "Run" (Ctrl+Enter) to execute in Daytona, or use the Shell tab.\x1b[0m\n');
//             }

//             printShellWelcomeGuide(shellTerm, 'hybrid');
//             let buf = '';
//             const prompt = () => shellTerm.write('\x1b[1;32m$\x1b[0m ');
//             prompt();
//             shellInputListener = shellTerm.onData((ch) => {
//                 if (!mounted) return;
//                 if (ch.startsWith('\x1b')) return;
//                 if (ch === '\r') {
//                     shellTerm.writeln('');
//                     const cmd = buf.trim(); buf = '';
//                     if (cmd === 'help') {
//                         printShellWelcomeGuide(shellTerm, 'hybrid');
//                     } else if (cmd === 'ls') {
//                         Object.keys(latestFrontendFilesRef.current).forEach(p => shellTerm.writeln(`  ${p}`));
//                     } else if (cmd.startsWith('cat ')) {
//                         const target = '/' + cmd.slice(4).trim().replace(/^\/+/, '');
//                         const content = latestFrontendFilesRef.current[target];
//                         if (content !== undefined) shellTerm.writeln(content.startsWith(BASE64_PREFIX) ? '(binary file)' : content);
//                         else shellTerm.writeln(`\x1b[1;31mcat: ${target}: No such file\x1b[0m`);
//                     } else if (cmd.startsWith('npm install') || cmd.startsWith('npm i ')) {
//                         const pkgArg = cmd.replace(/^npm\s+(install|i)\s*/, '').trim();
//                         if (!pkgArg) {
//                             shellTerm.writeln('\x1b[1;33mUsage: npm install <package-name> (e.g. npm install axios)\x1b[0m');
//                         } else {
//                             shellTerm.writeln(`\x1b[1;36m>> Adding "${pkgArg}" to /package.json and syncing with Daytona...\x1b[0m`);
//                             installPkgRef.current?.(pkgArg);
//                             setTimeout(() => pushToDaytonaRef.current(), 250);
//                         }
//                     } else if (cmd === 'npm run dev' || cmd === 'npm start' || cmd === 'run') {
//                         shellTerm.writeln('\x1b[1;32m>> Starting project...\x1b[0m');
//                         handleRunCodeRef.current();
//                     } else if (cmd === 'push' || cmd === 'git push') {
//                         pushToDaytonaRef.current();
//                     } else if (cmd === 'clear') {
//                         shellTerm.clear();
//                     } else if (cmd.length > 0) {
//                         shellTerm.writeln(`\x1b[1;36m>> Executing "${cmd}" via Daytona Cloud...\x1b[0m`);
//                         pushToDaytonaRef.current();
//                     }
//                     prompt();
//                 } else if (ch === '\u007F') {
//                     if (buf.length > 0) { buf = buf.slice(0, -1); shellTerm.write('\b \b'); }
//                 } else if (ch === '\u0003') {
//                     buf = '';
//                     shellTerm.writeln('^C');
//                     prompt();
//                 } else {
//                     const printable = ch.replace(/[\r\n\x00-\x1f]/g, '');
//                     if (printable) { buf += printable; shellTerm.write(printable); }
//                 }
//             });
//             return () => {
//                 mounted = false;
//                 if (resizeObserverRef.current) resizeObserverRef.current.disconnect();
//                 if (shellResizeObserverRef.current) shellResizeObserverRef.current.disconnect();
//                 if (shellInputListener) shellInputListener.dispose();
//                 debugTerm.dispose(); shellTerm.dispose();
//             };
//         }

//         setIsStartingServer(true);
//         setStatusText('Booting WebContainer...');
//         const boot = async () => {
//             const WORK_DIR = `/${safeBlockId}`;
//             try {
//                 const wc = await measurePerformance('webcontainer_boot_time', async () => {
//                     const inst = await getWebContainer();
//                     if (devProcessRef.current) try { devProcessRef.current.kill(); } catch { } devProcessRef.current = null;
//                     if (shellProcessRef.current) try { shellProcessRef.current.kill(); } catch { } shellProcessRef.current = null;
//                     try { await inst.fs.rm(WORK_DIR, { recursive: true, force: true }); } catch { }
//                     const tree = convertToTree(processProjectData(lockedFilesRef.current, assignedPort, template, safeBlockId));
//                     await inst.mount({ [safeBlockId]: { directory: tree } });
//                     return inst;
//                 }, { blockId: safeBlockId, template: template || 'vanilla' });
//                 if (!mounted) return;
//                 setWcInstance(wc); wcInstanceRef.current = wc; setWcReady(true);
//                 debugTerm.writeln('\x1b[1;32m>> SYSTEM ONLINE - MOUNTING FILESYSTEM\x1b[0m');
//                 await wc.fs.mkdir(`${WORK_DIR}/.bin`, { recursive: true });
//                 await wc.fs.writeFile(`${WORK_DIR}/.bin/git`, GIT_SHIM_SCRIPT);
//                 setStatusText('Installing dependencies...');
//                 debugTerm.writeln('\x1b[1;33m>> Queuing npm install...\x1b[0m');
//                 await measurePerformance('npm_install_time', async () => {
//                     await new Promise<void>(resolve => {
//                         globalNpmMutex = globalNpmMutex.then(async () => {
//                             if (!mounted) return resolve();
//                             let inst: any = null;
//                             try {
//                                 debugTerm.writeln('\x1b[1;33m>> Running npm install (low-memory mode)...\x1b[0m');
//                                 inst = await wc.spawn(
//                                     'npm',
//                                     ['install', '--no-package-lock', '--no-audit', '--no-fund', '--prefer-offline', '--legacy-peer-deps', '--force'],
//                                     { cwd: WORK_DIR, env: { npm_config_cache: '/tmp/.npm', NODE_OPTIONS: '--max-old-space-size=1024' } }
//                                 );
//                                 inst.output.pipeTo(new WritableStream({ write: d => { if (mounted) debugTerm.write(d); } }), { signal: abort.signal }).catch(() => { });
//                                 const code = await Promise.race([inst.exit, new Promise<number>((_, rej) => setTimeout(() => rej(new Error('npm install timed out')), 300000))]);
//                                 await wc.fs.rm('/tmp/.npm', { recursive: true, force: true }).catch(() => { });
//                                 if (code !== 0) debugTerm.writeln(`\r\n\x1b[1;33m>> Warning: npm install exited with code ${code}.\x1b[0m`);
//                             } catch (err: any) {
//                                 if (mounted) debugTerm.writeln(`\x1b[1;31m>> NPM Error: ${err.message || err}\x1b[0m`);
//                                 reportSandboxCrash('NpmInstallError', err.message || 'npm install failed', err.stack, { blockId: safeBlockId });
//                                 try { inst?.kill(); } catch { }
//                             }
//                             resolve();
//                         });
//                     });
//                 }, { blockId: safeBlockId });
//                 if (!mounted) return;
//                 setStatusText('Starting dev server...');
//                 debugTerm.writeln('\n\x1b[1;36m>> Booting local runtime server...\x1b[0m');
//                 const dev = await wc.spawn('npm', ['run', 'dev'], { cwd: WORK_DIR });
//                 devProcessRef.current = dev;
//                 dev.output.pipeTo(new WritableStream({ write: d => { if (mounted) debugTerm.write(d); } }), { signal: abort.signal }).catch(() => { });
//                 dev.exit.then((code) => {
//                     if (mounted) {
//                         setIsStartingServer(false);
//                         if (code !== 0 && !previewUrlRef.current) {
//                             setStatusText('Server Error');
//                             debugTerm.writeln(`\r\n\x1b[1;31m>> Dev server exited with code ${code}.\x1b[0m`);
//                         }
//                     }
//                 });
//                 const shell = await wc.spawn('jsh', { terminal: { cols: shellTerm.cols || 80, rows: shellTerm.rows || 15 }, cwd: WORK_DIR });
//                 shellProcessRef.current = shell;
//                 shell.output.pipeTo(new WritableStream({ write: d => { if (mounted) shellTerm.write(d); } }), { signal: abort.signal }).catch(() => { });
//                 const iw = shell.input.getWriter();
//                 shellWriterRef.current = iw;
//                 await iw.write('chmod +x .bin/git && export PATH="$PWD/.bin:$PATH"\nclear\n').catch(() => { });
//                 printShellWelcomeGuide(shellTerm, 'webcontainer');
//                 shellInputListener = shellTerm.onData(d => { if (mounted) iw.write(d).catch(() => { }); });
//                 serverReadyUnsub = wc.on('server-ready', (port, url) => {
//                     if (!mounted) return;
//                     try { previewOriginRef.current = new URL(url).origin; } catch { }
//                     setIsStartingServer(false);
//                     setPreviewUrl(url);
//                     setStatusText('Online');
//                     setIframeKey(k => k + 1);
//                     debugTerm.writeln(`\n\x1b[1;32m>> Preview running on port ${port}\x1b[0m\n`);
//                 });
//             } catch (err: any) {
//                 if (mounted) {
//                     setIsStartingServer(false);
//                     debugTerm.writeln(`\r\n\x1b[1;33m>> WebContainer unavailable (${err.message}). Switching to Daytona Cloud...\x1b[0m`);
//                     reportSandboxCrash('WebContainerBootError', err.message || 'WebContainer boot failed', err.stack, { blockId: safeBlockId });
//                     setForceDaytonaFallback(true);
//                 }
//             }
//         };
//         setBootFailed(false); boot();
//         const unload = () => { abort.abort(); if (devProcessRef.current) try { devProcessRef.current.kill(); } catch { } if (shellProcessRef.current) try { shellProcessRef.current.kill(); } catch { } };
//         window.addEventListener('beforeunload', unload);
//         return () => {
//             mounted = false; abort.abort(); window.removeEventListener('beforeunload', unload);
//             if (resizeObserverRef.current) resizeObserverRef.current.disconnect();
//             if (shellResizeObserverRef.current) shellResizeObserverRef.current.disconnect();
//             if (shellInputListener) shellInputListener.dispose();
//             if (serverReadyUnsub) serverReadyUnsub();
//             shellWriterRef.current = null;
//             debugTerm.dispose(); shellTerm.dispose();
//             if (devProcessRef.current) try { devProcessRef.current.kill(); } catch { }
//             if (shellProcessRef.current) try { shellProcessRef.current.kill(); } catch { }
//             setWcInstance(null);
//             setIsStartingServer(false);
//         };
//     }, [runId, template, assignedPort, safeBlockId, hasBeenVisible, bootComplete, executionEngine]);

//     // Re-fit terminals whenever the layout around them changes.
//     useEffect(() => {
//         if (!isTerminalOpen) return;
//         const fitBoth = () => {
//             try {
//                 if (debugXtermRef.current?.element && debugTerminalRef.current?.clientWidth && debugFitRef.current) debugFitRef.current.fit();
//                 if (shellXtermRef.current?.element && shellTerminalRef.current?.clientWidth && shellFitRef.current) {
//                     shellFitRef.current.fit();
//                     shellProcessRef.current?.resize({ cols: shellXtermRef.current.cols, rows: shellXtermRef.current.rows });
//                 }
//             } catch { }
//         };
//         const t1 = setTimeout(fitBoth, 40);
//         const t2 = setTimeout(() => {
//             fitBoth();
//             if (activeTerminalTab === 'shell' && !termCollapsed) shellXtermRef.current?.focus();
//         }, 220);
//         return () => { clearTimeout(t1); clearTimeout(t2); };
//     }, [isMaximized, activeTerminalTab, sidebarOpen, previewFullscreen, isTerminalOpen, termCollapsed]);

//     // Maximize / fullscreen: lock page scroll and neutralise ancestors
//     useEffect(() => {
//         if (!isMaximized && !previewFullscreen) return;
//         const prevHtml = document.documentElement.style.overflow;
//         const prevBody = document.body.style.overflow;
//         document.documentElement.style.overflow = 'hidden';
//         document.body.style.overflow = 'hidden';
//         const PROPS = ['overflow', 'transform', 'filter', 'perspective', 'contain', 'will-change', 'animation', 'z-index'];
//         const VALUES = ['hidden', 'none', 'none', 'none', 'none', 'auto', 'none', String(MAX_LAYER)];
//         const saved: Array<{ node: HTMLElement; prev: Array<[string, string, string]> }> = [];
//         let el = containerRef.current?.parentElement;
//         while (el && el !== document.body) {
//             const node: HTMLElement = el;
//             const isStatic = window.getComputedStyle(node).position === 'static';
//             const prevEntries: Array<[string, string, string]> = PROPS.map((p) => [p, node.style.getPropertyValue(p), node.style.getPropertyPriority(p)]);
//             if (isStatic) {
//                 prevEntries.push(['position', node.style.getPropertyValue('position'), node.style.getPropertyPriority('position')]);
//             }
//             saved.push({ node, prev: prevEntries });
//             PROPS.forEach((p, i) => node.style.setProperty(p, VALUES[i], 'important'));
//             if (isStatic) {
//                 node.style.setProperty('position', 'relative', 'important');
//             }
//             el = el.parentElement;
//         }
//         return () => {
//             document.documentElement.style.overflow = prevHtml;
//             document.body.style.overflow = prevBody;
//             saved.forEach(({ node, prev }) => prev.forEach(([p, v, pr]) => { if (v) node.style.setProperty(p, v, pr); else node.style.removeProperty(p); }));
//         };
//     }, [isMaximized, previewFullscreen]);

//     const handleSave = useCallback(() => flushSaveRef.current(true), []);

//     const handleOpenTerminal = useCallback(() => {
//         setIsTerminalOpen(true);
//         setActiveTerminalTab('shell');
//         setTermCollapsed(false);
//     }, [setTermCollapsed]);

//     const handleCloseTerminal = useCallback(() => setIsTerminalOpen(false), []);

//     const toggleTerminal = useCallback(() => {
//         if (isTerminalOpen) handleCloseTerminal(); else handleOpenTerminal();
//     }, [isTerminalOpen, handleCloseTerminal, handleOpenTerminal]);

//     const sendQuickTerminalCommand = useCallback((cmd: string, execute = false) => {
//         setIsTerminalOpen(true);
//         setActiveTerminalTab('shell');
//         setTermCollapsed(false);
//         setTimeout(() => {
//             shellXtermRef.current?.focus();
//             if (executionEngine === 'webcontainer' && shellWriterRef.current) {
//                 shellWriterRef.current.write(execute ? `${cmd}\n` : cmd).catch(() => { });
//             } else if (shellXtermRef.current) {
//                 if (cmd === 'help') {
//                     shellXtermRef.current.writeln('');
//                     printShellWelcomeGuide(shellXtermRef.current, 'hybrid');
//                     shellXtermRef.current.write('\x1b[1;32m$\x1b[0m ');
//                 } else if (cmd === 'npm run dev') {
//                     shellXtermRef.current.writeln('npm run dev');
//                     handleRunCodeRef.current();
//                     shellXtermRef.current.write('\x1b[1;32m$\x1b[0m ');
//                 } else {
//                     shellXtermRef.current.writeln('\r\n\x1b[1;36mType: npm install <package-name>  (e.g. npm install axios)\x1b[0m');
//                     shellXtermRef.current.write('\x1b[1;32m$\x1b[0m ');
//                 }
//             }
//         }, 80);
//     }, [setTermCollapsed, executionEngine]);

//     useKeyboardShortcuts(containerRef, {
//         onSave: handleSave,
//         onRun: handleRunCode,
//         onPush: pushToDaytona,
//         onPalette: () => setCmdOpen(true),
//         onToggleTerminal: toggleTerminal,
//         onToggleSidebar: toggleSideCollapsed,
//     });

//     const handleOpenFile = useCallback((p: string) => {
//         setOpenTabs(tabs => tabs.includes(p) ? tabs : [...tabs, p]);
//         setActiveTab(p);
//     }, []);
//     const handleAddTab = useCallback((p: string) => setOpenTabs(t => t.includes(p) ? t : [...t, p]), []);
//     const handleRemoveTab = useCallback((p: string) => {
//         const tabs = openTabsRef.current;
//         const idx = tabs.indexOf(p);
//         const remaining = tabs.filter(x => x !== p);
//         setOpenTabs(remaining);
//         setActiveTab(prev => prev === p ? (remaining[Math.min(idx, remaining.length - 1)] ?? null) : prev);
//     }, []);
//     const handleRenameTab = useCallback((from: string, to: string) => {
//         setOpenTabs(t => t.map(x => x === from ? to : x));
//         setActiveTab(a => a === from ? to : a);
//     }, []);

//     useEffect(() => {
//         if (!activeTab && openTabs.length > 0) setActiveTab(openTabs[openTabs.length - 1]);
//     }, [openTabs, activeTab]);

//     const handleZipImportClick = () => document.getElementById('mlab-zip-import')?.click();
//     const handleFileSelect = (e: React.ChangeEvent<HTMLInputElement>) => {
//         const f = e.target.files?.[0]; if (!f) return;
//         setPendingZipFile(f); e.target.value = '';
//     };

//     const processZipBlob = async (blob: Blob) => {
//         try {
//             setImportingStatus('Reading ZIP archive…');
//             await yieldToMain();

//             await measurePerformance('zip_import_time', async () => {
//                 const zip = new JSZip();
//                 const contents = await zip.loadAsync(blob);

//                 const paths = Object.keys(contents.files).filter(p => {
//                     const entry = contents.files[p];
//                     if (entry.dir) return false;
//                     const segments = p.split('/').filter(Boolean);
//                     if (segments.some(seg => ZIP_BAD_SEGMENTS.has(seg))) return false;
//                     const fn = segments[segments.length - 1] || '';
//                     if (
//                         fn.startsWith('._') ||
//                         fn === '.DS_Store' ||
//                         fn === 'Thumbs.db' ||
//                         fn === 'package-lock.json' ||
//                         fn === 'yarn.lock' ||
//                         fn === 'pnpm-lock.yaml'
//                     ) return false;
//                     return true;
//                 });

//                 if (paths.length === 0) throw new Error('The ZIP file contains no importable files.');
//                 if (paths.length > 1500) throw new Error('This ZIP has too many files (max 1500).');

//                 const isBin = (p: string) => BINARY_EXTS.some(x => p.toLowerCase().endsWith(x));
//                 let extracted: Record<string, string> = {};
//                 const sensitive: Array<[string, string]> = [];
//                 let totalBytes = 0;

//                 const skippedFiles: string[] = [];
//                 const compressedImages: string[] = [];
//                 const trimmedAudio: string[] = [];
//                 const compressedDocs: string[] = [];
//                 const trimmedData: string[] = [];
//                 const placeholdered: string[] = [];
//                 const kb = (n: number) => `${Math.round(n / 1024)} KB`;

//                 const BATCH_SIZE = 30;
//                 for (let i = 0; i < paths.length; i += BATCH_SIZE) {
//                     const batch = paths.slice(i, i + BATCH_SIZE);
//                     setImportingStatus(`Extracting files (${Math.min(i + BATCH_SIZE, paths.length)} / ${paths.length})…`);
//                     await yieldToMain();

//                     for (const p of batch) {
//                         const entry = contents.files[p];
//                         const cp = '/' + p.replace(/^\/+/, '').replace(/\/+/g, '/');
//                         const name = cp.split('/').pop() || cp;

//                         if (isBin(cp)) {
//                             let bytes = await entry.async('uint8array');
//                             const originalSize = bytes.length;

//                             // 1. Images (.png, .jpg, .jpeg, .webp) -> compress to ~500 KB
//                             const mime = getCompressMime(cp);
//                             if (mime && originalSize > IMAGE_TARGET_BYTES) {
//                                 setImportingStatus(`Optimizing image ${name}…`);
//                                 await yieldToMain();
//                                 const smaller = await compressImage(bytes, mime);
//                                 if (smaller) {
//                                     bytes = smaller;
//                                     compressedImages.push(`${name} (${kb(originalSize)} → ${kb(smaller.length)})`);
//                                 }
//                             }

//                             // 2. Documents (.docx/.xlsx/.pptx/PDF) -> recompress embedded media or rasterize
//                             if (isDocPath(cp) && bytes.length > DOC_TRIGGER_BYTES) {
//                                 setImportingStatus(`Optimizing document ${name}…`);
//                                 await yieldToMain();
//                                 let smaller: Uint8Array | null = null;
//                                 if (isOoxmlPath(cp)) smaller = await compressOoxml(bytes, yieldToMain);
//                                 else if (isPdfPath(cp)) smaller = await rasterizePdf(bytes, yieldToMain);

//                                 if (smaller) {
//                                     compressedDocs.push(`${name} (${kb(originalSize)} → ${kb(smaller.length)})`);
//                                     bytes = smaller;
//                                 }
//                                 if (bytes.length > DOC_MAX_BYTES) {
//                                     const ph = isPdfPath(cp)
//                                         ? makePlaceholderPdf(name, Math.round(originalSize / 1024))
//                                         : await getPlaceholder(cp);
//                                     if (ph) {
//                                         placeholdered.push(`${name} (${kb(originalSize)})`);
//                                         bytes = ph;
//                                     }
//                                 }
//                             }

//                             // 3. Audio (.mp3, .wav, .ogg, .opus) -> shorten to ~500 KB
//                             if (isAudioPath(cp) && bytes.length > AUDIO_TARGET_BYTES) {
//                                 const shorter = shrinkAudio(bytes, cp);
//                                 if (shorter) {
//                                     trimmedAudio.push(`${name} (${kb(bytes.length)} → ${kb(shorter.length)})`);
//                                     bytes = shorter;
//                                 }
//                             }

//                             // 4. Final budget & video cutoff -> swap for placeholder or skip
//                             const tooBigVideo = isVideoPath(cp) && bytes.length > VIDEO_KEEP_BYTES;
//                             const overLimit = bytes.length > MAX_BINARY_BYTES || totalBytes + bytes.length > MAX_TOTAL_BYTES;
//                             if (tooBigVideo || overLimit) {
//                                 const ph = (isVideoPath(cp) || isAudioPath(cp) || isDocPath(cp))
//                                     ? (isPdfPath(cp) ? makePlaceholderPdf(name, Math.round(originalSize / 1024)) : await getPlaceholder(cp))
//                                     : null;
//                                 if (ph && totalBytes + ph.length <= MAX_TOTAL_BYTES) {
//                                     placeholdered.push(`${name} (${kb(originalSize)})`);
//                                     bytes = ph;
//                                 } else {
//                                     skippedFiles.push(`${cp} (${kb(bytes.length)})`);
//                                     continue;
//                                 }
//                             }

//                             extracted[cp] = `${BASE64_PREFIX}${bytesToBase64(bytes)}`;
//                             totalBytes += bytes.length;
//                         } else {
//                             let txt = await entry.async('string');
//                             if (isCsvPath(cp) && txt.length > 500_000) {
//                                 const before = txt.length;
//                                 txt = truncateCsv(txt, 500_000);
//                                 trimmedData.push(`${name} (${kb(before)} → ${kb(txt.length)})`);
//                             }
//                             if (txt.length > MAX_TEXT_BYTES || totalBytes + txt.length > MAX_TOTAL_BYTES) {
//                                 skippedFiles.push(`${cp} (${kb(txt.length)})`);
//                                 continue;
//                             }
//                             extracted[cp] = txt;
//                             totalBytes += txt.length;
//                             if (isSensitivePath(cp)) sensitive.push([cp, txt]);
//                         }
//                     }
//                 }

//                 setImportingStatus('Optimizing dependencies & file structure…');
//                 await yieldToMain();

//                 const newFiles = sanitizeProjectFiles(extracted);
//                 extracted = {};
//                 const tpl = getEffectiveTemplate(newFiles, block?.template);
//                 const clean = processProjectData(newFiles, assignedPort, tpl, safeBlockId);
//                 const missingAssets = findMissingAssets(clean);

//                 setImportingStatus('Unloading previous workspace…');
//                 lastSavedSnapshotRef.current = '';
//                 hasLocalEditsRef.current = true;
//                 setOpenTabs([]);
//                 setActiveTab(null);
//                 setPreviewUrl('');
//                 setLockedFiles({});
//                 await new Promise(r => setTimeout(r, 120));

//                 setImportingStatus('Mounting imported files locally…');
//                 await yieldToMain();

//                 canonicalKeysRef.current = new Set(Object.keys(clean).map(p => '/' + p.replace(/^\/+/, '')));
//                 latestFrontendFilesRef.current = clean;
//                 setTemplate(resolveSandpackTemplate(tpl));
//                 setLockedFiles(clean);
//                 setRunId(Date.now().toString());

//                 sensitive.forEach(([p, c]) => queueEnvConsent(p, c));

//                 setTimeout(() => flushSaveRef.current(true), 1000);

//                 // ── Report ──
//                 const more = (arr: string[], n: number) => `${arr.slice(0, n).join(', ')}${arr.length > n ? '…' : ''}`;
//                 const notes: string[] = [];
//                 if (compressedImages.length) notes.push(`${compressedImages.length} image(s) optimized: ${more(compressedImages, 3)}`);
//                 if (compressedDocs.length) notes.push(`${compressedDocs.length} doc(s) compressed: ${more(compressedDocs, 2)}`);
//                 if (trimmedAudio.length) notes.push(`${trimmedAudio.length} audio clip(s) shortened: ${more(trimmedAudio, 2)}`);
//                 if (trimmedData.length) notes.push(`${trimmedData.length} CSV/TSV truncated: ${more(trimmedData, 2)}`);
//                 if (placeholdered.length) notes.push(`${placeholdered.length} heavy asset(s) placeholdered: ${more(placeholdered, 2)}`);

//                 const summary = `Imported ${Object.keys(clean).length} files.`;
//                 if (missingAssets.length > 0) {
//                     toast?.error(`${summary} Missing referenced assets: ${more(missingAssets, 4)}`);
//                 } else if (skippedFiles.length > 0) {
//                     toast?.error(`${summary} Skipped (too large): ${more(skippedFiles, 4)}. ${notes.join(' · ')}`.trim());
//                 } else if (notes.length > 0) {
//                     toast?.info(`${summary} Assessment optimizations — ${notes.join(' · ')}`);
//                 } else {
//                     toast?.success(`Imported ${Object.keys(clean).length} files locally!`);
//                 }
//             }, { blockId: safeBlockId });
//         } catch (err: any) {
//             reportSandboxCrash('ZipImportError', err.message || 'Failed to extract', err.stack);
//             toast?.error(err?.message && /ZIP/.test(err.message) ? err.message : 'Failed to process ZIP file.');
//         } finally {
//             setImportingStatus(null);
//         }
//     };

//     const confirmZipImport = async () => {
//         if (!pendingZipFile) return;
//         const f = pendingZipFile;
//         setPendingZipFile(null);
//         setImportingStatus('Preparing import…');
//         await yieldToMain();
//         await processZipBlob(f);
//     };

//     const handleGithubImport = async () => {
//         if (!githubUrl.trim()) return;
//         try {
//             setIsFetchingGithub(true);
//             await measurePerformance('github_import_time', async () => {
//                 const m = githubUrl.trim().match(/github\.com\/([^\/\s?#]+)\/([^\/\s?#]+)(?:\/tree\/([^\s?#]+))?/i);
//                 if (!m) throw new Error('Invalid GitHub URL.');

//                 const fn = httpsCallable(getFunctions(), 'fetchGithubRepoZip');
//                 const res: any = await fn({ githubUrl: githubUrl.trim() });
//                 const data = res?.data;

//                 let blob: Blob;
//                 if (data?.mode === 'inline' && typeof data.base64 === 'string') {
//                     const bytes = decodeBase64ToBytes(data.base64);
//                     blob = new Blob([bytes as unknown as BlobPart], { type: 'application/zip' });
//                 } else if (data?.mode === 'storage' && typeof data.storagePath === 'string') {
//                     const storage = getStorage();
//                     const zipRef = fbStorageRef(storage, data.storagePath);
//                     const buf = await getBytes(zipRef);
//                     blob = new Blob([buf], { type: 'application/zip' });
//                     deleteObject(zipRef).catch(() => { });
//                 } else {
//                     throw new Error('Unexpected response from GitHub import service.');
//                 }

//                 setShowGithubModal(false);
//                 setGithubUrl('');
//                 setPendingZipFile(blob);
//             }, { githubUrl, blockId: safeBlockId });
//         } catch (err: any) {
//             reportSandboxCrash('GithubImportError', err.message || 'Failed to pull GitHub repo', err.stack, { githubUrl });
//             toast?.error(err.message || 'Failed to import from GitHub.');
//         } finally {
//             setIsFetchingGithub(false);
//         }
//     };

//     const handleDownloadZip = async () => {
//         try {
//             await measurePerformance('zip_export_time', async () => {
//                 const zip = new JSZip();
//                 const files = Object.keys(latestFrontendFilesRef.current).length > 0 ? latestFrontendFilesRef.current : lockedFiles;
//                 Object.entries(files).forEach(([p, c]) => {
//                     if (isSensitivePath(p) && envConsentRef.current[p] === 'local') return;
//                     if (canonicalKeysRef.current.has(p)) {
//                         const cp = p.startsWith('/') ? p.substring(1) : p;
//                         if (typeof c === 'string' && c.startsWith(BASE64_PREFIX)) zip.file(cp, c.substring(BASE64_PREFIX.length), { base64: true });
//                         else zip.file(cp, c as string);
//                     }
//                 });
//                 const url = URL.createObjectURL(await zip.generateAsync({ type: 'blob' }));
//                 const a = document.createElement('a'); a.href = url; a.download = `codetribe_project_${safeBlockId}.zip`;
//                 document.body.appendChild(a); a.click(); document.body.removeChild(a);
//                 setTimeout(() => URL.revokeObjectURL(url), 10000);
//                 toast?.success('Project Downloaded Successfully!');
//             }, { blockId: safeBlockId });
//         } catch (err: any) {
//             reportSandboxCrash('ZipExportError', err.message || 'Failed to package ZIP', err.stack, { blockId: block.id });
//             toast?.error('Failed to generate ZIP download.');
//         }
//     };

//     const containerStyle: React.CSSProperties = useMemo(() => isMaximized ? {
//         position: 'fixed', top: 0, left: 0, right: 0, bottom: 0, width: '100vw', height: '100dvh',
//         zIndex: MAX_LAYER,
//         overflow: 'hidden', background: VS.editorBg, display: 'flex', flexDirection: 'column', margin: 0, padding: 0, boxSizing: 'border-box',
//     } : {
//         position: 'relative', width: '100%', height, marginTop: '1rem', border: `1px solid ${VS.borderStrong}`, borderRadius: 8,
//         overflow: 'hidden', background: VS.editorBg, display: 'flex', flexDirection: 'column', minWidth: 0,
//         isolation: 'isolate', boxSizing: 'border-box',
//     }, [isMaximized, height]);

//     const paletteCommands: PaletteCmd[] = useMemo(() => [
//         { id: 'run', label: 'Run Code', category: 'IDE', shortcut: 'Ctrl+Enter', run: handleRunCode },
//         { id: 'push', label: 'Push to Daytona', category: 'IDE', shortcut: 'Ctrl+Shift+G', run: pushToDaytona },
//         { id: 'save', label: 'Save Now', category: 'File', shortcut: 'Ctrl+S', run: handleSave },
//         { id: 'importzip', label: 'Import ZIP…', category: 'File', run: handleZipImportClick },
//         { id: 'importgh', label: 'Import from GitHub…', category: 'File', run: () => setShowGithubModal(true) },
//         { id: 'exportzip', label: 'Export Project ZIP', category: 'File', run: handleDownloadZip },
//         { id: 'toggleterm', label: 'Toggle Terminal', category: 'View', shortcut: 'Ctrl+`', run: toggleTerminal },
//         { id: 'toggleside', label: 'Toggle Sidebar', category: 'View', shortcut: 'Ctrl+B', run: toggleSideCollapsed },
//         { id: 'resetlayout', label: 'Reset Panel Sizes', category: 'View', run: () => { sideSplit.reset(); rightSplit.reset(); bottomSplit.reset(); } },
//         { id: 'fullscreen', label: isMaximized ? 'Exit Fullscreen' : 'Enter Fullscreen', category: 'View', run: () => setIsMaximized(v => !v) },
//         // eslint-disable-next-line react-hooks/exhaustive-deps
//     ], [handleRunCode, pushToDaytona, handleSave, handleDownloadZip, toggleTerminal, toggleSideCollapsed, isMaximized, sideSplit.reset, rightSplit.reset, bottomSplit.reset]);

//     const menus: MenuDef[] = [
//         {
//             label: 'File', items: [
//                 { label: 'Save', shortcut: 'Ctrl+S', onClick: handleSave },
//                 { label: 'Import ZIP…', onClick: handleZipImportClick, disabled: readOnly },
//                 { label: 'Import from GitHub…', onClick: () => setShowGithubModal(true), disabled: readOnly },
//                 { label: 'Export Project ZIP', onClick: handleDownloadZip },
//             ],
//         },
//         {
//             label: 'View', items: [
//                 { label: 'Toggle Sidebar', shortcut: 'Ctrl+B', onClick: toggleSideCollapsed },
//                 { label: 'Toggle Terminal', shortcut: 'Ctrl+`', onClick: toggleTerminal },
//                 { label: 'Reset Panel Sizes', onClick: () => { sideSplit.reset(); rightSplit.reset(); bottomSplit.reset(); } },
//                 { label: isMaximized ? 'Exit Fullscreen' : 'Fullscreen IDE', onClick: () => setIsMaximized(v => !v) },
//             ],
//         },
//         {
//             label: 'Run', items: [
//                 { label: 'Run Code', shortcut: 'Ctrl+Enter', onClick: handleRunCode },
//                 { label: 'Show Terminal', shortcut: 'Ctrl+`', onClick: handleOpenTerminal },
//                 { label: 'Push to Daytona', shortcut: 'Ctrl+Shift+G', onClick: pushToDaytona, disabled: readOnly },
//             ]
//         },
//         { label: 'Help', items: [{ label: 'Command Palette', shortcut: 'Ctrl+Shift+P', onClick: () => setCmdOpen(true) }] },
//     ];

//     const previewSrc = executionEngine !== 'local-browser' ? (previewUrl || cloudPreview?.url || null) : null;
//     const previewSrcDoc = executionEngine === 'local-browser' ? localHtmlSrcDoc : undefined;
//     const isRunningAny = (executionEngine === 'daytona' && isPushingDaytona) || (executionEngine === 'webcontainer' && isStartingServer);

//     const terminalPanelStyle: React.CSSProperties = !isTerminalOpen ? { display: 'none' } : previewFullscreen ? {
//         position: 'fixed', bottom: 12, left: '50%', transform: 'translateX(-50%)',
//         width: 'min(1100px, 94vw)', height: 240, zIndex: MAX_LAYER,
//         background: VS.sidebarBg, border: `1px solid ${VS.borderStrong}`, borderRadius: 6,
//         boxShadow: '0 8px 24px rgba(0,0,0,0.6)', overflow: 'hidden',
//         display: 'flex', flexDirection: 'column',
//     } : {
//         display: 'flex', flexDirection: 'column', flexShrink: 0, background: VS.sidebarBg, overflow: 'hidden', minWidth: 0,
//         height: termCollapsed ? 28 : bottomSplit.size,
//         maxHeight: termCollapsed ? 28 : 'calc(100% - 140px)',
//     };

//     const headerNode = (
//         <>
//             <Menubar menus={menus} onCommandPalette={() => setCmdOpen(true)} rightSlot={
//                 <>
//                     <button onClick={handleRunCode} disabled={!bootComplete || isRunningAny}
//                         title="Run Code (Ctrl+Enter)"
//                         style={{ background: '#94c73d', border: 'none', color: '#073f4e', cursor: (!bootComplete || isRunningAny) ? 'wait' : 'pointer', padding: '3px 10px', borderRadius: 3, fontSize: 11.5, fontWeight: 800, display: 'flex', alignItems: 'center', gap: 5, flexShrink: 0, opacity: bootComplete ? 1 : 0.6 }}>
//                         {isRunningAny ? <Loader2 size={12} className="mlab-spin" /> : <Play size={12} fill="#073f4e" />}
//                         <span className="ap-hide-mobile">{isRunningAny ? 'Running…' : 'Run'}</span>
//                     </button>
//                     {!readOnly && (
//                         <button onClick={pushToDaytona} disabled={!bootComplete || isPushingDaytona} title="Push to Daytona (Ctrl+Shift+G)"
//                             style={{ background: VS.borderStrong, border: `1px solid ${VS.border}`, color: VS.text, cursor: (!bootComplete || isPushingDaytona) ? 'wait' : 'pointer', padding: '3px 10px', borderRadius: 3, fontSize: 11.5, fontWeight: 600, display: 'flex', alignItems: 'center', gap: 5, flexShrink: 0, opacity: bootComplete ? 1 : 0.6 }}>
//                             {isPushingDaytona ? <Loader2 size={12} className="mlab-spin" /> : <CloudUpload size={12} color="#94c73d" />}
//                             <span className="ap-hide-mobile">{isPushingDaytona ? 'Pushing…' : queuedDaytonaPush ? 'Queued' : 'Push'}</span>
//                         </button>
//                     )}
//                     <button onClick={() => setIsMaximized(v => !v)} title={isMaximized ? 'Exit fullscreen' : 'Fullscreen'} aria-label="Toggle fullscreen IDE"
//                         style={{ background: 'transparent', border: 'none', color: VS.text, cursor: 'pointer', padding: 4, display: 'flex', alignItems: 'center', flexShrink: 0 }}>
//                         {isMaximized ? <Minimize size={14} /> : <Maximize size={14} />}
//                     </button>
//                 </>
//             } />
//             {!isOnline && (
//                 <div style={{ background: '#fef3c7', color: '#92400e', padding: '3px 12px', fontSize: 11, fontWeight: 600, display: 'flex', alignItems: 'center', gap: 6, flexShrink: 0 }}>
//                     <WifiOff size={11} /> You are offline — drafts are saving locally and will sync when you reconnect.
//                 </div>
//             )}
//             {readOnly && (
//                 <div style={{ background: '#ef4444', color: '#fff', padding: '3px 12px', fontSize: 11, fontWeight: 600, flexShrink: 0 }}>
//                     GRADING MODE — editor is locked for review only.
//                 </div>
//             )}
//         </>
//     );

//     const bootHeaderNode = (
//         <div style={{ background: VS.menubarBg, color: VS.text, padding: '0 16px', height: 30, display: 'flex', alignItems: 'center', gap: 8, fontSize: 12.5, borderBottom: `1px solid ${VS.editorBg}`, flexShrink: 0 }}>
//             <Loader2 size={14} className="mlab-spin" />
//             <span>Loading project…</span>
//         </div>
//     );

//     const bootSpinnerNode = (
//         <div style={{ flex: 1, display: 'flex', flexDirection: 'column', alignItems: 'center', justifyContent: 'center', gap: 16, background: VS.editorBg, minHeight: 200 }}>
//             <Loader2 size={42} className="mlab-spin" style={{ color: VS.accent }} />
//             <div style={{ color: VS.textBright, fontSize: 15, fontWeight: 600 }}>Loading your project…</div>
//             <div style={{ color: VS.textDim, fontSize: 12.5, textAlign: 'center', maxWidth: 360, lineHeight: 1.5 }}>
//                 Fetching your most recent code from the cloud. The editor will open as soon as it arrives.
//             </div>
//         </div>
//     );

//     const sidebarWidthCss = sideSplit.collapsed ? 0 : sideSplit.size;

//     return (
//         <div ref={containerRef} className={anyDragging ? 'mlab-dragging' : undefined} style={containerStyle}>
//             <style>{`
//                 @keyframes spin { to { transform: rotate(360deg); } }
//                 .mlab-spin { animation: spin 1s linear infinite; }

//                 /* ── Sashes: 1px visible line, 9px invisible hit area, VS Code style hover ── */
//                 .mlab-sash { position: relative; flex: 0 0 auto; z-index: 30; touch-action: none; outline: none; background: transparent; }
//                 .mlab-sash-x { width: 1px; cursor: col-resize; }
//                 .mlab-sash-y { height: 1px; cursor: row-resize; }
//                 .mlab-sash::after { content: ''; position: absolute; }
//                 .mlab-sash-x::after { top: 0; bottom: 0; left: -4px; width: 9px; }
//                 .mlab-sash-y::after { left: 0; right: 0; top: -4px; height: 9px; }
//                 .mlab-sash::before { content: ''; position: absolute; background: ${VS.borderStrong}; transition: background 100ms linear; }
//                 .mlab-sash-x::before { top: 0; bottom: 0; left: 0; width: 1px; }
//                 .mlab-sash-y::before { left: 0; right: 0; top: 0; height: 1px; }
//                 .mlab-sash:hover::before { background: ${VS.accent}; transition-delay: 150ms; }
//                 .mlab-sash-x:hover::before, .mlab-sash-x.active::before, .mlab-sash-x:focus-visible::before { left: -1px; width: 3px; }
//                 .mlab-sash-y:hover::before, .mlab-sash-y.active::before, .mlab-sash-y:focus-visible::before { top: -1px; height: 3px; }
//                 .mlab-sash.active::before, .mlab-sash:focus-visible::before { background: ${VS.accent}; transition-delay: 0s; }

//                 /* While dragging, iframes must not swallow pointer events. */
//                 .mlab-dragging iframe { pointer-events: none !important; }
//                 .mlab-dragging { user-select: none; }

//                 .mlab-tab:hover .mlab-tab-close { opacity: 1 !important; }
//                 .mlab-tab-close:hover { background: rgba(255,255,255,0.12) !important; border-radius: 3px; }

//                 .sp-wrapper {
//                     display: flex !important; flex-direction: column !important; flex: 1 1 0% !important;
//                     height: 100% !important; max-height: 100% !important; min-height: 0 !important;
//                     width: 100% !important; max-width: 100% !important; min-width: 0 !important; overflow: hidden !important;
//                 }
//                 .sp-layout, .sp-stack {
//                     height: 100% !important; max-height: 100% !important; min-height: 0 !important;
//                     width: 100% !important; max-width: 100% !important; min-width: 0 !important; overflow: hidden !important;
//                 }
//                 .sp-editor, .sp-code-editor { height: 100% !important; width: 100% !important; max-width: 100% !important; min-width: 0 !important; }
//                 .sp-tabs { display: none !important; }
//             `}</style>

//             <input id="mlab-zip-import" type="file" accept=".zip" hidden onChange={handleFileSelect} />

//             {bootComplete ? headerNode : bootHeaderNode}

//             {bootComplete ? (
//                 <SandpackProvider
//                     key={runId}
//                     template={resolveSandpackTemplate(template)}
//                     files={lockedFiles}
//                     theme="dark"
//                     options={{ autorun: false, autoReload: false }}
//                 >
//                     {/* Vertical stack: [main row] / sash / [terminal] */}
//                     <div ref={bottomSplit.containerRef} style={{ flex: 1, display: 'flex', flexDirection: 'column', minHeight: 0, minWidth: 0 }}>

//                         {/* MAIN ROW: activity bar | sidebar | sash | (editor | sash | preview) */}
//                         <div ref={sideSplit.containerRef} style={{ flex: '1 1 0', display: 'flex', minHeight: 120, minWidth: 0, overflow: 'hidden' }}>
//                             <ActivityBar
//                                 active={activeView}
//                                 panelOpen={sidebarOpen}
//                                 onChange={(v) => {
//                                     if (v === activeView && sidebarOpen) setSideCollapsed(true);
//                                     else { setActiveView(v); setSideCollapsed(false); }
//                                 }}
//                             />

//                             <div style={{ width: sidebarWidthCss, maxWidth: 'calc(100% - 48px - 280px)', flex: '0 0 auto', minWidth: 0, display: sidebarOpen ? 'flex' : 'none', flexDirection: 'column', overflow: 'hidden', background: VS.sidebarBg }}>
//                                 {activeView === 'explorer' && (
//                                     <Explorer readOnly={readOnly} activeFile={activeTab} onOpen={handleOpenFile} onAddTab={handleAddTab} onRemoveTab={handleRemoveTab} onRenameTab={handleRenameTab} onFileOpsNotify={handleFileOpsNotify} onSensitiveFileDetected={queueEnvConsent} notify={notify} />
//                                 )}
//                                 {activeView === 'search' && <SearchView onOpen={handleOpenFile} />}
//                                 {activeView === 'scm' && <SCMView onPush={pushToDaytona} isPushing={isPushingDaytona} />}
//                                 {activeView === 'run' && <RunView onRun={handleRunCode} onShowTerminal={handleOpenTerminal} />}
//                             </div>
//                             <Sash axis="x" dragging={sideSplit.dragging} handleProps={sideSplit.handleProps} label="Resize sidebar" />

//                             <div style={{ flex: 1, minWidth: 0, display: 'flex', flexDirection: 'column', overflow: 'hidden' }}>
//                                 <div ref={rightSplit.containerRef} style={{ flex: 1, display: 'flex', minHeight: 0, minWidth: 0, overflow: 'hidden' }}>

//                                     {/* EDITOR COLUMN */}
//                                     <div style={{ flex: '1 1 0', minWidth: 0, display: 'flex', flexDirection: 'column', overflow: 'hidden' }}>
//                                         <EditorTabs open={openTabs} active={activeTab} onSelect={setActiveTab} onClose={handleRemoveTab} />
//                                         <Breadcrumbs path={activeTab} />
//                                         <div style={{ flex: 1, minHeight: 0, minWidth: 0, position: 'relative', background: VS.editorBg, overflow: 'hidden', width: '100%' }}>
//                                             {activeTab ? (
//                                                 <div style={{ position: 'absolute', inset: 0 }}>
//                                                     <ActiveEditorSurface activeTab={activeTab} readOnly={readOnly} />
//                                                 </div>
//                                             ) : (
//                                                 <div style={{ position: 'absolute', inset: 0, display: 'flex', alignItems: 'center', justifyContent: 'center', flexDirection: 'column', gap: 8, color: VS.textDim, fontSize: 13 }}>
//                                                     <FilePlus size={32} opacity={0.3} />
//                                                     <div>Open a file from the Explorer to start editing</div>
//                                                 </div>
//                                             )}
//                                         </div>
//                                     </div>

//                                     <Sash axis="x" dragging={rightSplit.dragging} handleProps={rightSplit.handleProps} label="Resize preview" />

//                                     {/* PREVIEW COLUMN */}
//                                     <div style={{ width: rightSplit.collapsed ? 0 : rightSplit.size, minWidth: 0, maxWidth: 'calc(100% - 241px)', flex: '0 1 auto', display: 'flex', flexDirection: 'column', overflow: 'hidden', visibility: rightSplit.collapsed ? 'hidden' : 'visible' }}>
//                                         <PreviewPanel
//                                             src={previewSrc}
//                                             srcDoc={previewSrcDoc}
//                                             reloadKey={iframeKey}
//                                             onRefresh={() => { setIframeKey(k => k + 1); if (executionEngine === 'local-browser') setLocalHtmlSrcDoc(buildLocalHtmlBundle(latestFrontendFilesRef.current, safeBlockId)); }}
//                                             onRun={handleRunCode}
//                                             isRunning={isRunningAny}
//                                             statusText={statusText}
//                                             onFullscreenChange={setPreviewFullscreen}
//                                             header={headerNode}
//                                         />
//                                     </div>
//                                 </div>
//                             </div>
//                         </div>

//                         {/* TERMINAL */}
//                         {isTerminalOpen && !previewFullscreen && (
//                             <Sash axis="y" dragging={bottomSplit.dragging} handleProps={bottomSplit.handleProps} label="Resize terminal panel" />
//                         )}
//                         <div style={terminalPanelStyle}>
//                             <div style={{ padding: '0 8px', background: VS.editorBg, display: 'flex', alignItems: 'center', gap: 6, flexShrink: 0, height: 28, width: '100%', boxSizing: 'border-box', overflow: 'hidden' }}>
//                                 <button onClick={() => { setActiveTerminalTab('logs'); setTermCollapsed(false); }}
//                                     style={{ background: activeTerminalTab === 'logs' ? VS.borderStrong : 'transparent', border: 'none', color: activeTerminalTab === 'logs' ? VS.textBright : VS.textDim, cursor: 'pointer', display: 'flex', alignItems: 'center', gap: 5, padding: '3px 10px', borderRadius: 3, fontSize: 11.5, fontWeight: 600, flexShrink: 0 }}>
//                                     <ScrollText size={12} /> Logs
//                                 </button>
//                                 <button onClick={() => { setActiveTerminalTab('shell'); setTermCollapsed(false); setTimeout(() => shellXtermRef.current?.focus(), 40); }}
//                                     style={{ background: activeTerminalTab === 'shell' ? VS.borderStrong : 'transparent', border: 'none', color: activeTerminalTab === 'shell' ? VS.textBright : VS.textDim, cursor: 'pointer', display: 'flex', alignItems: 'center', gap: 5, padding: '3px 10px', borderRadius: 3, fontSize: 11.5, fontWeight: 600, flexShrink: 0 }}>
//                                     <SquareTerminal size={12} /> Shell
//                                 </button>

//                                 <div style={{ width: 1, height: 14, background: VS.borderStrong, margin: '0 2px', flexShrink: 0 }} />

//                                 {!readOnly && (
//                                     <>
//                                         <button
//                                             onClick={() => sendQuickTerminalCommand('npm install ', false)}
//                                             title="Install an npm package in Shell"
//                                             style={{ background: 'transparent', border: `1px solid ${VS.borderStrong}`, color: '#38bdf8', cursor: 'pointer', display: 'flex', alignItems: 'center', gap: 4, padding: '2px 7px', borderRadius: 3, fontSize: 11, flexShrink: 0, whiteSpace: 'nowrap' }}
//                                         >
//                                             <PackagePlus size={11} /> npm install
//                                         </button>
//                                         <button
//                                             onClick={() => sendQuickTerminalCommand('npm run dev', true)}
//                                             title="Start dev server / run project"
//                                             style={{ background: 'transparent', border: `1px solid ${VS.borderStrong}`, color: '#94c73d', cursor: 'pointer', display: 'flex', alignItems: 'center', gap: 4, padding: '2px 7px', borderRadius: 3, fontSize: 11, flexShrink: 0, whiteSpace: 'nowrap' }}
//                                         >
//                                             <Play size={10} /> npm run dev
//                                         </button>
//                                     </>
//                                 )}
//                                 <button
//                                     onClick={() => sendQuickTerminalCommand('help', true)}
//                                     title="Show terminal commands & instructions"
//                                     style={{ background: 'transparent', border: 'none', color: VS.textDim, cursor: 'pointer', display: 'flex', alignItems: 'center', gap: 4, padding: '2px 6px', borderRadius: 3, fontSize: 11, flexShrink: 0 }}
//                                 >
//                                     <HelpCircle size={12} /> Help
//                                 </button>

//                                 <div style={{ flex: 1 }} />
//                                 <button
//                                     onClick={() => {
//                                         if (activeTerminalTab === 'logs') debugXtermRef.current?.clear();
//                                         else shellXtermRef.current?.clear();
//                                     }}
//                                     title="Clear active terminal" aria-label="Clear active terminal"
//                                     style={{ background: 'transparent', border: 'none', color: VS.textDim, cursor: 'pointer', display: 'flex', padding: 3 }}
//                                 >
//                                     <Trash2 size={12} />
//                                 </button>
//                                 <button onClick={toggleTermCollapsed} title={termCollapsed ? 'Expand' : 'Collapse'} aria-label={termCollapsed ? 'Expand terminal' : 'Collapse terminal'} style={{ background: 'transparent', border: 'none', color: VS.textDim, cursor: 'pointer', display: 'flex', padding: 3 }}>
//                                     {termCollapsed ? <ChevronUp size={14} /> : <ChevronDown size={14} />}
//                                 </button>
//                                 <button onClick={() => setIsTerminalOpen(false)} title="Close Panel" aria-label="Close terminal panel" style={{ background: 'transparent', border: 'none', color: VS.textDim, cursor: 'pointer', display: 'flex', padding: 3 }}>
//                                     <X size={14} />
//                                 </button>
//                             </div>
//                             <div
//                                 onClick={() => activeTerminalTab === 'shell' && shellXtermRef.current?.focus()}
//                                 style={{ flex: 1, position: 'relative', overflow: 'hidden', minHeight: 0, display: termCollapsed ? 'none' : 'block', width: '100%' }}
//                             >
//                                 <div style={{ position: 'absolute', inset: 0, padding: 8, background: '#0f172a', visibility: activeTerminalTab === 'logs' ? 'visible' : 'hidden', pointerEvents: activeTerminalTab === 'logs' ? 'auto' : 'none' }}>
//                                     <div ref={debugTerminalRef} style={{ width: '100%', height: '100%', minHeight: 10, display: 'block' }} />
//                                 </div>
//                                 <div style={{ position: 'absolute', inset: 0, padding: 8, background: '#0f172a', visibility: activeTerminalTab === 'shell' ? 'visible' : 'hidden', pointerEvents: activeTerminalTab === 'shell' ? 'auto' : 'none' }}>
//                                     <div ref={shellTerminalRef} style={{ width: '100%', height: '100%', minHeight: 10, display: 'block' }} />
//                                 </div>
//                             </div>
//                         </div>
//                     </div>

//                     <ActiveFileSync path={activeTab} installPkgRef={installPkgRef} />
//                     {!readOnly && wcReady && <WebContainerSyncBridge wcInstance={wcInstance} blockId={safeBlockId} canonicalKeysRef={canonicalKeysRef} onSensitiveFileDetected={queueEnvConsent} readOnly={readOnly} />}
//                     <StateHarvester
//                         readOnly={readOnly}
//                         onChange={handleFilesChange}
//                         onLiveFiles={handleLiveFilesUpdate}
//                         envConsentRef={envConsentRef}
//                     />
//                 </SandpackProvider>
//             ) : bootSpinnerNode}

//             <StatusBar
//                 engine={executionEngine}
//                 online={isOnline}
//                 bootComplete={bootComplete}
//                 loadingCloud={loadingCloudSnapshot}
//                 saving={saving}
//                 saved={justSaved}
//                 dirty={dirty}
//                 port={assignedPort}
//                 files={Object.keys(latestFrontendFilesRef.current).length}
//                 isTerminalOpen={isTerminalOpen}
//                 onToggleTerminal={toggleTerminal}
//             />

//             <CommandPalette open={cmdOpen} commands={paletteCommands} onClose={() => setCmdOpen(false)} />

//             {/* IMPORT PROCESSING OVERLAY */}
//             {importingStatus && createPortal(
//                 <div style={{ position: 'fixed', inset: 0, zIndex: MAX_LAYER, background: 'rgba(15, 23, 42, 0.88)', display: 'flex', alignItems: 'center', justifyContent: 'center' }}>
//                     <div role="status" aria-live="polite" style={{ background: VS.sidebarBg, border: `1px solid ${VS.borderStrong}`, borderTop: '4px solid #94c73d', borderRadius: 8, width: '100%', maxWidth: 400, padding: 28, textAlign: 'center', boxShadow: '0 25px 50px rgba(0,0,0,0.6)' }}>
//                         <Loader2 size={36} className="mlab-spin" color="#94c73d" style={{ margin: '0 auto 14px' }} />
//                         <div style={{ color: '#f8fafc', fontSize: 16, fontWeight: 700, marginBottom: 6 }}>
//                             Importing Project
//                         </div>
//                         <div style={{ color: '#94a3b8', fontSize: 13 }}>
//                             {importingStatus}
//                         </div>
//                     </div>
//                 </div>,
//                 portalTarget || document.body
//             )}

//             {/* ENV CONSENT MODAL */}
//             {pendingEnvQueue.length > 0 && createPortal(
//                 <div style={{ position: 'fixed', inset: 0, zIndex: MAX_LAYER, background: 'rgba(15, 23, 42, 0.85)', display: 'flex', alignItems: 'center', justifyContent: 'center' }}>
//                     <div role="dialog" aria-modal="true" style={{ background: VS.sidebarBg, border: `1px solid ${VS.borderStrong}`, borderRadius: 8, width: '100%', maxWidth: 480, padding: 24, boxShadow: '0 25px 50px rgba(0,0,0,0.5)' }}>
//                         <div style={{ display: 'flex', alignItems: 'center', gap: 10, marginBottom: 12 }}>
//                             <div style={{ background: '#fef3c7', padding: 8, borderRadius: 6 }}><ShieldAlert size={22} color="#d97706" /></div>
//                             <h3 style={{ margin: 0, color: '#f8fafc', fontSize: 18, textTransform: 'uppercase' }}>Sensitive File Detected</h3>
//                         </div>
//                         <p style={{ color: '#cbd5e1', fontSize: 14, lineHeight: 1.5, marginBottom: 16 }}>
//                             You created or imported <strong style={{ color: '#38bdf8' }}>"{pendingEnvQueue[0].path}"</strong>, which may contain secrets.
//                         </p>
//                         <div style={{ background: '#0f172a', padding: 12, border: `1px solid ${VS.borderStrong}`, borderRadius: 6, marginBottom: 20, fontSize: 12.5, color: '#94a3b8', lineHeight: 1.5 }}>
//                             <div style={{ color: '#f8fafc', fontWeight: 'bold', marginBottom: 4 }}>How should this file be saved?</div>
//                             <ul style={{ margin: '4px 0 0 16px', padding: 0 }}>
//                                 <li><strong style={{ color: '#38bdf8' }}>Save to Database:</strong> Store in Firestore (visible to assessors).</li>
//                                 <li><strong style={{ color: '#e2e8f0' }}>Keep Local Only:</strong> Saved in this browser only.</li>
//                             </ul>
//                         </div>
//                         <div style={{ display: 'flex', gap: 10, justifyContent: 'flex-end' }}>
//                             <button onClick={() => resolveEnvConsent('local')} style={{ padding: '8px 16px', background: 'transparent', color: '#94a3b8', border: `1px solid ${VS.borderStrong}`, cursor: 'pointer', fontWeight: 'bold', fontSize: 13, borderRadius: 4 }}>Keep Local Only</button>
//                             <button onClick={() => resolveEnvConsent('saved')} style={{ padding: '8px 16px', background: '#38bdf8', color: '#0f172a', border: 'none', cursor: 'pointer', fontWeight: 'bold', fontSize: 13, borderRadius: 4 }}>Save to Database</button>
//                         </div>
//                     </div>
//                 </div>,
//                 portalTarget || document.body
//             )}

//             {/* GITHUB MODAL */}
//             {showGithubModal && createPortal(
//                 <div style={{ position: 'fixed', inset: 0, zIndex: MAX_LAYER, background: 'rgba(15, 23, 42, 0.8)', display: 'flex', alignItems: 'center', justifyContent: 'center' }}
//                     onKeyDown={(e) => { if (e.key === 'Escape' && !isFetchingGithub) setShowGithubModal(false); if (e.key === 'Enter' && githubUrl && !isFetchingGithub) handleGithubImport(); }}>
//                     <div role="dialog" aria-modal="true" style={{ background: VS.sidebarBg, padding: 24, borderRadius: 8, width: '100%', maxWidth: 420, border: `1px solid ${VS.borderStrong}`, boxShadow: '0 25px 50px rgba(0,0,0,0.5)' }}>
//                         <h3 style={{ color: '#fff', margin: '0 0 10px 0', display: 'flex', alignItems: 'center', gap: 8 }}><Github size={20} /> Import from GitHub</h3>
//                         <p style={{ color: '#94a3b8', fontSize: 13, marginBottom: 15 }}>Enter a public GitHub repo URL. This will overwrite your current project.</p>
//                         <input autoFocus type="text" placeholder="https://github.com/user/repo" value={githubUrl} onChange={(e) => setGithubUrl(e.target.value)}
//                             style={{ width: '100%', boxSizing: 'border-box', padding: 10, background: VS.editorBg, border: `1px solid ${VS.borderStrong}`, color: '#fff', borderRadius: 4, marginBottom: 20, fontSize: 14, outline: 'none' }} />
//                         <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 10 }}>
//                             <button onClick={() => setShowGithubModal(false)} disabled={isFetchingGithub} style={{ padding: '8px 16px', background: 'transparent', color: '#cbd5e1', border: 'none', cursor: 'pointer', fontWeight: 'bold' }}>Cancel</button>
//                             <button onClick={handleGithubImport} disabled={isFetchingGithub || !githubUrl} style={{ padding: '8px 16px', background: '#3b82f6', color: '#fff', border: 'none', borderRadius: 4, cursor: 'pointer', fontWeight: 'bold', display: 'flex', alignItems: 'center', gap: 6, opacity: (isFetchingGithub || !githubUrl) ? 0.5 : 1 }}>
//                                 {isFetchingGithub ? <Loader2 size={14} className="mlab-spin" /> : <Download size={14} />}
//                                 {isFetchingGithub ? 'Pulling...' : 'Import Repo'}
//                             </button>
//                         </div>
//                     </div>
//                 </div>,
//                 portalTarget || document.body
//             )}

//             {/* ZIP OVERWRITE CONFIRMATION */}
//             {pendingZipFile && createPortal(
//                 <div style={{ position: 'fixed', inset: 0, zIndex: MAX_LAYER, background: 'rgba(15, 23, 42, 0.8)', display: 'flex', alignItems: 'center', justifyContent: 'center' }}
//                     onKeyDown={(e) => { if (e.key === 'Escape') setPendingZipFile(null); }}>
//                     <div role="alertdialog" aria-modal="true" style={{ background: 'white', borderRadius: 8, width: '100%', maxWidth: 420, borderTop: '5px solid #d97706', boxShadow: '0 25px 50px rgba(0,0,0,0.5)', overflow: 'hidden' }}>
//                         <div style={{ padding: '24px 24px 16px', textAlign: 'center', background: '#fffbeb', borderBottom: '1px solid #fde68a' }}>
//                             <div style={{ display: 'inline-flex', padding: 12, background: 'white', border: '1px solid #d97706', borderRadius: 4, marginBottom: 12 }}><AlertTriangle size={28} color="#d97706" /></div>
//                             <div style={{ fontSize: 12, fontWeight: 'bold', color: '#d97706', letterSpacing: '0.1em', textTransform: 'uppercase' }}>WARNING</div>
//                         </div>
//                         <div style={{ padding: 24, textAlign: 'center' }}>
//                             <h3 style={{ margin: '0 0 12px 0', color: '#0f172a', fontSize: 18, textTransform: 'uppercase' }}>Overwrite Existing Code?</h3>
//                             <p style={{ margin: '0 0 24px 0', fontSize: 14, color: '#475569', lineHeight: 1.5 }}>Importing this ZIP will completely replace your current project files. This action cannot be undone.</p>
//                             <div style={{ display: 'flex', gap: 12, justifyContent: 'center' }}>
//                                 <button autoFocus onClick={() => setPendingZipFile(null)} style={{ flex: 1, padding: '10px 16px', background: 'white', color: '#64748b', border: '1px solid #cbd5e1', cursor: 'pointer', fontWeight: 'bold', borderRadius: 4, textTransform: 'uppercase' }}>Cancel</button>
//                                 <button onClick={confirmZipImport} style={{ flex: 1, padding: '10px 16px', background: '#d97706', color: 'white', border: 'none', borderRadius: 4, cursor: 'pointer', fontWeight: 'bold', textTransform: 'uppercase' }}>Yes, Import</button>
//                             </div>
//                         </div>
//                     </div>
//                 </div>,
//                 portalTarget || document.body
//             )}
//         </div>
//     );
// };

// export default CodeSandboxPlayer;



// // // src/components/common/CodeSandboxPlayer/CodeSandboxPlayer.tsx

// // import React, { useState, useEffect, useLayoutEffect, useRef, useMemo, useCallback } from 'react';
// // import {
// //     Play, Loader2, Trash2, Pencil, FilePlus, Download, Github,
// //     RefreshCw, AlertTriangle, ScrollText, SquareTerminal,
// //     ShieldAlert, CloudUpload, WifiOff, Cpu, Cloud, Files, Search, GitBranch,
// //     ChevronRight, ChevronDown, ChevronUp, FolderPlus, FileJson, FileImage,
// //     FileText, FileType2, FileLock, FileCog, Folder, FolderOpen, X, Wifi,
// //     CheckCircle2, Smartphone, Tablet, Monitor, RotateCw,
// //     Copy, Maximize2, Minimize2, Maximize, Minimize, PackagePlus, HelpCircle,
// // } from 'lucide-react';
// // import {
// //     SandpackProvider, SandpackCodeEditor, useSandpack,
// // } from "@codesandbox/sandpack-react";
// // import { useToast } from '../Toast/Toast';
// // import JSZip from 'jszip';
// // import { Terminal } from 'xterm';
// // import { FitAddon } from 'xterm-addon-fit';
// // import 'xterm/css/xterm.css';
// // import { getWebContainer } from './webcontainerManager';
// // import type { FileSystemTree, WebContainer, WebContainerProcess } from '@webcontainer/api';
// // import { createPortal } from 'react-dom';
// // import { collection, addDoc, serverTimestamp } from 'firebase/firestore';
// // import { getAnalytics, logEvent } from 'firebase/analytics';
// // import { trace } from 'firebase/performance';
// // import { getStorage, ref as fbStorageRef, getBytes } from 'firebase/storage';
// // import { getFunctions, httpsCallable } from 'firebase/functions';
// // import { db, perf } from '../../../lib/firebase';

// // // ════════════════════════════════════════════════════════════════════════════
// // // TYPES
// // // ════════════════════════════════════════════════════════════════════════════
// // export interface SandboxFileMap { [path: string]: string; }
// // export interface SandboxBlock {
// //     id: string; title?: string; template?: string; question?: string;
// //     initialFiles?: SandboxFileMap; initialFilesStoragePath?: string;
// // }
// // export interface SandboxAnswerPayload {
// //     snapshot?: string | SandboxFileMap;
// //     dependencies?: Record<string, string>;
// //     immediate?: boolean; lastSavedAt?: string; storagePath?: string;
// // }
// // export interface CodeSandboxPlayerProps {
// //     block: SandboxBlock;
// //     learnerAns: SandboxAnswerPayload | null | undefined;
// //     onChange?: (answer: SandboxAnswerPayload) => void | Promise<void>;
// //     readOnly?: boolean;
// //     portalTarget?: HTMLElement;
// //     submissionId?: string;
// //     /** Height of the inline (non-maximized) IDE. Default 750px. */
// //     height?: number | string;
// // }
// // type ExecutionEngine = 'local-browser' | 'webcontainer' | 'daytona';

// // const MAX_LAYER = 2147483647;

// // // ════════════════════════════════════════════════════════════════════════════
// // // INDEXEDDB OFFLINE DRAFT STORE
// // // ════════════════════════════════════════════════════════════════════════════
// // const IDB_NAME = 'mlab_offline_sandboxes';
// // const IDB_STORE = 'drafts';
// // const openDraftDb = (): Promise<IDBDatabase | null> =>
// //     new Promise((resolve) => {
// //         if (typeof indexedDB === 'undefined') return resolve(null);
// //         try {
// //             const req = indexedDB.open(IDB_NAME, 1);
// //             req.onupgradeneeded = () => {
// //                 if (!req.result.objectStoreNames.contains(IDB_STORE)) req.result.createObjectStore(IDB_STORE);
// //             };
// //             req.onsuccess = () => resolve(req.result);
// //             req.onerror = () => resolve(null);
// //         } catch { resolve(null); }
// //     });
// // const saveOfflineDraft = async (key: string, payload: { files: Record<string, string>; dirty: boolean; updatedAt: string }): Promise<void> => {
// //     const idb = await openDraftDb(); if (!idb) return;
// //     return new Promise((resolve) => {
// //         try {
// //             const tx = idb.transaction(IDB_STORE, 'readwrite');
// //             tx.objectStore(IDB_STORE).put(payload, key);
// //             tx.oncomplete = () => { idb.close(); resolve(); };
// //             tx.onerror = () => { idb.close(); resolve(); };
// //             tx.onabort = () => { idb.close(); resolve(); };
// //         } catch { resolve(); }
// //     });
// // };
// // const loadOfflineDraft = async (key: string): Promise<{ files: Record<string, string>; dirty: boolean; updatedAt: string } | null> => {
// //     const idb = await openDraftDb(); if (!idb) return null;
// //     return new Promise((resolve) => {
// //         try {
// //             const tx = idb.transaction(IDB_STORE, 'readonly');
// //             const req = tx.objectStore(IDB_STORE).get(key);
// //             req.onsuccess = () => { idb.close(); resolve(req.result || null); };
// //             req.onerror = () => { idb.close(); resolve(null); };
// //         } catch { resolve(null); }
// //     });
// // };

// // // ════════════════════════════════════════════════════════════════════════════
// // // TELEMETRY (best-effort, rate-limited so a crash loop can't flood Firestore)
// // // ════════════════════════════════════════════════════════════════════════════
// // let crashReportsThisSession = 0;
// // const MAX_CRASH_REPORTS = 25;
// // const reportSandboxCrash = async (errorName: string, errorMessage: string, errorStack?: string, extraCtx?: Record<string, any>) => {
// //     if (crashReportsThisSession++ >= MAX_CRASH_REPORTS) return;
// //     try { const analytics = getAnalytics(); logEvent(analytics, 'exception', { description: `[CodeSandbox:${errorName}] ${errorMessage}`.substring(0, 100), fatal: false }); } catch { }
// //     try {
// //         await addDoc(collection(db, 'system_crashes'), {
// //             errorName: `CodeSandboxPlayer: ${errorName}`, errorMessage: errorMessage || 'Unknown IDE Exception',
// //             errorStack: errorStack || '', componentStack: 'CodeSandboxPlayer Component', url: window.location.href,
// //             userAgent: navigator.userAgent, extraContext: extraCtx || {}, timestamp: serverTimestamp(),
// //             createdAt: new Date().toISOString(),
// //         });
// //     } catch { /* telemetry is best-effort */ }
// // };
// // const measurePerformance = async <T,>(traceName: string, asyncFn: () => Promise<T>, attributes?: Record<string, string>): Promise<T> => {
// //     if (!perf) return await asyncFn();
// //     let customTrace: ReturnType<typeof trace> | null = null;
// //     try {
// //         customTrace = trace(perf, traceName);
// //         if (attributes) Object.entries(attributes).forEach(([k, v]) => { if (v !== undefined && v !== null) customTrace!.putAttribute(k, String(v).slice(0, 100)); });
// //         customTrace.start();
// //     } catch { customTrace = null; }
// //     try { const r = await asyncFn(); try { customTrace?.stop(); } catch { } return r; }
// //     catch (e: any) { try { customTrace?.putAttribute('has_error', 'true'); customTrace?.stop(); } catch { } throw e; }
// // };

// // // ════════════════════════════════════════════════════════════════════════════
// // // UTILITIES
// // // ════════════════════════════════════════════════════════════════════════════
// // const sanitizeBlockId = (id: string | undefined): string => {
// //     const clean = String(id || '').replace(/[^a-zA-Z0-9_-]/g, '');
// //     return clean || 'mlab-default';
// // };
// // const isSensitivePath = (relPath: string) => {
// //     const fn = relPath.split('/').filter(Boolean).pop() || '';
// //     return fn === '.env' || fn.startsWith('.env.');
// // };
// // const envConsentKey = (blockId: string, path: string) => `mlab_env_consent_${blockId}_${path}`;
// // const envContentKey = (blockId: string, path: string) => `mlab_env_local_${blockId}_${path}`;
// // const loadLocalOnlyEnvFiles = (blockId: string): Record<string, string> => {
// //     const out: Record<string, string> = {};
// //     try {
// //         const prefix = `mlab_env_local_${blockId}_`;
// //         for (let i = 0; i < localStorage.length; i++) {
// //             const key = localStorage.key(i)!;
// //             if (key.startsWith(prefix)) { const p = key.slice(prefix.length); const v = localStorage.getItem(key); if (v !== null) out[p] = v; }
// //         }
// //     } catch { }
// //     return out;
// // };
// // const SYNC_IGNORE_SEGMENTS = ['node_modules', '.git', 'dist', '.next', '.bin', '.vite', '.cache', '.npm-cache', '__MACOSX'];
// // const SYNC_IGNORE_FILES = ['package-lock.json', 'yarn.lock', 'pnpm-lock.yaml', '.DS_Store', 'Thumbs.db'];
// // const SYNC_IGNORE_EXTS = ['.psd', '.ai', '.xd', '.sketch', '.fig', '.pdf', '.mp4', '.mov', '.zip', '.rar', '.tar', '.gz', '.7z'];
// // const shouldIgnorePath = (relPath: string) => {
// //     const parts = relPath.split('/').filter(Boolean);
// //     if (parts.some(p => SYNC_IGNORE_SEGMENTS.includes(p))) return true;
// //     const fn = parts[parts.length - 1] || '';
// //     if (fn.startsWith('._')) return true;
// //     if (SYNC_IGNORE_FILES.includes(fn)) return true;
// //     if (SYNC_IGNORE_EXTS.some(ext => fn.toLowerCase().endsWith(ext))) return true;
// //     return false;
// // };
// // const makeWellFormed = (str: string): string => {
// //     if (typeof (str as any).toWellFormed === 'function') return (str as any).toWellFormed();
// //     return str.replace(/[\uD800-\uDBFF](?![\uDC00-\uDFFF])|([^\uD800-\uDBFF]|^)[\uDC00-\uDFFF]/g, '$1\uFFFD');
// // };
// // const BINARY_EXTS = ['.png', '.jpg', '.jpeg', '.gif', '.ico', '.webp', '.woff', '.woff2', '.ttf', '.otf', '.eot', '.mp3', '.mp4', '.pdf'];
// // const BASE64_PREFIX = '__mlab_base64__';
// // const decodeBase64ToBytes = (b64: string): Uint8Array => {
// //     const s = atob(b64); const arr = new Uint8Array(s.length);
// //     for (let j = 0; j < s.length; j++) arr[j] = s.charCodeAt(j);
// //     return arr;
// // };

// // export const sanitizeProjectFiles = (rawFiles: Record<string, string>): Record<string, string> => {
// //     if (!rawFiles || typeof rawFiles !== 'object') return {};
// //     const cleanMap: Record<string, string> = {};
// //     const validPaths: string[] = [];
// //     Object.keys(rawFiles).forEach((path) => {
// //         const normalized = '/' + path.replace(/^\/+/, '').replace(/\/+/g, '/');
// //         if (shouldIgnorePath(normalized)) return;
// //         cleanMap[normalized] = rawFiles[path];
// //         validPaths.push(normalized);
// //     });
// //     if (validPaths.length === 0) return {};
// //     const rootSegments = new Set(validPaths.map((p) => p.split('/').filter(Boolean)[0]));
// //     let prefixToStrip = '';
// //     if (rootSegments.size === 1) {
// //         const single = Array.from(rootSegments)[0];
// //         const allHaveSub = validPaths.every((p) => { const parts = p.split('/').filter(Boolean); return parts.length > 1 && parts[0] === single; });
// //         if (allHaveSub) prefixToStrip = `/${single}`;
// //     }
// //     const finalMap: Record<string, string> = {};
// //     Object.keys(cleanMap).forEach((path) => {
// //         let np = path;
// //         if (prefixToStrip && np.startsWith(prefixToStrip)) np = np.slice(prefixToStrip.length);
// //         np = '/' + np.replace(/^\/+/, '').replace(/\/+/g, '/');
// //         finalMap[np] = cleanMap[path];
// //     });
// //     return finalMap;
// // };

// // const getRelativePath = (fromFile: string, toFile: string): string => {
// //     const fromParts = fromFile.split('/').filter(Boolean).slice(0, -1);
// //     const toParts = toFile.split('/').filter(Boolean);
// //     while (fromParts.length > 0 && toParts.length > 0 && fromParts[0] === toParts[0]) { fromParts.shift(); toParts.shift(); }
// //     const up = fromParts.map(() => '..');
// //     const rel = [...up, ...toParts].join('/');
// //     return rel.startsWith('.') ? rel : `./${rel}`;
// // };
// // const NODE_BUILTINS = new Set(['fs', 'path', 'crypto', 'http', 'https', 'events', 'os', 'util', 'stream', 'url', 'child_process', 'buffer', 'zlib', 'net', 'tls', 'readline', 'assert', 'vm', 'worker_threads', 'process', 'querystring', 'timers', 'dns', 'cluster']);
// // const discoverPackageDependencies = (files: Record<string, string>): Record<string, string> => {
// //     const detected: Record<string, string> = {};
// //     const importRegex = /(?:import|from|require)\s*\(?\s*['"]([^'"\.\/][^'"]*)['"]\s*\)?/g;
// //     Object.entries(files).forEach(([path, code]) => {
// //         if (path.includes('.config.') || path.includes('eslint') || path.includes('tailwind') || path.includes('postcss') || path.endsWith('.d.ts')) return;
// //         if (!/\.(jsx?|tsx?|mjs)$/i.test(path)) return;
// //         let match: RegExpExecArray | null;
// //         importRegex.lastIndex = 0;
// //         while ((match = importRegex.exec(code)) !== null) {
// //             let pkg = match[1];
// //             // path aliases (@/foo, ~/foo, #foo) and node: builtins are not npm packages
// //             if (pkg.startsWith('@/') || pkg.startsWith('~') || pkg.startsWith('#') || pkg.startsWith('node:')) continue;
// //             if (pkg.startsWith('@')) pkg = pkg.split('/').slice(0, 2).join('/');
// //             else pkg = pkg.split('/')[0];
// //             if (pkg && pkg !== '@' && !NODE_BUILTINS.has(pkg) && !['react', 'react-dom'].includes(pkg)) detected[pkg] = '*';
// //         }
// //     });
// //     return detected;
// // };
// // const IMPORT_EXTS = ['', '.js', '.jsx', '.ts', '.tsx', '.mjs', '.json', '.css', '/index.js', '/index.jsx', '/index.ts', '/index.tsx'];
// // const repairRelativeImports = (files: Record<string, string>): void => {
// //     const fileKeys = Object.keys(files);
// //     const exists = (target: string) => IMPORT_EXTS.some(ext => files[target + ext] !== undefined);
// //     fileKeys.forEach((filePath) => {
// //         if (!/\.(jsx?|tsx?|html|css)$/i.test(filePath)) return;
// //         const importRegex = /(import\s+(?:[\s\S]*?\s+from\s+)?['"]|src=["'])(\.\/[^'"]+|\.\.\/[^'"]+)(['"])/g;
// //         files[filePath] = files[filePath].replace(importRegex, (full, prefix, relPath, suffix) => {
// //             const currentDir = filePath.split('/').filter(Boolean).slice(0, -1);
// //             const relParts = relPath.split('/');
// //             const resolved = [...currentDir];
// //             for (const part of relParts) { if (part === '.') continue; if (part === '..') resolved.pop(); else resolved.push(part); }
// //             const target = '/' + resolved.filter(Boolean).join('/');
// //             if (exists(target)) return full;
// //             const base = relPath.split('/').pop() || '';
// //             const onDisk = fileKeys.find(k => k.endsWith('/' + base) || k === '/' + base);
// //             if (onDisk) return `${prefix}${getRelativePath(filePath, onDisk)}${suffix}`;
// //             return full;
// //         });
// //     });
// // };
// // const repairHtmlEntryPoint = (files: Record<string, string>): void => {
// //     const htmlKey = Object.keys(files).find(p => p.toLowerCase().endsWith('/index.html') || p.toLowerCase() === '/index.html');
// //     if (!htmlKey || !files[htmlKey]) return;
// //     const html = files[htmlKey];
// //     const m = html.match(/<script[^>]+src=["']([^"']+)["']/i);
// //     if (!m) return;
// //     const rawSrc = m[1];
// //     if (/^https?:\/\//i.test(rawSrc)) return;
// //     const norm = '/' + rawSrc.replace(/^\/+/, '');
// //     if (files[norm]) return;
// //     const candidates = Object.keys(files).filter(p => /\.(jsx?|tsx?)$/i.test(p));
// //     const best = candidates.find(p => { const c = files[p] || ''; return c.includes('createRoot') || c.includes('ReactDOM') || c.includes('render('); })
// //         || candidates.find(p => p.includes('main') || p.includes('index')) || candidates[0];
// //     if (best) files[htmlKey] = html.replace(rawSrc, getRelativePath(htmlKey, best));
// // };
// // const createSafeSnapshot = (files: Record<string, string>, consentMap: Record<string, 'saved' | 'local'> = {}, onDropped?: (path: string) => void) => {
// //     const safe: Record<string, string> = {};
// //     for (const [path, content] of Object.entries(files)) {
// //         if (shouldIgnorePath(path)) continue;
// //         if (isSensitivePath(path) && consentMap[path] !== 'saved') continue;
// //         if (content.length > 500000) { onDropped?.(path); continue; }
// //         safe[path] = content;
// //     }
// //     return JSON.stringify(safe);
// // };
// // const isValidSnapshot = (obj: unknown): obj is SandboxFileMap => {
// //     if (!obj || typeof obj !== 'object' || Array.isArray(obj)) return false;
// //     return Object.entries(obj as Record<string, unknown>).every(([p, c]) => typeof p === 'string' && p.length < 500 && typeof c === 'string');
// // };
// // export const safeParseSnapshot = (raw: string): SandboxFileMap | null => {
// //     try { const p = JSON.parse(raw); return isValidSnapshot(p) ? p : null; } catch { return null; }
// // };
// // export const parseAndRepairLearnerSnapshot = (raw: any, blockTemplate?: string): SandboxFileMap | null => {
// //     if (!raw) return null;
// //     if (typeof raw === 'string' && raw.trim().length > 0) {
// //         try {
// //             const parsed = JSON.parse(raw);
// //             if (parsed && typeof parsed === 'object') return parseAndRepairLearnerSnapshot(parsed, blockTemplate);
// //         } catch {
// //             const isHtml = raw.includes('<html') || raw.includes('<!DOCTYPE') || raw.includes('</body>');
// //             return { [isHtml ? '/index.html' : '/index.js']: raw };
// //         }
// //     }
// //     if (typeof raw === 'object' && !Array.isArray(raw)) {
// //         if (raw.snapshot) return parseAndRepairLearnerSnapshot(raw.snapshot, blockTemplate);
// //         if (raw.codeData) return parseAndRepairLearnerSnapshot(raw.codeData, blockTemplate);
// //         const safe: SandboxFileMap = {};
// //         let hasFiles = false;
// //         const ignore = ['lastSavedAt', 'storagePath', 'dependencies', 'snapshot', 'codeData', 'immediate'];
// //         for (const [k, v] of Object.entries(raw)) {
// //             if (ignore.includes(k)) continue;
// //             if (typeof k === 'string' && typeof v === 'string') {
// //                 safe[k.startsWith('/') ? k : `/${k}`] = v; hasFiles = true;
// //             }
// //         }
// //         if (hasFiles) return safe;
// //         if (typeof raw.code === 'string' && raw.code.trim().length > 0) {
// //             const isHtml = blockTemplate === 'html' || raw.code.includes('<html') || raw.code.includes('<!DOCTYPE');
// //             return { [isHtml ? '/index.html' : '/index.js']: raw.code };
// //         }
// //     }
// //     return null;
// // };
// // const convertToTree = (files: Record<string, string>): FileSystemTree => {
// //     const tree: FileSystemTree = {};
// //     for (const [path, content] of Object.entries(files)) {
// //         const parts = path.split('/').filter(Boolean);
// //         let cur = tree;
// //         for (let i = 0; i < parts.length; i++) {
// //             const part = parts[i];
// //             if (i === parts.length - 1) {
// //                 let fc: string | Uint8Array = content;
// //                 if (typeof content === 'string') {
// //                     if (content.startsWith(BASE64_PREFIX)) fc = decodeBase64ToBytes(content.substring(BASE64_PREFIX.length));
// //                     else fc = makeWellFormed(content);
// //                 }
// //                 cur[part] = { file: { contents: fc } };
// //             } else {
// //                 if (!cur[part]) cur[part] = { directory: {} };
// //                 cur = (cur[part] as any).directory;
// //             }
// //         }
// //     }
// //     return tree;
// // };
// // const getEffectiveTemplate = (files: Record<string, string>, fallback: string | undefined): string => {
// //     const e = fallback?.toLowerCase();
// //     if (e === 'javascript' || e === 'html' || e === 'vanilla') return 'vanilla';
// //     if (e === 'typescript' || e === 'vanilla-ts') return 'vanilla-ts';
// //     if (e === 'node') return 'node';
// //     if (e === 'vite-react' || e === 'create-react-app' || e === 'react') return 'vite-react';
// //     if (e === 'python') return 'python';
// //     if (e === 'sql') return 'sql';
// //     const hasReact = Object.keys(files).some(p => p.endsWith('.jsx') || p.endsWith('.tsx'));
// //     return hasReact ? 'vite-react' : 'vanilla';
// // };
// // const resolveSandpackTemplate = (t?: string): any => {
// //     if (!t) return 'vanilla';
// //     const map: Record<string, string> = {
// //         javascript: 'vanilla', html: 'vanilla', typescript: 'vanilla-ts',
// //         'create-react-app': 'react', 'vite-react': 'vite-react', 'vite-react-ts': 'vite-react-ts',
// //         node: 'node', python: 'vanilla', sql: 'vanilla',
// //     };
// //     return map[t] || t;
// // };
// // const mapToDaytonaTemplate = (raw?: string): string => {
// //     const t = String(raw || '').toLowerCase();
// //     if (t.includes('react')) return 'vite-react';
// //     if (t === 'node') return 'node';
// //     if (t === 'python') return 'python';
// //     if (t === 'sql') return 'sql';
// //     if (t === 'html') return 'html';
// //     return 'vanilla';
// // };
// // const buildLocalHtmlBundle = (files: Record<string, string>, blockId: string): string => {
// //     const htmlKey = Object.keys(files).find((p) => p.toLowerCase().endsWith('.html'));
// //     const rawHtml = htmlKey ? files[htmlKey] : '<div id="app"></div>';
// //     const stripped = rawHtml
// //         .replace(/<link[^>]+href=["'](?!https?:)[^"']+["'][^>]*>/gi, '')
// //         .replace(/<script[^>]+src=["'](?!https?:)[^"']+["'][^>]*>\s*<\/script>/gi, '');
// //     const css = Object.entries(files).filter(([k]) => k.endsWith('.css')).map(([, v]) => v).join('\n').replace(/<\/style/gi, '<\\/style');
// //     const js = Object.entries(files)
// //         .filter(([k]) => k.endsWith('.js') && !k.endsWith('.config.js'))
// //         .map(([, v]) =>
// //             v
// //                 .replace(/^\s*import\s+(?:[\s\S]*?\s+from\s+)?['"]\.\/[^'"]+['"]\s*;?\s*$/gm, '')
// //                 .replace(/^\s*export\s+(default\s+)?/gm, '')
// //         )
// //         .join('\n')
// //         .replace(/<\/script/gi, '<\\/script');
// //     const shim = `<script>(function(){const o={...console};['log','warn','error','info'].forEach(m=>{console[m]=(...a)=>{o[m](...a);try{window.parent.postMessage({source:'preview-console',blockId:'${blockId}',m,p:a.map(x=>typeof x==='object'?JSON.stringify(x):String(x)).join(' ')},'*')}catch(e){}}});window.addEventListener('error',e=>window.parent.postMessage({source:'preview-console',blockId:'${blockId}',m:'error',p:e.message},'*'));})();</script>`;
// //     const head = `<style>${css}</style>${shim}`;
// //     const script = js.trim() ? `<script>${js}</script>` : '';
// //     if (/<html/i.test(stripped)) {
// //         let out = /<\/head>/i.test(stripped) ? stripped.replace(/<\/head>/i, `${head}</head>`) : stripped.replace(/<html[^>]*>/i, (m) => `${m}<head>${head}</head>`);
// //         out = /<\/body>/i.test(out) ? out.replace(/<\/body>/i, `${script}</body>`) : `${out}${script}`;
// //         return out;
// //     }
// //     return `<!DOCTYPE html><html><head><meta charset="UTF-8">${head}</head><body>${stripped}${script}</body></html>`;
// // };

// // const CORE_KEEP_DEPS = new Set(['react', 'react-dom', 'react-router-dom', 'lucide-react', 'clsx', 'tailwind-merge']);

// // const processProjectData = (rawFiles: Record<string, string>, targetPort: number, templateType: string, blockId: string): Record<string, string> => {
// //     const out = sanitizeProjectFiles(rawFiles);
// //     repairRelativeImports(out);
// //     repairHtmlEntryPoint(out);

// //     // 1. Normalize Lovable / SWC Vite configs so WebContainer doesn't crash on native SWC binaries or lovable-tagger
// //     const viteConfigKey = Object.keys(out).find(p => /^\/vite\.config\.(js|ts|mjs)$/i.test(p));
// //     if (viteConfigKey && out[viteConfigKey]) {
// //         const cfg = out[viteConfigKey];
// //         if (cfg.includes('@vitejs/plugin-react-swc') || cfg.includes('lovable-tagger')) {
// //             out[viteConfigKey] = cfg
// //                 .replace(/['"]@vitejs\/plugin-react-swc['"]/g, "'@vitejs/plugin-react'")
// //                 .replace(/^\s*import\s+.*['"]lovable-tagger['"]\s*;?\s*$/gm, '')
// //                 .replace(/,?\s*mode\s*===\s*['"]development['"]\s*&&\s*componentTagger\(\)\s*,?/g, '');
// //         }
// //     }

// //     // 2. Inject React import in JSX/TSX files if missing
// //     Object.keys(out).forEach(fp => {
// //         if (/\.(jsx|tsx)$/i.test(fp)) {
// //             if (!out[fp].includes("from 'react'") && !out[fp].includes('from "react"')) {
// //                 out[fp] = `import React from 'react';\n${out[fp]}`;
// //             }
// //         }
// //     });

// //     // 3. Purge root-level Sandpack starter ghosts when a /src app exists
// //     const hasSrcApp = Object.keys(out).some(p => p.startsWith('/src/App.') || p.startsWith('/src/main.') || p.startsWith('/src/index.'));
// //     if (hasSrcApp) {
// //         ['/App.js', '/App.jsx', '/App.ts', '/App.tsx', '/index.js', '/index.jsx', '/index.ts', '/index.tsx', '/styles.css', '/style.css'].forEach(g => {
// //             if (out[g]) delete out[g];
// //         });
// //     }

// //     // 4. Discover imported packages & prune unused boilerplate deps so local WebContainer npm install stays fast & low-RAM
// //     const discovered = discoverPackageDependencies(out);
// //     if (!out['/package.json']) out['/package.json'] = JSON.stringify({ name: 'mlab-workspace-project', type: 'module' }, null, 2);

// //     try {
// //         const pkg = JSON.parse(out['/package.json']);
// //         pkg.type = pkg.type || 'module';
// //         pkg.dependencies = pkg.dependencies || {};
// //         pkg.devDependencies = pkg.devDependencies || {};
// //         pkg.scripts = pkg.scripts || {};

// //         Object.keys(pkg.dependencies).forEach(dep => {
// //             if (!discovered[dep] && !CORE_KEEP_DEPS.has(dep)) {
// //                 delete pkg.dependencies[dep];
// //             }
// //         });

// //         Object.keys(discovered).forEach(dep => {
// //             if (!pkg.dependencies[dep] && !pkg.devDependencies[dep]) pkg.dependencies[dep] = '*';
// //         });

// //         if (!pkg.scripts.dev && !pkg.scripts.start) {
// //             if (templateType === 'node') pkg.scripts.dev = 'node index.js';
// //             else {
// //                 pkg.scripts.dev = `vite --port ${targetPort}`;
// //                 pkg.devDependencies.vite = pkg.devDependencies.vite || '^4.5.3';
// //             }
// //         } else if (pkg.scripts.dev) {
// //             if (pkg.scripts.dev.includes('next dev')) {
// //                 // WebContainer WASM does not support Next.js 16 Turbopack — force Webpack
// //                 pkg.scripts.dev = pkg.scripts.dev
// //                     .replace(/--turbopack|--turbo/g, '')
// //                     .trim();
// //                 if (!pkg.scripts.dev.includes('--webpack')) {
// //                     pkg.scripts.dev = `${pkg.scripts.dev} --webpack`;
// //                 }
// //             } else if (pkg.scripts.dev.includes('vite') && !pkg.scripts.dev.includes('--port')) {
// //                 pkg.scripts.dev = `${pkg.scripts.dev} --port ${targetPort}`;
// //             }
// //         }

// //         const hasVite = pkg.devDependencies.vite || pkg.dependencies.vite || out['/vite.config.js'] || out['/vite.config.ts'] || out['/vite.config.mjs'];
// //         const hasReact = pkg.dependencies.react || pkg.devDependencies.react || templateType.includes('react') || discovered.react || Object.keys(out).some(p => /\.(jsx|tsx)$/i.test(p));

// //         if (hasVite && hasReact) {
// //             pkg.dependencies.react = pkg.dependencies.react || '*';
// //             pkg.dependencies['react-dom'] = pkg.dependencies['react-dom'] || '*';
// //             pkg.devDependencies['@vitejs/plugin-react'] = pkg.devDependencies['@vitejs/plugin-react'] || '^4.2.1';
// //             delete pkg.devDependencies['@vitejs/plugin-react-swc'];
// //             delete pkg.dependencies['@vitejs/plugin-react-swc'];
// //             delete pkg.devDependencies['lovable-tagger'];
// //             delete pkg.dependencies['lovable-tagger'];
// //         }

// //         delete pkg.engines;
// //         delete pkg.packageManager;
// //         out['/package.json'] = JSON.stringify(pkg, null, 2);
// //     } catch { }

// //     // 5. Generate a default vite.config.js (with @/ alias support) if none exists
// //     const hasConfig = Object.keys(out).some(p => p.includes('.config.') || p.endsWith('rc') || p.endsWith('rc.js') || p.endsWith('rc.json'));
// //     if (!hasConfig && out['/package.json']?.includes('vite')) {
// //         const hasReact = out['/package.json']?.includes('react');
// //         out['/vite.config.js'] = hasReact
// //             ? `import { defineConfig } from 'vite';\nimport react from '@vitejs/plugin-react';\nimport path from 'path';\nexport default defineConfig({ plugins: [react()], resolve: { alias: { '@': path.resolve(__dirname, './src') } }, esbuild: { jsx: 'automatic' }, server: { port: ${targetPort}, hmr: { clientPort: 443 } } });\n`
// //             : `import { defineConfig } from 'vite';\nimport path from 'path';\nexport default defineConfig({ resolve: { alias: { '@': path.resolve(__dirname, './src') } }, server: { port: ${targetPort}, hmr: { clientPort: 443 } } });\n`;
// //     }

// //     // 6. Inject console interceptor into index.html
// //     const interceptor = `\n<script>\n(function(){var o={...console};['log','warn','error','info'].forEach(function(m){console[m]=function(){var a=[].slice.call(arguments);o[m].apply(console,a);try{window.parent.postMessage({source:'preview-console',blockId:'${blockId}',m:m,p:a.map(function(x){return typeof x==='object'?JSON.stringify(x):String(x)}).join(' ')},'*')}catch(e){}}});window.addEventListener('error',function(e){window.parent.postMessage({source:'preview-console',blockId:'${blockId}',m:'error',p:e.message},'*')});})();\n</script>\n`;
// //     const htmlKey = Object.keys(out).find(p => p.toLowerCase().endsWith('/index.html') || p.toLowerCase() === '/index.html');
// //     if (htmlKey && out[htmlKey]) {
// //         let html = out[htmlKey];
// //         if (!html.includes('</body>') && !html.includes('</html>')) {
// //             html = `<!DOCTYPE html>\n<html lang="en">\n<head>\n<meta charset="UTF-8"><title>App</title>\n</head>\n<body>\n<div id="root">\n${html}\n</div>\n</body>\n</html>`;
// //         }

// //         if (!html.includes("preview-console")) {
// //             out[htmlKey] = html.includes('<head>') ? html.replace('<head>', `<head>${interceptor}`) : `${interceptor}${html}`;
// //         } else {
// //             out[htmlKey] = html;
// //         }
// //     }

// //     return out;
// // };

// // const GIT_SHIM_SCRIPT = `#!/usr/bin/env node\nconsole.log("\\n\\x1b[1;33m⚠️  Git runs on the cloud container when you click 'Push'.\\x1b[0m");\nconsole.log("  • Commit & Build: Click Push in the top bar.");\nconsole.log("  • Auto-Save: IndexedDB + Firestore.");\nconsole.log("  • Export: Click ZIP in the toolbar.\\n");\n`;

// // const printShellWelcomeGuide = (term: Terminal, mode: 'hybrid' | 'webcontainer') => {
// //     term.writeln('\x1b[1;36m╔════════════════════════════════════════════════════════════════╗\x1b[0m');
// //     term.writeln('\x1b[1;36m║\x1b[0m  \x1b[1;37mmLab Workspace Terminal — Quick Start & Command Guide\x1b[0m         \x1b[1;36m║\x1b[0m');
// //     term.writeln('\x1b[1;36m╚════════════════════════════════════════════════════════════════╝\x1b[0m');
// //     if (mode === 'webcontainer') {
// //         term.writeln('  \x1b[1;32m• Install packages :\x1b[0m \x1b[1;33mnpm install <package>\x1b[0m  (e.g. npm install axios)');
// //         term.writeln('  \x1b[1;32m• Start dev server :\x1b[0m \x1b[1;33mnpm run dev\x1b[0m          (auto-starts on boot)');
// //         term.writeln('  \x1b[1;32m• Stop a process   :\x1b[0m \x1b[1;33mCtrl + C\x1b[0m');
// //         term.writeln('  \x1b[1;32m• Sync to Cloud    :\x1b[0m Click \x1b[1;36mPush\x1b[0m in the top bar to save & build in Linux\r\n');
// //     } else {
// //         term.writeln('  \x1b[1;32m• Install packages :\x1b[0m \x1b[1;33mnpm install <package>\x1b[0m  (adds to package.json & syncs)');
// //         term.writeln('  \x1b[1;32m• Start / Run code :\x1b[0m \x1b[1;33mnpm run dev\x1b[0m  or  \x1b[1;33mrun\x1b[0m  (or press Ctrl+Enter)');
// //         term.writeln('  \x1b[1;32m• Push to Daytona  :\x1b[0m \x1b[1;33mpush\x1b[0m                 (commits & runs in Linux VM)');
// //         term.writeln('  \x1b[1;32m• Inspect files    :\x1b[0m \x1b[1;33mls\x1b[0m  |  \x1b[1;33mcat <file>\x1b[0m  |  \x1b[1;33mhelp\x1b[0m  |  \x1b[1;33mclear\x1b[0m\r\n');
// //     }
// // };

// // // ════════════════════════════════════════════════════════════════════════════
// // // RESIZABLE PANEL HOOK  (pixel based, pointer-captured, VS Code style)
// // // ════════════════════════════════════════════════════════════════════════════
// // type Axis = 'x' | 'y';
// // interface UseResizableOptions {
// //     axis: Axis;
// //     initial: number;
// //     min: number;
// //     max: number;
// //     reverse?: boolean;
// //     storageKey?: string;
// //     reserve?: number;
// //     collapseAt?: number;
// // }
// // interface ResizableState { size: number; collapsed: boolean; }
// // const readStoredPanel = (key: string | undefined, min: number, max: number): ResizableState | null => {
// //     if (!key || typeof window === 'undefined') return null;
// //     try {
// //         const raw = localStorage.getItem(key); if (!raw) return null;
// //         const p = JSON.parse(raw);
// //         if (typeof p?.size === 'number' && Number.isFinite(p.size) && p.size >= min && p.size <= max) return { size: p.size, collapsed: Boolean(p.collapsed) };
// //     } catch { }
// //     return null;
// // };
// // function useResizable({ axis, initial, min, max, reverse = false, storageKey, reserve = 0, collapseAt }: UseResizableOptions) {
// //     const [state, setState] = useState<ResizableState>(() => readStoredPanel(storageKey, min, max) ?? { size: initial, collapsed: false });
// //     const [dragging, setDragging] = useState(false);
// //     const containerRef = useRef<HTMLDivElement | null>(null);
// //     const stateRef = useRef(state); stateRef.current = state;
// //     const drag = useRef<{ startPos: number; startSize: number; pointerId: number } | null>(null);
// //     const raf = useRef<number | null>(null);
// //     const pending = useRef<number | null>(null);

// //     const clamp = useCallback((v: number) => {
// //         let hi = max;
// //         const el = containerRef.current;
// //         if (el) {
// //             const total = axis === 'x' ? el.clientWidth : el.clientHeight;
// //             if (total > 0) hi = Math.min(hi, Math.max(min, total - reserve));
// //         }
// //         return Math.round(Math.max(min, Math.min(hi, v)));
// //     }, [axis, max, min, reserve]);

// //     useEffect(() => {
// //         if (!storageKey || dragging) return;
// //         try { localStorage.setItem(storageKey, JSON.stringify(state)); } catch { }
// //     }, [state, storageKey, dragging]);

// //     const applyRaw = useCallback((raw: number) => {
// //         if (collapseAt != null && raw < collapseAt) setState((s) => (s.collapsed ? s : { ...s, collapsed: true }));
// //         else setState({ size: clamp(raw), collapsed: false });
// //     }, [clamp, collapseAt]);

// //     const resetBodyStyles = () => { document.body.style.cursor = ''; document.body.style.userSelect = ''; };

// //     const endDrag = useCallback((e?: React.PointerEvent<HTMLElement>) => {
// //         const d = drag.current; if (!d) return;
// //         if (raf.current != null) { cancelAnimationFrame(raf.current); raf.current = null; }
// //         if (pending.current != null) { applyRaw(pending.current); pending.current = null; }
// //         if (e) { try { e.currentTarget.releasePointerCapture(d.pointerId); } catch { } }
// //         drag.current = null;
// //         setDragging(false);
// //         resetBodyStyles();
// //     }, [applyRaw]);

// //     const onPointerDown = useCallback((e: React.PointerEvent<HTMLElement>) => {
// //         if (e.pointerType === 'mouse' && e.button !== 0) return;
// //         e.preventDefault();
// //         try { e.currentTarget.setPointerCapture(e.pointerId); } catch { }
// //         const s = stateRef.current;
// //         drag.current = { startPos: axis === 'x' ? e.clientX : e.clientY, startSize: s.collapsed ? 0 : s.size, pointerId: e.pointerId };
// //         setDragging(true);
// //         document.body.style.cursor = axis === 'x' ? 'col-resize' : 'row-resize';
// //         document.body.style.userSelect = 'none';
// //     }, [axis]);

// //     const onPointerMove = useCallback((e: React.PointerEvent<HTMLElement>) => {
// //         const d = drag.current; if (!d || e.pointerId !== d.pointerId) return;
// //         const pos = axis === 'x' ? e.clientX : e.clientY;
// //         pending.current = d.startSize + (pos - d.startPos) * (reverse ? -1 : 1);
// //         if (raf.current == null) {
// //             raf.current = requestAnimationFrame(() => {
// //                 raf.current = null;
// //                 if (pending.current != null) { applyRaw(pending.current); pending.current = null; }
// //             });
// //         }
// //     }, [axis, reverse, applyRaw]);

// //     const setSize = useCallback((v: number | ((s: number) => number)) => {
// //         setState((s) => ({ size: clamp(typeof v === 'function' ? v(s.size) : v), collapsed: false }));
// //     }, [clamp]);
// //     const setCollapsed = useCallback((c: boolean) => setState((s) => (s.collapsed === c ? s : { ...s, collapsed: c })), []);
// //     const toggleCollapsed = useCallback(() => setState((s) => ({ ...s, collapsed: !s.collapsed })), []);
// //     const reset = useCallback(() => setState({ size: clamp(initial), collapsed: false }), [clamp, initial]);

// //     const onKeyDown = useCallback((e: React.KeyboardEvent<HTMLElement>) => {
// //         const fwd = axis === 'x' ? 'ArrowRight' : 'ArrowDown';
// //         const back = axis === 'x' ? 'ArrowLeft' : 'ArrowUp';
// //         const step = e.shiftKey ? 64 : 16;
// //         if (e.key === fwd || e.key === back) {
// //             e.preventDefault();
// //             const dir = (e.key === fwd ? 1 : -1) * (reverse ? -1 : 1);
// //             const cur = stateRef.current.collapsed ? 0 : stateRef.current.size;
// //             applyRaw(cur + dir * step);
// //         } else if (e.key === 'Home') { e.preventDefault(); setSize(min); }
// //         else if (e.key === 'End') { e.preventDefault(); setSize(max); }
// //         else if (e.key === 'Enter') { e.preventDefault(); toggleCollapsed(); }
// //     }, [axis, reverse, applyRaw, setSize, min, max, toggleCollapsed]);

// //     useEffect(() => () => {
// //         if (raf.current != null) cancelAnimationFrame(raf.current);
// //         if (drag.current) resetBodyStyles();
// //     }, []);

// //     const handleProps = useMemo(() => ({
// //         onPointerDown, onPointerMove,
// //         onPointerUp: endDrag, onPointerCancel: endDrag, onLostPointerCapture: endDrag,
// //         onDoubleClick: reset, onKeyDown,
// //         tabIndex: 0, role: 'separator' as const,
// //         'aria-orientation': (axis === 'x' ? 'vertical' : 'horizontal') as 'vertical' | 'horizontal',
// //         'aria-valuenow': state.collapsed ? 0 : state.size, 'aria-valuemin': 0, 'aria-valuemax': max,
// //     }), [onPointerDown, onPointerMove, endDrag, reset, onKeyDown, axis, state, max]);

// //     return { size: state.size, collapsed: state.collapsed, dragging, setSize, setCollapsed, toggleCollapsed, reset, handleProps, containerRef };
// // }

// // /** A thin 1px sash with a generous invisible hit area (see .mlab-sash CSS). */
// // const Sash: React.FC<{ axis: Axis; dragging: boolean; handleProps: React.HTMLAttributes<HTMLDivElement>; label: string; }> = ({ axis, dragging, handleProps, label }) => (
// //     <div {...handleProps} aria-label={label} title="Drag to resize · Double-click to reset"
// //         className={`mlab-sash mlab-sash-${axis}${dragging ? ' active' : ''}`} />
// // );

// // // ════════════════════════════════════════════════════════════════════════════
// // // FILE TREE BUILDER
// // // ════════════════════════════════════════════════════════════════════════════
// // interface FileNode { name: string; path: string; type: 'file' | 'folder'; children?: FileNode[]; }
// // function buildFileTree(files: Record<string, string>): FileNode[] {
// //     const root: Record<string, any> = {};
// //     for (const rawPath of Object.keys(files)) {
// //         const parts = rawPath.split('/').filter(Boolean);
// //         let cur = root;
// //         parts.forEach((part, idx) => {
// //             if (!cur[part]) cur[part] = idx === parts.length - 1 ? { __file: true, __path: '/' + parts.join('/') } : {};
// //             cur = cur[part];
// //         });
// //     }
// //     const walk = (obj: Record<string, any>, parent = ''): FileNode[] =>
// //         Object.entries(obj).filter(([k]) => !k.startsWith('__')).map(([name, val]: [string, any]) => {
// //             const fullPath = parent + '/' + name;
// //             if (val.__file) return { name, path: fullPath, type: 'file' as const };
// //             return { name, path: fullPath, type: 'folder' as const, children: walk(val, fullPath) };
// //         }).sort((a, b) => a.type !== b.type ? (a.type === 'folder' ? -1 : 1) : a.name.localeCompare(b.name));
// //     return walk(root);
// // }
// // function splitParent(path: string): { parent: string; name: string } {
// //     const clean = path.startsWith('/') ? path : `/${path}`;
// //     const parts = clean.split('/').filter(Boolean);
// //     const name = parts.pop() || '';
// //     return { parent: '/' + parts.join('/'), name };
// // }
// // const joinPath = (dir: string, name: string) => (dir === '/' ? `/${name}` : `${dir}/${name}`);
// // const validateEntryName = (name: string): string | null => {
// //     const n = name.trim();
// //     if (!n) return 'Name cannot be empty.';
// //     if (n.includes('\\')) return 'Name cannot contain backslashes.';
// //     const segs = n.split('/');
// //     if (segs.some(s => s === '' || s === '.' || s === '..')) return 'Invalid path.';
// //     if (n.length > 200) return 'Name is too long.';
// //     return null;
// // };

// // // ════════════════════════════════════════════════════════════════════════════
// // // FILE ICONS
// // // ════════════════════════════════════════════════════════════════════════════
// // const FILE_ICON_MAP: Record<string, { Icon: any; color: string }> = {
// //     js: { Icon: FileText, color: '#f1e05a' }, mjs: { Icon: FileText, color: '#f1e05a' }, cjs: { Icon: FileText, color: '#f1e05a' },
// //     jsx: { Icon: FileText, color: '#61dafb' }, ts: { Icon: FileText, color: '#3178c6' }, tsx: { Icon: FileText, color: '#61dafb' },
// //     json: { Icon: FileJson, color: '#cbcb41' }, html: { Icon: FileText, color: '#e34c26' }, htm: { Icon: FileText, color: '#e34c26' },
// //     css: { Icon: FileText, color: '#42a5f5' }, scss: { Icon: FileText, color: '#c6538c' }, sass: { Icon: FileText, color: '#c6538c' },
// //     md: { Icon: FileText, color: '#9e9e9e' }, txt: { Icon: FileText, color: '#9e9e9e' },
// //     png: { Icon: FileImage, color: '#a855f7' }, jpg: { Icon: FileImage, color: '#a855f7' }, jpeg: { Icon: FileImage, color: '#a855f7' },
// //     gif: { Icon: FileImage, color: '#a855f7' }, svg: { Icon: FileImage, color: '#a855f7' }, webp: { Icon: FileImage, color: '#a855f7' },
// //     env: { Icon: FileLock, color: '#f87171' }, yml: { Icon: FileCog, color: '#8dd6f9' }, yaml: { Icon: FileCog, color: '#8dd6f9' },
// //     toml: { Icon: FileCog, color: '#8dd6f9' }, py: { Icon: FileText, color: '#3776ab' }, sql: { Icon: FileType2, color: '#f97316' },
// // };
// // function getFileIcon(name: string) {
// //     const ext = name.split('.').pop()?.toLowerCase() ?? '';
// //     return FILE_ICON_MAP[ext] ?? { Icon: FileText, color: '#94a3b8' };
// // }

// // // ════════════════════════════════════════════════════════════════════════════
// // // VS CODE COLOR TOKENS
// // // ════════════════════════════════════════════════════════════════════════════
// // const VS = {
// //     activityBg: '#333333', sidebarBg: '#252526', editorBg: '#1e1e1e',
// //     tabBg: '#2d2d2d', tabActiveBg: '#1e1e1e', menubarBg: '#3c3c3c',
// //     statusBg: '#007acc', border: '#2d2d2d', borderStrong: '#3c3c3c',
// //     text: '#cccccc', textDim: '#969696', textBright: '#ffffff',
// //     accent: '#007acc', hover: '#2a2d2e', selection: '#094771',
// // };

// // // ════════════════════════════════════════════════════════════════════════════
// // // ACTIVITY BAR
// // // ════════════════════════════════════════════════════════════════════════════
// // type ActivityView = 'explorer' | 'search' | 'scm' | 'run';
// // const ACTIVITY_ITEMS: Array<{ id: ActivityView; icon: any; label: string }> = [
// //     { id: 'explorer', icon: Files, label: 'Explorer' },
// //     { id: 'search', icon: Search, label: 'Search' },
// //     { id: 'scm', icon: GitBranch, label: 'Source Control' },
// //     { id: 'run', icon: Play, label: 'Run' },
// // ];
// // const ActivityBar: React.FC<{ active: ActivityView; panelOpen: boolean; onChange: (v: ActivityView) => void }> = ({ active, panelOpen, onChange }) => (
// //     <div style={{ width: 48, flexShrink: 0, background: VS.activityBg, display: 'flex', flexDirection: 'column', alignItems: 'center' }}>
// //         {ACTIVITY_ITEMS.map(({ id, icon: Icon, label }) => {
// //             const on = active === id && panelOpen;
// //             return (
// //                 <button key={id} title={label} aria-label={label} aria-pressed={on} onClick={() => onChange(id)}
// //                     style={{ width: 48, height: 48, background: 'transparent', border: 'none', borderLeft: `2px solid ${on ? '#ffffff' : 'transparent'}`, color: on ? '#ffffff' : '#858585', cursor: 'pointer', display: 'flex', alignItems: 'center', justifyContent: 'center' }}>
// //                     <Icon size={22} strokeWidth={1.6} />
// //                 </button>
// //             );
// //         })}
// //     </div>
// // );

// // // ════════════════════════════════════════════════════════════════════════════
// // // EXPLORER
// // // ════════════════════════════════════════════════════════════════════════════
// // interface ExplorerProps {
// //     readOnly: boolean;
// //     activeFile: string | null;
// //     onOpen: (path: string) => void;
// //     onAddTab: (path: string) => void;
// //     onRemoveTab: (path: string) => void;
// //     onRenameTab: (from: string, to: string) => void;
// //     onFileOpsNotify: (op: 'add' | 'remove' | 'rename', path: string, oldPath?: string) => void;
// //     onSensitiveFileDetected?: (path: string, content: string) => void;
// //     notify: (type: 'error' | 'info', message: string) => void;
// // }
// // const ROW_H = 22; const INDENT = 12;
// // const Explorer: React.FC<ExplorerProps> = ({ readOnly, activeFile, onOpen, onAddTab, onRemoveTab, onRenameTab, onFileOpsNotify, onSensitiveFileDetected, notify }) => {
// //     const { sandpack } = useSandpack();
// //     const files: Record<string, string> = useMemo(() => {
// //         const f: Record<string, string> = {};
// //         for (const [k, v] of Object.entries(sandpack.files)) {
// //             const p = k.startsWith('/') ? k : `/${k}`;
// //             f[p] = v.code;
// //         }
// //         return f;
// //     }, [sandpack.files]);
// //     const tree = useMemo(() => buildFileTree(files), [files]);
// //     const [expanded, setExpanded] = useState<Set<string>>(() => new Set());
// //     const [pending, setPending] = useState<null | { type: 'file' | 'folder'; parentPath: string }>(null);
// //     const [renamePath, setRenamePath] = useState<string | null>(null);
// //     const [draft, setDraft] = useState('');
// //     const [dragSrc, setDragSrc] = useState<string | null>(null);
// //     const [dropTarget, setDropTarget] = useState<string | null>(null);
// //     const [ctx, setCtx] = useState<{ x: number; y: number; node: FileNode } | null>(null);
// //     const inputRef = useRef<HTMLInputElement>(null);
// //     const settledRef = useRef(false);

// //     const isDir = (path: string) => Object.keys(files).some((p) => p.startsWith(path + '/'));
// //     const writeSandpackFile = (path: string, content: string) => {
// //         if (sandpack.addFile) sandpack.addFile(path, content);
// //         else sandpack.updateFile(path, content);
// //     };
// //     const deleteSandpackFile = (path: string) => { sandpack.deleteFile?.(path); };

// //     useEffect(() => {
// //         settledRef.current = false;
// //         if ((pending || renamePath) && inputRef.current) { inputRef.current.focus(); inputRef.current.select?.(); }
// //     }, [pending, renamePath]);
// //     useEffect(() => {
// //         if (!activeFile) return;
// //         setExpanded((prev) => {
// //             const next = new Set(prev); let acc = '';
// //             const parts = activeFile.split('/').filter(Boolean);
// //             for (let i = 0; i < parts.length - 1; i++) { acc += '/' + parts[i]; next.add(acc); }
// //             return next;
// //         });
// //     }, [activeFile]);
// //     useEffect(() => {
// //         if (!ctx) return;
// //         const close = () => setCtx(null);
// //         const esc = (e: KeyboardEvent) => { if (e.key === 'Escape') close(); };
// //         window.addEventListener('click', close); window.addEventListener('scroll', close, true); window.addEventListener('keydown', esc);
// //         return () => { window.removeEventListener('click', close); window.removeEventListener('scroll', close, true); window.removeEventListener('keydown', esc); };
// //     }, [ctx]);

// //     const toggleFolder = (path: string) => setExpanded((prev) => { const n = new Set(prev); n.has(path) ? n.delete(path) : n.add(path); return n; });
// //     const beginCreate = (type: 'file' | 'folder', parentPath: string) => {
// //         setRenamePath(null); setDraft('');
// //         setExpanded((prev) => new Set(prev).add(parentPath));
// //         setPending({ type, parentPath });
// //     };
// //     const beginRename = (node: FileNode) => { setPending(null); setRenamePath(node.path); setDraft(node.name); };

// //     const moveEntry = (oldPath: string, newPath: string): boolean => {
// //         if (oldPath === newPath) return true;
// //         const dir = isDir(oldPath);
// //         if (dir && newPath.startsWith(oldPath + '/')) { notify('error', "A folder can't be moved into itself."); return false; }
// //         const pairs: Array<[string, string]> = dir
// //             ? Object.keys(files).filter((p) => p.startsWith(oldPath + '/')).map((p) => [p, newPath + p.slice(oldPath.length)] as [string, string])
// //             : [[oldPath, newPath]];
// //         if (isDir(newPath) || pairs.some(([, to]) => files[to] !== undefined)) { notify('error', 'A file or folder with this name already exists.'); return false; }
// //         pairs.forEach(([from, to]) => writeSandpackFile(to, files[from]));
// //         pairs.forEach(([from]) => deleteSandpackFile(from));
// //         pairs.forEach(([from, to]) => { onFileOpsNotify('rename', to, from); onRenameTab(from, to); });
// //         if (dir) setExpanded((prev) => new Set(Array.from(prev).map((p) => (p === oldPath || p.startsWith(oldPath + '/')) ? newPath + p.slice(oldPath.length) : p)));
// //         return true;
// //     };

// //     const commitCreate = (fromBlur = false) => {
// //         if (settledRef.current) return;
// //         if (!pending) return;
// //         const name = draft.trim();
// //         if (!name) { settledRef.current = true; setPending(null); setDraft(''); return; }
// //         const err = validateEntryName(name);
// //         const full = joinPath(pending.parentPath, name);
// //         const exists = files[full] !== undefined || isDir(full);
// //         if (err || exists) {
// //             notify('error', err || 'A file or folder with this name already exists.');
// //             if (fromBlur) { settledRef.current = true; setPending(null); setDraft(''); }
// //             return;
// //         }
// //         settledRef.current = true;
// //         if (pending.type === 'folder') {
// //             const placeholder = `${full}/.gitkeep`;
// //             writeSandpackFile(placeholder, '');
// //             onFileOpsNotify('add', placeholder);
// //             setExpanded((prev) => new Set(prev).add(full));
// //         } else {
// //             const content = getDefaultContent(full);
// //             writeSandpackFile(full, content);
// //             onFileOpsNotify('add', full);
// //             if (isSensitivePath(full)) onSensitiveFileDetected?.(full, content);
// //             onAddTab(full); onOpen(full);
// //         }
// //         setExpanded((prev) => new Set(prev).add(pending.parentPath));
// //         setPending(null); setDraft('');
// //     };

// //     const commitRename = (fromBlur = false) => {
// //         if (settledRef.current) return;
// //         if (!renamePath) return;
// //         const name = draft.trim();
// //         if (!name || name === splitParent(renamePath).name) { settledRef.current = true; setRenamePath(null); return; }
// //         const err = validateEntryName(name);
// //         if (err) {
// //             notify('error', err);
// //             if (fromBlur) { settledRef.current = true; setRenamePath(null); }
// //             return;
// //         }
// //         const next = joinPath(splitParent(renamePath).parent, name);
// //         const ok = moveEntry(renamePath, next);
// //         if (ok || fromBlur) { settledRef.current = true; setRenamePath(null); }
// //     };

// //     const deleteNode = (path: string) => {
// //         if (isDir(path)) {
// //             Object.keys(files).forEach((p) => {
// //                 if (p === path || p.startsWith(path + '/')) { deleteSandpackFile(p); onFileOpsNotify('remove', p); onRemoveTab(p); }
// //             });
// //         } else { deleteSandpackFile(path); onFileOpsNotify('remove', path); onRemoveTab(path); }
// //     };

// //     const duplicateFile = (path: string) => {
// //         const base = path.replace(/\.[^.]+$/, ''); const ext = path.slice(base.length);
// //         let copy = `${base}-copy${ext}`; let i = 1;
// //         while (files[copy] !== undefined) { i++; copy = `${base}-copy${i}${ext}`; }
// //         writeSandpackFile(copy, files[path]);
// //         onFileOpsNotify('add', copy); onAddTab(copy); onOpen(copy);
// //     };

// //     const handleDrop = (targetDir: string) => {
// //         const src = dragSrc;
// //         setDragSrc(null); setDropTarget(null);
// //         if (!src) return;
// //         const name = splitParent(src).name;
// //         const final = joinPath(targetDir, name);
// //         if (final === src) return;
// //         if (moveEntry(src, final)) setExpanded((prev) => new Set(prev).add(targetDir));
// //     };

// //     const renderInlineInput = (onCommit: (fromBlur: boolean) => void, onCancel: () => void, placeholder?: string) => (
// //         <input ref={inputRef} value={draft} onChange={(e) => setDraft(e.target.value)} placeholder={placeholder}
// //             onBlur={() => onCommit(true)} onClick={(e) => e.stopPropagation()}
// //             onKeyDown={(e) => {
// //                 if (e.key === 'Enter') onCommit(false);
// //                 if (e.key === 'Escape') { settledRef.current = true; onCancel(); }
// //             }}
// //             style={{ flex: 1, minWidth: 0, background: VS.editorBg, color: '#fff', border: `1px solid ${VS.accent}`, outline: 'none', fontSize: 12, padding: '2px 4px', borderRadius: 2 }} />
// //     );

// //     const renderRow = (node: FileNode, depth: number): React.ReactNode => {
// //         const isFolder = node.type === 'folder';
// //         const isOpen = expanded.has(node.path);
// //         const isActive = activeFile === node.path;
// //         const isRenaming = renamePath === node.path;
// //         const dropDir = isFolder ? node.path : splitParent(node.path).parent;
// //         const isDrop = dropTarget === node.path;
// //         const { Icon, color } = isFolder ? { Icon: Folder, color: '#94a3b8' } : getFileIcon(node.name);
// //         return (
// //             <React.Fragment key={node.path}>
// //                 <div
// //                     draggable={!readOnly && !isRenaming}
// //                     onDragStart={(e) => { e.dataTransfer.effectAllowed = 'move'; try { e.dataTransfer.setData('text/plain', node.path); } catch { } setDragSrc(node.path); }}
// //                     onDragEnd={() => { setDragSrc(null); setDropTarget(null); }}
// //                     onDragOver={(e) => { if (!dragSrc) return; e.preventDefault(); e.stopPropagation(); setDropTarget(isFolder ? node.path : dropDir); }}
// //                     onDragLeave={() => setDropTarget((t) => (t === node.path || t === dropDir ? null : t))}
// //                     onDrop={(e) => { e.preventDefault(); e.stopPropagation(); handleDrop(dropDir); }}
// //                     onClick={() => (isFolder ? toggleFolder(node.path) : onOpen(node.path))}
// //                     onContextMenu={(e) => { e.preventDefault(); if (!readOnly) setCtx({ x: e.clientX, y: e.clientY, node }); }}
// //                     title={node.path}
// //                     style={{
// //                         display: 'flex', alignItems: 'center', height: ROW_H, paddingLeft: 8 + depth * INDENT, paddingRight: 8,
// //                         background: isActive ? '#37373d' : isDrop ? VS.selection : 'transparent',
// //                         color: VS.text, fontSize: 12.5, cursor: 'pointer', userSelect: 'none', whiteSpace: 'nowrap', overflow: 'hidden',
// //                     }}
// //                     onMouseEnter={(e) => { if (!isActive && !isDrop) (e.currentTarget as HTMLDivElement).style.background = VS.hover; }}
// //                     onMouseLeave={(e) => { if (!isActive && !isDrop) (e.currentTarget as HTMLDivElement).style.background = 'transparent'; }}
// //                 >
// //                     {isFolder ? (<span style={{ width: 14, display: 'flex', alignItems: 'center' }}>{isOpen ? <ChevronDown size={12} /> : <ChevronRight size={12} />}</span>) : (<span style={{ width: 14 }} />)}
// //                     {isFolder && isOpen ? <FolderOpen size={14} color={color} style={{ marginRight: 6, flexShrink: 0 }} /> : <Icon size={14} color={color} style={{ marginRight: 6, flexShrink: 0 }} />}
// //                     {isRenaming ? renderInlineInput(commitRename, () => setRenamePath(null))
// //                         : (<span style={{ overflow: 'hidden', textOverflow: 'ellipsis' }}>{node.name}</span>)}
// //                 </div>
// //                 {isFolder && isOpen && pending?.parentPath === node.path && (
// //                     <div style={{ paddingLeft: 8 + (depth + 1) * INDENT, height: ROW_H, display: 'flex', alignItems: 'center' }}>
// //                         {renderInlineInput(commitCreate, () => setPending(null), pending.type === 'folder' ? 'folder name' : 'file name')}
// //                     </div>
// //                 )}
// //                 {isFolder && isOpen && node.children?.map((c) => renderRow(c, depth + 1))}
// //             </React.Fragment>
// //         );
// //     };

// //     const ctxItems = ctx ? [
// //         { label: 'New File…', icon: FilePlus, action: () => beginCreate('file', ctx.node.type === 'folder' ? ctx.node.path : splitParent(ctx.node.path).parent) },
// //         { label: 'New Folder…', icon: FolderPlus, action: () => beginCreate('folder', ctx.node.type === 'folder' ? ctx.node.path : splitParent(ctx.node.path).parent) },
// //         { label: 'Rename…', icon: Pencil, action: () => beginRename(ctx.node) },
// //         { label: 'Duplicate', icon: Copy, action: () => ctx.node.type === 'file' && duplicateFile(ctx.node.path), disabled: ctx.node.type !== 'file' },
// //         { label: 'Delete', icon: Trash2, action: () => { if (confirm(`Delete ${ctx.node.path}?`)) deleteNode(ctx.node.path); }, danger: true },
// //     ] : [];

// //     return (
// //         <div style={{ display: 'flex', flexDirection: 'column', height: '100%', background: VS.sidebarBg, color: VS.text, fontSize: 12 }}>
// //             <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', padding: '6px 10px', textTransform: 'uppercase', fontSize: 11, letterSpacing: '0.5px', color: '#bbbbbb' }}>
// //                 <span>Explorer</span>
// //                 {!readOnly && (
// //                     <div style={{ display: 'flex', gap: 4 }}>
// //                         <button title="New File" aria-label="New File" onClick={() => beginCreate('file', '/')} style={miniBtn}><FilePlus size={14} /></button>
// //                         <button title="New Folder" aria-label="New Folder" onClick={() => beginCreate('folder', '/')} style={miniBtn}><FolderPlus size={14} /></button>
// //                     </div>
// //                 )}
// //             </div>
// //             <div style={{ flex: 1, overflow: 'auto', background: dropTarget === '/' ? 'rgba(9,71,113,0.35)' : 'transparent' }}
// //                 onDragOver={(e) => { if (!dragSrc) return; e.preventDefault(); setDropTarget('/'); }}
// //                 onDragLeave={(e) => { if (e.currentTarget === e.target) setDropTarget((t) => (t === '/' ? null : t)); }}
// //                 onDrop={(e) => { e.preventDefault(); handleDrop('/'); }}>
// //                 {pending?.parentPath === '/' && (
// //                     <div style={{ paddingLeft: 8, height: ROW_H, display: 'flex', alignItems: 'center' }}>
// //                         {renderInlineInput(commitCreate, () => setPending(null), pending.type === 'folder' ? 'folder name' : 'file name')}
// //                     </div>
// //                 )}
// //                 {tree.map((n) => renderRow(n, 0))}
// //             </div>
// //             {ctx && createPortal(
// //                 <div style={{ position: 'fixed', top: Math.min(ctx.y, window.innerHeight - 190), left: Math.min(ctx.x, window.innerWidth - 200), zIndex: MAX_LAYER, background: '#252526', border: '1px solid #454545', borderRadius: 4, boxShadow: '0 4px 16px rgba(0,0,0,0.5)', minWidth: 180, padding: '4px 0' }} onClick={(e) => e.stopPropagation()}>
// //                     {ctxItems.map((item, i) => (
// //                         <div key={i} onClick={() => { if (!(item as any).disabled) { item.action(); setCtx(null); } }}
// //                             style={{ padding: '6px 12px', cursor: (item as any).disabled ? 'not-allowed' : 'pointer', color: (item as any).disabled ? '#5a5a5a' : ((item as any).danger ? '#f87171' : VS.text), display: 'flex', alignItems: 'center', gap: 8, fontSize: 12.5 }}
// //                             onMouseEnter={(e) => !(item as any).disabled && (e.currentTarget.style.background = VS.selection)}
// //                             onMouseLeave={(e) => (e.currentTarget.style.background = 'transparent')}>
// //                             <item.icon size={14} /> {item.label}
// //                         </div>
// //                     ))}
// //                 </div>, document.body)}
// //         </div>
// //     );
// // };
// // const miniBtn: React.CSSProperties = { background: 'transparent', border: 'none', color: VS.text, cursor: 'pointer', padding: 2, borderRadius: 3, display: 'flex', alignItems: 'center' };
// // function getDefaultContent(path: string): string {
// //     if (path.endsWith('.json')) return '{}\n';
// //     if (path.endsWith('.md')) return `# ${path.split('/').pop()}\n`;
// //     if (path.endsWith('.css')) return '/* styles */\n';
// //     if (path.endsWith('.html')) return '<!DOCTYPE html>\n<html>\n<head></head>\n<body></body>\n</html>\n';
// //     return '// new file\n';
// // }

// // // ════════════════════════════════════════════════════════════════════════════
// // // SEARCH VIEW
// // // ════════════════════════════════════════════════════════════════════════════
// // const SearchView: React.FC<{ onOpen: (p: string) => void }> = ({ onOpen }) => {
// //     const { sandpack } = useSandpack();
// //     const [q, setQ] = useState('');
// //     const results = useMemo(() => {
// //         if (!q.trim()) return [];
// //         const needle = q.toLowerCase();
// //         const out: Array<{ path: string; line: number; text: string }> = [];
// //         for (const [path, obj] of Object.entries(sandpack.files)) {
// //             if (typeof obj.code !== 'string' || obj.code.startsWith(BASE64_PREFIX)) continue;
// //             const lines = obj.code.split('\n');
// //             for (let i = 0; i < lines.length; i++) {
// //                 if (lines[i].toLowerCase().includes(needle)) out.push({ path: path.startsWith('/') ? path : '/' + path, line: i + 1, text: lines[i].trim().slice(0, 120) });
// //                 if (out.length >= 200) return out;
// //             }
// //         }
// //         return out;
// //     }, [q, sandpack.files]);
// //     return (
// //         <div style={{ display: 'flex', flexDirection: 'column', height: '100%', background: VS.sidebarBg }}>
// //             <div style={{ padding: '8px 10px', textTransform: 'uppercase', fontSize: 11, letterSpacing: '0.5px', color: '#bbbbbb', fontWeight: 600 }}>Search</div>
// //             <input value={q} onChange={(e) => setQ(e.target.value)} placeholder="Search files…" aria-label="Search files"
// //                 style={{ margin: '0 10px 8px', padding: '5px 8px', background: VS.editorBg, color: '#fff', border: `1px solid ${VS.borderStrong}`, outline: 'none', borderRadius: 3, fontSize: 12 }} />
// //             <div style={{ flex: 1, overflow: 'auto', fontSize: 12 }}>
// //                 {q && <div style={{ padding: '4px 10px', color: VS.textDim }}>{results.length}{results.length >= 200 ? '+' : ''} results</div>}
// //                 {results.map((r, i) => (
// //                     <div key={i} onClick={() => onOpen(r.path)}
// //                         style={{ padding: '4px 10px', cursor: 'pointer', color: VS.text }}
// //                         onMouseEnter={(e) => (e.currentTarget.style.background = VS.hover)}
// //                         onMouseLeave={(e) => (e.currentTarget.style.background = 'transparent')}>
// //                         <div style={{ fontSize: 11, color: VS.textDim }}>{r.path}:{r.line}</div>
// //                         <div style={{ fontSize: 12, whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>{r.text}</div>
// //                     </div>
// //                 ))}
// //             </div>
// //         </div>
// //     );
// // };

// // // ════════════════════════════════════════════════════════════════════════════
// // // SCM / RUN VIEWS
// // // ════════════════════════════════════════════════════════════════════════════
// // const SCMView: React.FC<{ onPush: () => void; isPushing: boolean }> = ({ onPush, isPushing }) => (
// //     <div style={{ display: 'flex', flexDirection: 'column', height: '100%', background: VS.sidebarBg, padding: 16 }}>
// //         <div style={{ textTransform: 'uppercase', fontSize: 11, letterSpacing: '0.5px', color: '#bbbbbb', fontWeight: 600, marginBottom: 12 }}>Source Control</div>
// //         <div style={{ color: VS.textDim, fontSize: 12, marginBottom: 16 }}>Commit & push your workspace to Daytona Cloud.</div>
// //         <button onClick={onPush} disabled={isPushing} style={{ padding: '8px 12px', background: VS.accent, color: '#fff', border: 'none', borderRadius: 3, cursor: isPushing ? 'wait' : 'pointer', fontWeight: 600, fontSize: 12, display: 'flex', alignItems: 'center', gap: 6, justifyContent: 'center' }}>
// //             {isPushing ? <Loader2 size={13} className="mlab-spin" /> : <CloudUpload size={13} />} {isPushing ? 'Pushing…' : 'Push to Cloud'}
// //         </button>
// //     </div>
// // );

// // const RunView: React.FC<{ onRun: () => void; onShowTerminal: () => void }> = ({ onRun, onShowTerminal }) => (
// //     <div style={{ display: 'flex', flexDirection: 'column', height: '100%', background: VS.sidebarBg, padding: 16 }}>
// //         <div style={{ textTransform: 'uppercase', fontSize: 11, letterSpacing: '0.5px', color: '#bbbbbb', fontWeight: 600, marginBottom: 12 }}>Run</div>
// //         <div style={{ color: VS.textDim, fontSize: 12, marginBottom: 16 }}>Execute your code or open the terminal to install dependencies.</div>
// //         <button onClick={onRun} style={{ padding: '8px 12px', background: '#94c73d', color: '#073f4e', border: 'none', borderRadius: 3, cursor: 'pointer', fontWeight: 800, fontSize: 12, display: 'flex', alignItems: 'center', gap: 6, justifyContent: 'center', marginBottom: 10 }}>
// //             <Play size={13} fill="#073f4e" /> Run Code
// //         </button>
// //         <button onClick={onShowTerminal} style={{ padding: '8px 12px', background: VS.borderStrong, color: '#fff', border: 'none', borderRadius: 3, cursor: 'pointer', fontWeight: 600, fontSize: 12, display: 'flex', alignItems: 'center', gap: 6, justifyContent: 'center' }}>
// //             <SquareTerminal size={13} /> Show Terminal
// //         </button>
// //     </div>
// // );

// // // ════════════════════════════════════════════════════════════════════════════
// // // EDITOR TABS + BREADCRUMBS
// // // ════════════════════════════════════════════════════════════════════════════
// // const EditorTabs: React.FC<{ open: string[]; active: string | null; onSelect: (p: string) => void; onClose: (p: string) => void; }> = ({ open, active, onSelect, onClose }) => {
// //     const activeRef = useRef<HTMLDivElement | null>(null);
// //     useEffect(() => { activeRef.current?.scrollIntoView?.({ block: 'nearest', inline: 'nearest' }); }, [active, open.length]);
// //     return (
// //         <div style={{ display: 'flex', background: VS.tabBg, borderBottom: `1px solid ${VS.editorBg}`, overflowX: 'auto', overflowY: 'hidden', flexShrink: 0, minHeight: 34, width: '100%', maxWidth: '100%' }}>
// //             {open.map((p) => {
// //                 const name = p.split('/').pop() || p;
// //                 const isActive = p === active;
// //                 const { Icon, color } = getFileIcon(name);
// //                 return (
// //                     <div key={p} ref={isActive ? activeRef : undefined} className="mlab-tab" title={p}
// //                         onClick={() => onSelect(p)}
// //                         onAuxClick={(e) => { if (e.button === 1) { e.preventDefault(); onClose(p); } }}
// //                         style={{ display: 'flex', alignItems: 'center', gap: 6, padding: '0 10px', height: 34, flexShrink: 0, background: isActive ? VS.tabActiveBg : VS.tabBg, color: isActive ? VS.textBright : VS.textDim, borderRight: `1px solid ${VS.editorBg}`, borderTop: `1px solid ${isActive ? VS.accent : 'transparent'}`, cursor: 'pointer', fontSize: 12.5, whiteSpace: 'nowrap' }}>
// //                         <Icon size={13} color={color} />
// //                         <span>{name}</span>
// //                         <button className="mlab-tab-close" onClick={(e) => { e.stopPropagation(); onClose(p); }} title="Close" aria-label={`Close ${name}`}
// //                             style={{ background: 'transparent', border: 'none', color: 'inherit', cursor: 'pointer', padding: 0, display: 'flex', opacity: isActive ? 1 : 0 }}>
// //                             <X size={13} />
// //                         </button>
// //                     </div>
// //                 );
// //             })}
// //         </div>
// //     );
// // };
// // const Breadcrumbs: React.FC<{ path: string | null }> = ({ path }) => {
// //     if (!path) return <div style={{ height: 22, background: VS.editorBg }} />;
// //     const parts = path.split('/').filter(Boolean);
// //     return (
// //         <div style={{ height: 22, display: 'flex', alignItems: 'center', padding: '0 12px', fontSize: 11.5, color: VS.textDim, background: VS.editorBg, borderBottom: `1px solid ${VS.tabBg}`, overflow: 'hidden', flexShrink: 0, width: '100%' }}>
// //             {parts.map((p, i) => (
// //                 <React.Fragment key={i}>
// //                     <span style={{ color: i === parts.length - 1 ? '#d4d4d4' : VS.textDim, whiteSpace: 'nowrap' }}>{p}</span>
// //                     {i < parts.length - 1 && <ChevronRight size={12} style={{ margin: '0 2px', flexShrink: 0 }} />}
// //                 </React.Fragment>
// //             ))}
// //         </div>
// //     );
// // };

// // // ════════════════════════════════════════════════════════════════════════════
// // // PREVIEW PANEL
// // // ════════════════════════════════════════════════════════════════════════════
// // type Device = 'fit' | 'mobile' | 'tablet' | 'desktop';
// // const DEVICES: Record<Exclude<Device, 'fit'>, { w: number; h: number; label: string; icon: any }> = {
// //     mobile: { w: 375, h: 667, label: 'Mobile', icon: Smartphone },
// //     tablet: { w: 768, h: 1024, label: 'Tablet', icon: Tablet },
// //     desktop: { w: 1280, h: 800, label: 'Desktop', icon: Monitor },
// // };
// // interface Rect { x: number; y: number; w: number; h: number; }
// // const FS_MIN_W = 320; const FS_MIN_H = 240;
// // const clampNum = (v: number, lo: number, hi: number) => Math.max(lo, Math.min(hi, v));

// // interface PreviewPanelProps {
// //     src?: string | null;
// //     srcDoc?: string;
// //     title?: string;
// //     reloadKey?: number;
// //     onRefresh?: () => void;
// //     onRun?: () => void;
// //     isRunning?: boolean;
// //     statusText?: string;
// //     onFullscreenChange?: (fs: boolean) => void;
// //     header?: React.ReactNode;
// // }
// // const PreviewPanel: React.FC<PreviewPanelProps> = ({ src, srcDoc, title = 'Preview', reloadKey = 0, onRefresh, onRun, isRunning, statusText, onFullscreenChange, header }) => {
// //     const [fullscreen, setFullscreen] = useState(false);
// //     const [device, setDevice] = useState<Device>('fit');
// //     const [rotated, setRotated] = useState(false);
// //     const [rect, setRect] = useState<Rect | null>(null);
// //     const [interacting, setInteracting] = useState(false);
// //     const [boxEl, setBoxEl] = useState<HTMLDivElement | null>(null);
// //     const [box, setBox] = useState({ w: 0, h: 0 });
// //     const areaRef = useRef<HTMLDivElement | null>(null);
// //     const interaction = useRef<null | { mode: 'move' | 'resize'; dir: string; sx: number; sy: number; r0: Rect; pointerId: number }>(null);

// //     useEffect(() => { onFullscreenChange?.(fullscreen); }, [fullscreen, onFullscreenChange]);

// //     useEffect(() => {
// //         if (!boxEl) return;
// //         const measure = () => setBox({ w: boxEl.clientWidth, h: boxEl.clientHeight });
// //         measure();
// //         const ro = new ResizeObserver(measure);
// //         ro.observe(boxEl);
// //         return () => ro.disconnect();
// //     }, [boxEl]);

// //     useLayoutEffect(() => {
// //         if (!fullscreen || rect || !areaRef.current) return;
// //         const aw = areaRef.current.clientWidth; const ah = areaRef.current.clientHeight;
// //         const w = Math.min(1100, Math.round(aw * 0.9)); const h = Math.min(780, Math.round(ah * 0.92));
// //         setRect({ x: Math.round((aw - w) / 2), y: Math.round((ah - h) / 2), w, h });
// //     }, [fullscreen, rect]);

// //     useEffect(() => {
// //         if (!fullscreen) return;
// //         const onResize = () => {
// //             const a = areaRef.current; if (!a) return;
// //             setRect((r) => {
// //                 if (!r) return r;
// //                 const w = Math.min(r.w, a.clientWidth); const h = Math.min(r.h, a.clientHeight);
// //                 return { w, h, x: clampNum(r.x, 0, Math.max(0, a.clientWidth - w)), y: clampNum(r.y, 0, Math.max(0, a.clientHeight - h)) };
// //             });
// //         };
// //         const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') setFullscreen(false); };
// //         window.addEventListener('resize', onResize); window.addEventListener('keydown', onKey);
// //         return () => { window.removeEventListener('resize', onResize); window.removeEventListener('keydown', onKey); };
// //     }, [fullscreen]);

// //     const begin = (mode: 'move' | 'resize', dir: string) => (e: React.PointerEvent<HTMLElement>) => {
// //         if (!rect) return;
// //         if (e.pointerType === 'mouse' && e.button !== 0) return;
// //         e.preventDefault(); e.stopPropagation();
// //         try { e.currentTarget.setPointerCapture(e.pointerId); } catch { }
// //         interaction.current = { mode, dir, sx: e.clientX, sy: e.clientY, r0: { ...rect }, pointerId: e.pointerId };
// //         setInteracting(true);
// //         document.body.style.userSelect = 'none';
// //     };
// //     const onMove = (e: React.PointerEvent<HTMLElement>) => {
// //         const it = interaction.current; const area = areaRef.current;
// //         if (!it || !area || e.pointerId !== it.pointerId) return;
// //         const bw = area.clientWidth; const bh = area.clientHeight;
// //         const dx = e.clientX - it.sx; const dy = e.clientY - it.sy;
// //         let { x, y, w, h } = it.r0;
// //         if (it.mode === 'move') {
// //             x = clampNum(x + dx, 0, Math.max(0, bw - w)); y = clampNum(y + dy, 0, Math.max(0, bh - h));
// //         } else {
// //             const d = it.dir;
// //             if (d.includes('e')) w = it.r0.w + dx;
// //             if (d.includes('s')) h = it.r0.h + dy;
// //             if (d.includes('w')) { w = it.r0.w - dx; x = it.r0.x + dx; }
// //             if (d.includes('n')) { h = it.r0.h - dy; y = it.r0.y + dy; }
// //             if (d.includes('e')) w = Math.min(w, bw - x);
// //             if (d.includes('s')) h = Math.min(h, bh - y);
// //             if (d.includes('w') && x < 0) { w += x; x = 0; }
// //             if (d.includes('n') && y < 0) { h += y; y = 0; }
// //             if (w < FS_MIN_W) { if (d.includes('w')) x -= (FS_MIN_W - w); w = FS_MIN_W; }
// //             if (h < FS_MIN_H) { if (d.includes('n')) y -= (FS_MIN_H - h); h = FS_MIN_H; }
// //         }
// //         setRect({ x, y, w, h });
// //     };
// //     const onEnd = (e: React.PointerEvent<HTMLElement>) => {
// //         const it = interaction.current; if (!it) return;
// //         try { e.currentTarget.releasePointerCapture(it.pointerId); } catch { }
// //         interaction.current = null; setInteracting(false);
// //         document.body.style.userSelect = '';
// //     };
// //     useEffect(() => () => { document.body.style.userSelect = ''; }, []);

// //     const cycleDevice = (k: Exclude<Device, 'fit'>) => { setDevice((d) => (d === k ? 'fit' : k)); setRotated(false); };

// //     const dims = device === 'fit' ? null : (rotated ? { w: DEVICES[device].h, h: DEVICES[device].w } : { w: DEVICES[device].w, h: DEVICES[device].h });
// //     const scale = dims && box.w > 0 && box.h > 0 ? Math.min(1, (box.w - 16) / dims.w, (box.h - 16) / dims.h) : 1;
// //     const sandboxAttr = srcDoc !== undefined && !src
// //         ? 'allow-scripts allow-modals allow-forms allow-popups'
// //         : 'allow-scripts allow-same-origin allow-modals allow-forms allow-popups';

// //     const iframeEl = (
// //         <iframe key={reloadKey} src={src || undefined} srcDoc={src ? undefined : srcDoc} title="Preview" sandbox={sandboxAttr}
// //             style={{ width: '100%', height: '100%', border: 'none', display: 'block', background: '#fff', pointerEvents: interacting ? 'none' : 'auto' }} />
// //     );

// //     const toolbar = (
// //         <div style={{ display: 'flex', alignItems: 'center', gap: 6, background: VS.editorBg, borderBottom: `1px solid ${VS.border}`, padding: '4px 8px', flexShrink: 0, height: 34, minWidth: 0, width: '100%', boxSizing: 'border-box', overflow: 'hidden' }}>
// //             <div onPointerDown={fullscreen ? begin('move', '') : undefined} onPointerMove={fullscreen ? onMove : undefined} onPointerUp={fullscreen ? onEnd : undefined} onPointerCancel={fullscreen ? onEnd : undefined}
// //                 style={{ flex: 1, minWidth: 0, height: '100%', display: 'flex', alignItems: 'center', gap: 8, cursor: fullscreen ? 'move' : 'default', touchAction: 'none' }}>
// //                 <span style={{ color: VS.text, fontSize: 12, fontWeight: 600, flexShrink: 0 }}>{title}</span>
// //                 {dims && <span style={{ color: VS.textDim, fontSize: 11, whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>{dims.w}×{dims.h}{scale < 1 ? ` · ${Math.round(scale * 100)}%` : ''}</span>}
// //             </div>
// //             {fullscreen && onRun && (
// //                 <button onClick={onRun} disabled={isRunning} title="Run Code (Ctrl+Enter)"
// //                     style={{ background: '#94c73d', border: 'none', color: '#073f4e', cursor: isRunning ? 'wait' : 'pointer', padding: '4px 10px', borderRadius: 3, fontSize: 11.5, fontWeight: 800, display: 'flex', alignItems: 'center', gap: 5, flexShrink: 0 }}>
// //                     {isRunning ? <Loader2 size={12} className="mlab-spin" /> : <Play size={12} fill="#073f4e" />}
// //                     {isRunning ? 'Running…' : 'Run'}
// //                 </button>
// //             )}
// //             {fullscreen && onRun && <div style={{ width: 1, height: 16, background: VS.borderStrong, margin: '0 4px', flexShrink: 0 }} />}
// //             {(Object.keys(DEVICES) as Array<Exclude<Device, 'fit'>>).map((k) => {
// //                 const D = DEVICES[k];
// //                 const on = device === k;
// //                 return (
// //                     <button key={k} title={`${D.label} (${D.w}×${D.h}) — click again to fit`} aria-label={D.label} aria-pressed={on} onClick={() => cycleDevice(k)}
// //                         style={{ background: on ? '#0e639c' : 'transparent', border: 'none', color: on ? '#fff' : VS.text, padding: 4, borderRadius: 3, cursor: 'pointer', display: 'flex', alignItems: 'center', flexShrink: 0 }}>
// //                         <D.icon size={14} />
// //                     </button>
// //                 );
// //             })}
// //             <div style={{ width: 1, height: 16, background: VS.borderStrong, margin: '0 4px', flexShrink: 0 }} />
// //             <button title="Rotate" aria-label="Rotate" disabled={device === 'fit'} onClick={() => setRotated((r) => !r)} style={{ ...tbBtn, opacity: device === 'fit' ? 0.4 : 1, cursor: device === 'fit' ? 'not-allowed' : 'pointer' }}><RotateCw size={14} /></button>
// //             <button title="Reload" aria-label="Reload" onClick={onRefresh} style={tbBtn}><RefreshCw size={14} /></button>
// //             <button title={fullscreen ? 'Exit fullscreen (Esc)' : 'Fullscreen preview'} aria-label="Toggle fullscreen preview" onClick={() => setFullscreen((v) => !v)} style={tbBtn}>
// //                 {fullscreen ? <Minimize2 size={14} /> : <Maximize2 size={14} />}
// //             </button>
// //         </div>
// //     );

// //     const iframeBox = (
// //         <div ref={setBoxEl} style={{ flex: 1, display: 'flex', alignItems: 'center', justifyContent: 'center', background: device === 'fit' ? '#fff' : '#111', overflow: 'hidden', minHeight: 0, minWidth: 0, position: 'relative' }}>
// //             {(src || srcDoc) ? (
// //                 dims ? (
// //                     <div style={{ width: dims.w * scale, height: dims.h * scale, flexShrink: 0, boxShadow: '0 0 0 1px #3c3c3c', overflow: 'hidden' }}>
// //                         <div style={{ width: dims.w, height: dims.h, transform: `scale(${scale})`, transformOrigin: '0 0' }}>{iframeEl}</div>
// //                     </div>
// //                 ) : (<div style={{ width: '100%', height: '100%' }}>{iframeEl}</div>)
// //             ) : isRunning ? (
// //                 <div style={{ color: '#e2e8f0', fontSize: 12.5, textAlign: 'center', padding: 16, margin: 'auto', background: VS.editorBg, width: '100%', height: '100%', display: 'flex', flexDirection: 'column', alignItems: 'center', justifyContent: 'center', gap: 10 }}>
// //                     <Loader2 size={28} className="mlab-spin" color="#94c73d" />
// //                     <div style={{ fontWeight: 600 }}>{statusText || 'Booting local runtime & dev server…'}</div>
// //                     <div style={{ color: VS.textDim, fontSize: 11.5 }}>Installing packages and starting preview server</div>
// //                 </div>
// //             ) : (
// //                 <div style={{ color: '#666', fontSize: 12, textAlign: 'center', padding: 16, margin: 'auto', background: VS.editorBg, width: '100%', height: '100%', display: 'flex', alignItems: 'center', justifyContent: 'center' }}>
// //                     <span>Preview not ready — press <b>Run Code</b>.</span>
// //                 </div>
// //             )}
// //         </div>
// //     );

// //     if (fullscreen) {
// //         const dirs = ['n', 's', 'e', 'w', 'ne', 'nw', 'se', 'sw'];
// //         return createPortal(
// //             <div style={{ position: 'fixed', inset: 0, zIndex: MAX_LAYER, background: 'rgba(0,0,0,0.55)', display: 'flex', flexDirection: 'column' }}>
// //                 {header && <div style={{ flexShrink: 0, background: VS.editorBg }}>{header}</div>}
// //                 <div ref={areaRef} style={{ flex: 1, position: 'relative', minHeight: 0, overflow: 'hidden' }}>
// //                     {rect && (
// //                         <div style={{ position: 'absolute', left: rect.x, top: rect.y, width: rect.w, height: rect.h, background: VS.editorBg, display: 'flex', flexDirection: 'column', border: `1px solid ${VS.borderStrong}`, boxShadow: '0 24px 64px rgba(0,0,0,0.6)', boxSizing: 'border-box' }}>
// //                             {toolbar}{iframeBox}
// //                             {dirs.map((dir) => (
// //                                 <div key={dir} onPointerDown={begin('resize', dir)} onPointerMove={onMove} onPointerUp={onEnd} onPointerCancel={onEnd} style={handleStyle(dir)} />
// //                             ))}
// //                         </div>
// //                     )}
// //                 </div>
// //             </div>,
// //             document.body
// //         );
// //     }
// //     return (
// //         <div style={{ display: 'flex', flexDirection: 'column', width: '100%', height: '100%', background: VS.editorBg, minHeight: 0, minWidth: 0, overflow: 'hidden' }}>
// //             {toolbar}{iframeBox}
// //         </div>
// //     );
// // };
// // const tbBtn: React.CSSProperties = { background: 'transparent', border: 'none', color: VS.text, padding: 4, borderRadius: 3, cursor: 'pointer', display: 'flex', alignItems: 'center', flexShrink: 0 };
// // function handleStyle(dir: string): React.CSSProperties {
// //     const edge = 8; const corner = 16;
// //     const isN = dir.includes('n'), isS = dir.includes('s'), isE = dir.includes('e'), isW = dir.includes('w');
// //     const isCorner = dir.length === 2;
// //     const cursor = ((isN && isW) || (isS && isE)) ? 'nwse-resize' : ((isN && isE) || (isS && isW)) ? 'nesw-resize' : (isN || isS) ? 'ns-resize' : 'ew-resize';
// //     const s: React.CSSProperties = { position: 'absolute', background: 'transparent', cursor, zIndex: isCorner ? 12 : 11, touchAction: 'none' };
// //     if (isCorner) {
// //         s.width = corner; s.height = corner;
// //         if (isN) s.top = -corner / 2; if (isS) s.bottom = -corner / 2;
// //         if (isW) s.left = -corner / 2; if (isE) s.right = -corner / 2;
// //     } else if (isN || isS) {
// //         s.height = edge; s.left = corner / 2; s.right = corner / 2;
// //         if (isN) s.top = -edge / 2; else s.bottom = -edge / 2;
// //     } else {
// //         s.width = edge; s.top = corner / 2; s.bottom = corner / 2;
// //         if (isW) s.left = -edge / 2; else s.right = -edge / 2;
// //     }
// //     return s;
// // }

// // // ════════════════════════════════════════════════════════════════════════════
// // // STATUS BAR
// // // ════════════════════════════════════════════════════════════════════════════
// // interface StatusBarProps {
// //     engine: ExecutionEngine;
// //     online: boolean;
// //     bootComplete?: boolean;
// //     loadingCloud?: boolean;
// //     saving?: boolean;
// //     saved?: boolean;
// //     dirty?: boolean;
// //     port?: number;
// //     branch?: string;
// //     files?: number;
// //     isTerminalOpen?: boolean;
// //     onToggleTerminal?: () => void;
// // }
// // const StatusBar: React.FC<StatusBarProps> = ({ engine, online, bootComplete = true, loadingCloud, saving, saved, dirty, port, branch = 'main', files, isTerminalOpen, onToggleTerminal }) => (
// //     <div style={{ height: 22, background: VS.statusBg, color: '#ffffff', display: 'flex', alignItems: 'center', fontSize: 11.5, padding: '0 10px', gap: 14, flexShrink: 0, width: '100%', boxSizing: 'border-box', overflow: 'hidden', whiteSpace: 'nowrap' }}>
// //         <span style={{ display: 'flex', alignItems: 'center', gap: 4, flexShrink: 0 }}><GitBranch size={12} /> {branch}</span>
// //         <span style={{ display: 'flex', alignItems: 'center', gap: 4, opacity: 0.9, flexShrink: 0 }}>
// //             {engine === 'daytona' ? <Cloud size={12} /> : <Cpu size={12} />}
// //             {engine === 'daytona' ? 'Daytona Cloud' : engine === 'webcontainer' ? 'WebContainer' : 'Local Sandbox'}
// //         </span>
// //         {files != null && <span style={{ opacity: 0.9, flexShrink: 0 }}>{files} files</span>}
// //         <div style={{ flex: 1, minWidth: 0 }} />
// //         {!bootComplete && <span style={{ display: 'flex', alignItems: 'center', gap: 4, flexShrink: 0 }}><Loader2 size={11} className="mlab-spin" /> Loading project…</span>}
// //         {bootComplete && loadingCloud && <span style={{ display: 'flex', alignItems: 'center', gap: 4, flexShrink: 0 }}><Loader2 size={11} className="mlab-spin" /> Loading saved files…</span>}
// //         {bootComplete && !loadingCloud && saving && <span style={{ display: 'flex', alignItems: 'center', gap: 4, flexShrink: 0 }}><Loader2 size={11} className="mlab-spin" /> Saving…</span>}
// //         {bootComplete && !loadingCloud && !saving && dirty && <span style={{ opacity: 0.9, flexShrink: 0 }}>Unsaved…</span>}
// //         {bootComplete && !loadingCloud && !saving && !dirty && saved && <span style={{ display: 'flex', alignItems: 'center', gap: 4, flexShrink: 0 }}><CheckCircle2 size={11} /> Saved</span>}
// //         <span style={{ display: 'flex', alignItems: 'center', gap: 4, flexShrink: 0 }}>{online ? <Wifi size={11} /> : <WifiOff size={11} />} {online ? 'Online' : 'Offline draft'}</span>
// //         {port != null && <span style={{ flexShrink: 0 }}>Port {port}</span>}
// //         <span style={{ flexShrink: 0 }}>UTF-8</span><span style={{ flexShrink: 0 }}>LF</span>
// //         {onToggleTerminal && (
// //             <button onClick={onToggleTerminal} style={{ background: 'rgba(255,255,255,0.14)', border: 'none', color: '#fff', cursor: 'pointer', display: 'flex', alignItems: 'center', gap: 4, flexShrink: 0, padding: '1px 7px', borderRadius: 3, fontWeight: 600 }} title="Toggle Terminal (Ctrl+`)">
// //                 <SquareTerminal size={12} /> {isTerminalOpen ? 'Hide Terminal' : 'Show Terminal'}
// //             </button>
// //         )}
// //     </div>
// // );

// // // ════════════════════════════════════════════════════════════════════════════
// // // COMMAND PALETTE
// // // ════════════════════════════════════════════════════════════════════════════
// // interface PaletteCmd { id: string; label: string; category?: string; shortcut?: string; run: () => void; }
// // const CommandPalette: React.FC<{ open: boolean; commands: PaletteCmd[]; onClose: () => void; }> = ({ open, commands, onClose }) => {
// //     const [q, setQ] = useState(''); const [idx, setIdx] = useState(0);
// //     const inputRef = useRef<HTMLInputElement>(null);
// //     const listRef = useRef<HTMLDivElement>(null);
// //     useEffect(() => { if (open) { setQ(''); setIdx(0); setTimeout(() => inputRef.current?.focus(), 20); } }, [open]);
// //     const filtered = useMemo(() => { const n = q.toLowerCase().trim(); if (!n) return commands; return commands.filter(c => c.label.toLowerCase().includes(n) || (c.category || '').toLowerCase().includes(n)); }, [q, commands]);
// //     useEffect(() => { (listRef.current?.children[idx] as HTMLElement | undefined)?.scrollIntoView?.({ block: 'nearest' }); }, [idx]);
// //     if (!open) return null;
// //     return createPortal(
// //         <div onClick={onClose} style={{ position: 'fixed', inset: 0, zIndex: MAX_LAYER, background: 'rgba(0,0,0,0.35)', display: 'flex', justifyContent: 'center', alignItems: 'flex-start', paddingTop: '10vh' }}>
// //             <div onClick={(e) => e.stopPropagation()} role="dialog" aria-label="Command palette" style={{ width: 'min(600px, 90vw)', background: VS.sidebarBg, border: '1px solid #454545', borderRadius: 4, boxShadow: '0 20px 60px rgba(0,0,0,0.6)', overflow: 'hidden' }}>
// //                 <input ref={inputRef} value={q} onChange={(e) => { setQ(e.target.value); setIdx(0); }} placeholder="Type a command…"
// //                     onKeyDown={(e) => {
// //                         if (e.key === 'Escape') onClose();
// //                         if (e.key === 'ArrowDown') { e.preventDefault(); setIdx(i => Math.min(filtered.length - 1, i + 1)); }
// //                         if (e.key === 'ArrowUp') { e.preventDefault(); setIdx(i => Math.max(0, i - 1)); }
// //                         if (e.key === 'Enter') { const c = filtered[idx]; if (c) { onClose(); c.run(); } }
// //                     }}
// //                     style={{ width: '100%', border: 'none', outline: 'none', background: VS.borderStrong, color: VS.textBright, fontSize: 14, padding: '10px 12px', boxSizing: 'border-box' }} />
// //                 <div ref={listRef} style={{ maxHeight: 320, overflow: 'auto' }}>
// //                     {filtered.length === 0 && <div style={{ padding: 16, color: '#858585', fontSize: 12 }}>No matching commands.</div>}
// //                     {filtered.map((c, i) => (
// //                         <div key={c.id} onMouseEnter={() => setIdx(i)} onClick={() => { onClose(); c.run(); }}
// //                             style={{ padding: '8px 12px', cursor: 'pointer', background: i === idx ? VS.selection : 'transparent', color: i === idx ? VS.textBright : VS.text, display: 'flex', justifyContent: 'space-between', fontSize: 13 }}>
// //                             <span>{c.category && <span style={{ color: '#858585', marginRight: 6 }}>{c.category}:</span>}{c.label}</span>
// //                             {c.shortcut && <span style={{ color: '#858585', fontSize: 11 }}>{c.shortcut}</span>}
// //                         </div>
// //                     ))}
// //                 </div>
// //             </div>
// //         </div>,
// //         document.body
// //     );
// // };

// // // ════════════════════════════════════════════════════════════════════════════
// // // MENUBAR
// // // ════════════════════════════════════════════════════════════════════════════
// // interface MenuItem { label: string; shortcut?: string; onClick: () => void; disabled?: boolean; }
// // interface MenuDef { label: string; items: MenuItem[]; }
// // const Menubar: React.FC<{ menus: MenuDef[]; onCommandPalette: () => void; rightSlot?: React.ReactNode; }> = ({ menus, onCommandPalette, rightSlot }) => {
// //     const [openIdx, setOpenIdx] = useState<number | null>(null);
// //     useEffect(() => {
// //         if (openIdx === null) return;
// //         const close = () => setOpenIdx(null);
// //         const esc = (e: KeyboardEvent) => { if (e.key === 'Escape') close(); };
// //         window.addEventListener('click', close); window.addEventListener('keydown', esc);
// //         return () => { window.removeEventListener('click', close); window.removeEventListener('keydown', esc); };
// //     }, [openIdx]);
// //     return (
// //         <div style={{ display: 'flex', alignItems: 'center', background: VS.menubarBg, color: VS.text, padding: '0 8px', height: 30, borderBottom: `1px solid ${VS.editorBg}`, flexShrink: 0, fontSize: 12.5, width: '100%', boxSizing: 'border-box', position: 'relative', zIndex: 50 }}>
// //             <div style={{ display: 'flex', alignItems: 'center', gap: 2, position: 'relative', flexShrink: 0 }}>
// //                 {menus.map((m, i) => (
// //                     <div key={m.label} style={{ position: 'relative' }}>
// //                         <button onClick={(e) => { e.stopPropagation(); setOpenIdx(openIdx === i ? null : i); }}
// //                             onMouseEnter={() => { if (openIdx !== null) setOpenIdx(i); }}
// //                             style={{ background: openIdx === i ? VS.selection : 'transparent', border: 'none', color: VS.text, padding: '4px 8px', cursor: 'pointer', fontSize: 12.5, borderRadius: 3 }}>
// //                             {m.label}
// //                         </button>
// //                         {openIdx === i && (
// //                             <div style={{ position: 'absolute', top: '100%', left: 0, marginTop: 2, background: VS.sidebarBg, border: `1px solid ${VS.borderStrong}`, borderRadius: 4, minWidth: 240, boxShadow: '0 6px 24px rgba(0,0,0,0.5)', zIndex: 100, padding: '4px 0' }}>
// //                                 {m.items.map((it, j) => (
// //                                     <div key={j} onClick={() => { if (!it.disabled) { setOpenIdx(null); it.onClick(); } }}
// //                                         style={{ padding: '6px 16px', cursor: it.disabled ? 'not-allowed' : 'pointer', color: it.disabled ? '#5a5a5a' : VS.text, display: 'flex', justifyContent: 'space-between', gap: 24, whiteSpace: 'nowrap' }}
// //                                         onMouseEnter={(e) => !it.disabled && (e.currentTarget.style.background = VS.selection)}
// //                                         onMouseLeave={(e) => (e.currentTarget.style.background = 'transparent')}>
// //                                         <span>{it.label}</span>{it.shortcut && <span style={{ color: '#858585', fontSize: 11 }}>{it.shortcut}</span>}
// //                                     </div>
// //                                 ))}
// //                             </div>
// //                         )}
// //                     </div>
// //                 ))}
// //             </div>
// //             <div style={{ flex: 1, display: 'flex', justifyContent: 'center', minWidth: 0, padding: '0 16px' }}>
// //                 <button onClick={onCommandPalette}
// //                     style={{ background: 'rgba(255,255,255,0.1)', border: '1px solid rgba(255,255,255,0.15)', color: VS.text, padding: '3px 12px', fontSize: 11.5, borderRadius: 12, cursor: 'pointer', display: 'flex', alignItems: 'center', gap: 6, width: '100%', maxWidth: 400, justifyContent: 'center', minWidth: 0 }}>
// //                     <Search size={11} style={{ flexShrink: 0 }} />
// //                     <span style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>Search commands (Ctrl+Shift+P)</span>
// //                 </button>
// //             </div>
// //             <div style={{ display: 'flex', gap: 6, alignItems: 'center', flexShrink: 0 }}>
// //                 {rightSlot}
// //             </div>
// //         </div>
// //     );
// // };

// // // ════════════════════════════════════════════════════════════════════════════
// // // KEYBOARD SHORTCUTS HOOK
// // // ════════════════════════════════════════════════════════════════════════════
// // interface ShortcutHandlers { onSave?: () => void; onRun?: () => void; onPush?: () => void; onPalette?: () => void; onToggleTerminal?: () => void; onToggleSidebar?: () => void; }
// // function useKeyboardShortcuts(targetRef: React.RefObject<HTMLElement>, handlers: ShortcutHandlers) {
// //     const h = useRef(handlers); h.current = handlers;
// //     useEffect(() => {
// //         const el = targetRef.current; if (!el) return;
// //         const onKey = (e: KeyboardEvent) => {
// //             const mod = e.ctrlKey || e.metaKey;
// //             if (!mod) return;
// //             const k = e.key.toLowerCase();
// //             let fn: (() => void) | undefined;
// //             if (k === 's' && !e.shiftKey) fn = h.current.onSave;
// //             else if (e.key === 'Enter') fn = h.current.onRun;
// //             else if (k === 'p' && e.shiftKey) fn = h.current.onPalette;
// //             else if (k === 'g' && e.shiftKey) fn = h.current.onPush;
// //             else if (e.key === '`') fn = h.current.onToggleTerminal;
// //             else if (k === 'b' && !e.shiftKey) fn = h.current.onToggleSidebar;
// //             if (fn) { e.preventDefault(); e.stopPropagation(); fn(); }
// //         };
// //         el.addEventListener('keydown', onKey, true);
// //         return () => el.removeEventListener('keydown', onKey, true);
// //     }, [targetRef]);
// // }

// // // ════════════════════════════════════════════════════════════════════════════
// // // ACTIVE FILE & PACKAGE INSTALL BRIDGE
// // // ════════════════════════════════════════════════════════════════════════════
// // const ActiveFileSync: React.FC<{
// //     path: string | null;
// //     installPkgRef: React.MutableRefObject<((pkgName: string) => void) | null>;
// // }> = ({ path, installPkgRef }) => {
// //     const { sandpack } = useSandpack();
// //     const spRef = useRef(sandpack); spRef.current = sandpack;

// //     useEffect(() => {
// //         const sp = spRef.current;
// //         if (path && sp.files[path] && sp.activeFile !== path) sp.setActiveFile?.(path);
// //     }, [path, sandpack.files, sandpack.activeFile]);

// //     useEffect(() => {
// //         installPkgRef.current = (rawPkg: string) => {
// //             const sp = spRef.current;
// //             const cleanPkg = rawPkg.trim().split(/\s+/)[0];
// //             if (!cleanPkg) return;
// //             const pkgPath = '/package.json';
// //             const rawJson = sp.files[pkgPath]?.code || JSON.stringify({ name: 'mlab-workspace-project', type: 'module', dependencies: {} }, null, 2);
// //             try {
// //                 const parsed = JSON.parse(rawJson);
// //                 parsed.dependencies = parsed.dependencies || {};
// //                 const atIdx = cleanPkg.lastIndexOf('@');
// //                 const pkgName = atIdx > 0 ? cleanPkg.slice(0, atIdx) : cleanPkg;
// //                 const pkgVer = atIdx > 0 ? cleanPkg.slice(atIdx + 1) : '*';
// //                 parsed.dependencies[pkgName] = pkgVer;
// //                 const updated = JSON.stringify(parsed, null, 2);
// //                 if (sp.addFile) sp.addFile(pkgPath, updated);
// //                 else sp.updateFile(pkgPath, updated);
// //             } catch {
// //                 /* ignore malformed package.json */
// //             }
// //         };
// //         return () => { installPkgRef.current = null; };
// //     }, [installPkgRef]);

// //     return null;
// // };

// // // ════════════════════════════════════════════════════════════════════════════
// // // WEBCONTAINER SYNC BRIDGE
// // // ════════════════════════════════════════════════════════════════════════════
// // const WebContainerSyncBridge: React.FC<{ wcInstance: WebContainer | null; blockId: string; readOnly: boolean; canonicalKeysRef: React.MutableRefObject<Set<string>>; onSensitiveFileDetected?: (path: string, content: string) => void; }> = ({ wcInstance, blockId, readOnly, canonicalKeysRef, onSensitiveFileDetected }) => {
// //     const { sandpack } = useSandpack();
// //     const spRef = useRef(sandpack); spRef.current = sandpack;
// //     const sensitiveRef = useRef(onSensitiveFileDetected); sensitiveRef.current = onSensitiveFileDetected;
// //     const lastCodeRef = useRef<Record<string, string>>({});
// //     const writingCount = useRef(0);
// //     if (Object.keys(lastCodeRef.current).length === 0) Object.entries(sandpack.files).forEach(([p, f]) => { lastCodeRef.current[p] = f.code; });

// //     // sandpack → WebContainer
// //     useEffect(() => {
// //         if (!wcInstance || readOnly) return;
// //         const tid = setTimeout(() => {
// //             const WORK_DIR = `/${blockId}`;
// //             const beginWrite = () => { writingCount.current++; };
// //             const endWrite = () => { writingCount.current = Math.max(0, writingCount.current - 1); };
// //             Object.entries(sandpack.files).forEach(([path, fileObj]) => {
// //                 const code = fileObj.code;
// //                 if (code !== undefined && lastCodeRef.current[path] !== code) {
// //                     lastCodeRef.current[path] = code;
// //                     let outCode: string | Uint8Array = code;
// //                     if (typeof code === 'string') {
// //                         if (code.startsWith(BASE64_PREFIX)) outCode = decodeBase64ToBytes(code.substring(BASE64_PREFIX.length));
// //                         else outCode = makeWellFormed(code);
// //                     }
// //                     const full = `${WORK_DIR}${path.startsWith('/') ? path : `/${path}`}`;
// //                     const rel = path.split('/').filter(Boolean);
// //                     beginWrite();
// //                     if (rel.length > 1) {
// //                         wcInstance.fs.mkdir(`${WORK_DIR}/` + rel.slice(0, -1).join('/'), { recursive: true })
// //                             .then(() => wcInstance.fs.writeFile(full, outCode))
// //                             .catch(() => wcInstance.fs.writeFile(full, outCode).catch(() => { }))
// //                             .finally(endWrite);
// //                     } else wcInstance.fs.writeFile(full, outCode).catch(() => { }).finally(endWrite);
// //                 }
// //             });
// //             Object.keys(lastCodeRef.current).forEach((path) => {
// //                 if (sandpack.files[path] === undefined) {
// //                     delete lastCodeRef.current[path];
// //                     const full = `${WORK_DIR}${path.startsWith('/') ? path : `/${path}`}`;
// //                     wcInstance.fs.rm(full, { force: true }).catch(() => { });
// //                 }
// //             });
// //         }, 500);
// //         return () => clearTimeout(tid);
// //     }, [sandpack.files, wcInstance, blockId, readOnly]);

// //     // WebContainer → sandpack (npm install, generated files, etc.)
// //     useEffect(() => {
// //         if (!wcInstance || readOnly) return;
// //         let mounted = true; let inFlight = false; let intervalId: any = null; let debounce: any = null; let watcher: any = null;
// //         const walk = async (dir: string, rel: string, acc: Record<string, string>, seen: Set<string>) => {
// //             let entries: any[]; try { entries = await wcInstance.fs.readdir(dir, { withFileTypes: true } as any); } catch { return; }
// //             for (const e of entries) {
// //                 const name = typeof e === 'string' ? e : e.name;
// //                 const isDir = typeof e === 'string' ? false : e.isDirectory?.();
// //                 const rp = `${rel}/${name}`;
// //                 if (shouldIgnorePath(rp)) continue;
// //                 seen.add(rp);
// //                 if (isDir) await walk(`${dir}/${name}`, rp, acc, seen);
// //                 else {
// //                     const isBin = BINARY_EXTS.some(x => name.toLowerCase().endsWith(x));
// //                     try {
// //                         if (isBin) {
// //                             const buf = await wcInstance.fs.readFile(`${dir}/${name}`);
// //                             const cs = 0x8000; const chunks: string[] = [];
// //                             for (let i = 0; i < buf.length; i += cs) chunks.push(String.fromCharCode.apply(null, Array.from(buf.subarray(i, i + cs))));
// //                             acc[rp] = `${BASE64_PREFIX}${btoa(chunks.join(''))}`;
// //                         } else acc[rp] = await wcInstance.fs.readFile(`${dir}/${name}`, 'utf-8');
// //                     } catch { }
// //                 }
// //             }
// //         };
// //         const sync = async () => {
// //             if (writingCount.current > 0 || inFlight || !mounted) return;
// //             inFlight = true;
// //             try {
// //                 const sp = spRef.current;
// //                 const disk: Record<string, string> = {}; const seen = new Set<string>();
// //                 await walk(`/${blockId}`, '', disk, seen);
// //                 for (const [rp, c] of Object.entries(disk)) {
// //                     if (!mounted) break;
// //                     const cur = sp.files[rp]?.code;
// //                     if (c !== cur && c !== lastCodeRef.current[rp]) {
// //                         lastCodeRef.current[rp] = c; canonicalKeysRef.current.add(rp);
// //                         if (isSensitivePath(rp)) sensitiveRef.current?.(rp, c);
// //                         if (sp.files[rp] !== undefined) sp.updateFile(rp, c);
// //                         else sp.addFile?.(rp, c);
// //                     }
// //                 }
// //                 for (const spPath of Object.keys(sp.files)) {
// //                     const cp = spPath.startsWith('/') ? spPath : `/${spPath}`;
// //                     if (!seen.has(cp) && !shouldIgnorePath(cp)) {
// //                         delete lastCodeRef.current[cp]; canonicalKeysRef.current.delete(cp);
// //                         sp.deleteFile?.(cp);
// //                     }
// //                 }
// //             } catch { }
// //             inFlight = false;
// //         };
// //         const setup = async () => {
// //             try {
// //                 const w = (wcInstance.fs as any).watch?.(`/${blockId}`, { recursive: true }, () => { if (debounce) clearTimeout(debounce); debounce = setTimeout(sync, 400); });
// //                 if (w && typeof w.close === 'function') watcher = w;
// //                 else throw new Error('no watch');
// //             } catch { intervalId = setInterval(sync, 2500); }
// //         };
// //         setup();
// //         return () => { mounted = false; if (intervalId) clearInterval(intervalId); if (debounce) clearTimeout(debounce); if (watcher?.close) try { watcher.close(); } catch { } };
// //     }, [wcInstance, blockId, canonicalKeysRef, readOnly]);
// //     return null;
// // };

// // // ════════════════════════════════════════════════════════════════════════════
// // // STATE HARVESTER
// // // ════════════════════════════════════════════════════════════════════════════
// // const StateHarvester: React.FC<{
// //     readOnly: boolean;
// //     onChange: (a: { snapshot: string; dependencies: Record<string, string>; immediate: boolean }) => void;
// //     onLiveFiles?: (f: Record<string, string>) => void;
// //     envConsentRef: React.MutableRefObject<Record<string, 'saved' | 'local'>>;
// // }> = ({ readOnly, onChange, onLiveFiles, envConsentRef }) => {
// //     const { sandpack } = useSandpack();
// //     const spRef = useRef(sandpack); spRef.current = sandpack;
// //     const onChangeRef = useRef(onChange); onChangeRef.current = onChange;
// //     const onLiveRef = useRef(onLiveFiles); onLiveRef.current = onLiveFiles;
// //     const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
// //     const baselineRef = useRef<Record<string, string> | null>(null);
// //     const touchedRef = useRef(false);

// //     const collect = useCallback((): Record<string, string> => {
// //         const cur: Record<string, string> = {};
// //         for (const [p, f] of Object.entries(spRef.current.files)) {
// //             const cp = p.startsWith('/') ? p : `/${p}`;
// //             if (f && !f.hidden && typeof f.code === 'string') cur[cp] = f.code;
// //         }
// //         return cur;
// //     }, []);

// //     const harvest = useCallback(() => {
// //         const cur = collect();
// //         onLiveRef.current?.(cur);
// //         let deps = {}; try { if (cur['/package.json']) deps = JSON.parse(cur['/package.json']).dependencies || {}; } catch { }
// //         const snapshot = createSafeSnapshot(cur, envConsentRef.current);
// //         onChangeRef.current({ snapshot, dependencies: deps, immediate: false });
// //     }, [collect, envConsentRef]);

// //     useEffect(() => {
// //         if (readOnly) return;
// //         const cur = collect();
// //         if (baselineRef.current === null) { baselineRef.current = cur; return; }
// //         if (!touchedRef.current) {
// //             const base = baselineRef.current;
// //             const keys = new Set([...Object.keys(base), ...Object.keys(cur)]);
// //             let same = true;
// //             for (const k of keys) { if (base[k] !== cur[k]) { same = false; break; } }
// //             if (same) return;
// //             touchedRef.current = true;
// //         }
// //         if (timer.current) clearTimeout(timer.current);
// //         timer.current = setTimeout(harvest, 250);
// //         return () => { if (timer.current) clearTimeout(timer.current); };
// //     }, [sandpack.files, readOnly, collect, harvest]);

// //     return null;
// // };

// // let globalNpmMutex: Promise<void> = Promise.resolve();

// // const yieldToMain = () =>
// //     new Promise<void>((resolve) => {
// //         if (typeof requestAnimationFrame !== 'undefined') {
// //             requestAnimationFrame(() => setTimeout(resolve, 0));
// //         } else {
// //             setTimeout(resolve, 0);
// //         }
// //     });

// // // ════════════════════════════════════════════════════════════════════════════
// // // MAIN COMPONENT
// // // ════════════════════════════════════════════════════════════════════════════
// // export const CodeSandboxPlayer: React.FC<CodeSandboxPlayerProps> = ({
// //     block, learnerAns, onChange, readOnly = false, portalTarget, submissionId, height = 750,
// // }) => {
// //     const toast = useToast();
// //     const [isMaximized, setIsMaximized] = useState(false);
// //     const [previewFullscreen, setPreviewFullscreen] = useState(false);
// //     const [pendingZipFile, setPendingZipFile] = useState<Blob | null>(null);
// //     const [importingStatus, setImportingStatus] = useState<string | null>(null);
// //     const onChangeRef = useRef(onChange);
// //     const blockRef = useRef(block); blockRef.current = block;

// //     const [showGithubModal, setShowGithubModal] = useState(false);
// //     const [githubUrl, setGithubUrl] = useState('');
// //     const [isFetchingGithub, setIsFetchingGithub] = useState(false);

// //     const [isOnline, setIsOnline] = useState<boolean>(() => (typeof navigator !== 'undefined' ? navigator.onLine : true));
// //     const [isPushingDaytona, setIsPushingDaytona] = useState(false);
// //     const [queuedDaytonaPush, setQueuedDaytonaPush] = useState(false);
// //     const [cloudPreview, setCloudPreview] = useState<{ url: string; token?: string } | null>(null);
// //     const [localHtmlSrcDoc, setLocalHtmlSrcDoc] = useState<string>('');
// //     const [forceDaytonaFallback, setForceDaytonaFallback] = useState(false);
// //     const [loadingCloudSnapshot, setLoadingCloudSnapshot] = useState(false);

// //     // Shell state
// //     const [activeView, setActiveView] = useState<ActivityView>('explorer');
// //     const [openTabs, setOpenTabs] = useState<string[]>([]);
// //     const [activeTab, setActiveTab] = useState<string | null>(null);
// //     const openTabsRef = useRef<string[]>([]); openTabsRef.current = openTabs;
// //     const [cmdOpen, setCmdOpen] = useState(false);
// //     const [saving, setSaving] = useState(false);
// //     const [justSaved, setJustSaved] = useState(false);
// //     const [dirty, setDirty] = useState(false);
// //     const [isTerminalOpen, setIsTerminalOpen] = useState(true);

// //     const [pendingEnvQueue, setPendingEnvQueue] = useState<Array<{ path: string; content: string }>>([]);
// //     const envConsentRef = useRef<Record<string, 'saved' | 'local'>>({});
// //     const installPkgRef = useRef<((pkgName: string) => void) | null>(null);
// //     const hasLocalEditsRef = useRef<boolean>(false);
// //     const hydratedStoragePathRef = useRef<string>('');
// //     const previewUrlRef = useRef('');

// //     useEffect(() => { onChangeRef.current = onChange; }, [onChange]);
// //     const safeBlockId = useMemo(() => sanitizeBlockId(block?.id), [block?.id]);
// //     const resolvedSubmissionId = useMemo(() => {
// //         if (submissionId) return submissionId;
// //         if (typeof window === 'undefined') return '';
// //         return new URLSearchParams(window.location.search).get('submissionId') || '';
// //     }, [submissionId]);

// //     const assignedPort = useMemo(() => {
// //         let h = 0; const s = safeBlockId;
// //         for (let i = 0; i < s.length; i++) h = s.charCodeAt(i) + ((h << 5) - h);
// //         return 5000 + (Math.abs(h) % 1000);
// //     }, [safeBlockId]);

// //     const starterKey = useMemo(() => {
// //         const f = block?.initialFiles || {};
// //         const keys = Object.keys(f);
// //         const total = keys.reduce((n, k) => n + (f[k]?.length || 0), 0);
// //         return `${keys.length}:${total}`;
// //     }, [block?.initialFiles]);

// //     const notify = useCallback((type: 'error' | 'info', message: string) => {
// //         (toast as any)?.[type]?.(message);
// //     }, [toast]);

// //     const queueEnvConsent = useCallback((path: string, content: string) => {
// //         const cp = path.startsWith('/') ? path : `/${path}`;
// //         if (!isSensitivePath(cp)) return;
// //         if (envConsentRef.current[cp]) return;
// //         let stored: 'saved' | 'local' | null = null;
// //         try { stored = localStorage.getItem(envConsentKey(safeBlockId, cp)) as 'saved' | 'local' | null; } catch { }
// //         if (stored === 'saved' || stored === 'local') { envConsentRef.current[cp] = stored; return; }
// //         setPendingEnvQueue(prev => prev.some(i => i.path === cp) ? prev : [...prev, { path: cp, content }]);
// //     }, [safeBlockId]);

// //     const resolveEnvConsent = useCallback((choice: 'saved' | 'local') => {
// //         if (pendingEnvQueue.length === 0) return;
// //         const { path, content } = pendingEnvQueue[0];
// //         envConsentRef.current[path] = choice;
// //         try {
// //             localStorage.setItem(envConsentKey(safeBlockId, path), choice);
// //             if (choice === 'local') localStorage.setItem(envContentKey(safeBlockId, path), content);
// //             else localStorage.removeItem(envContentKey(safeBlockId, path));
// //         } catch { }
// //         setPendingEnvQueue(prev => prev.slice(1));
// //         flushSaveRef.current(true);
// //     }, [pendingEnvQueue, safeBlockId]);

// //     const initialBootData = useMemo(() => {
// //         const parsedFiles = parseAndRepairLearnerSnapshot(learnerAns?.snapshot || learnerAns, block?.template);
// //         const hasInlineSnapshot = Boolean(parsedFiles && Object.keys(parsedFiles).length > 0 && !learnerAns?.storagePath);
// //         const raw = hasInlineSnapshot ? parsedFiles! : { ...(block?.initialFiles || {}) };
// //         const filesToLoad = sanitizeProjectFiles(raw);
// //         const localEnv = loadLocalOnlyEnvFiles(safeBlockId);
// //         Object.entries(localEnv).forEach(([p, c]) => { filesToLoad[p] = c; envConsentRef.current[p] = 'local'; });
// //         const tpl = getEffectiveTemplate(filesToLoad, block?.template);
// //         return {
// //             files: processProjectData(filesToLoad, assignedPort, tpl, safeBlockId),
// //             template: tpl,
// //             hasSnapshot: hasInlineSnapshot,
// //         };
// //         // eslint-disable-next-line react-hooks/exhaustive-deps
// //     }, [safeBlockId]);

// //     const [lockedFiles, setLockedFiles] = useState(() => initialBootData.files);
// //     const lockedFilesRef = useRef(lockedFiles);
// //     useEffect(() => { lockedFilesRef.current = lockedFiles; }, [lockedFiles]);

// //     const [bootComplete, setBootComplete] = useState<boolean>(() => {
// //         if (learnerAns?.storagePath) return false;
// //         const hasInlineStarter = Boolean(block?.initialFiles && Object.keys(block.initialFiles).length > 0);
// //         if (block?.initialFilesStoragePath && !hasInlineStarter && !initialBootData.hasSnapshot) return false;
// //         return true;
// //     });

// //     const [template, setTemplate] = useState<any>(() => initialBootData.template);
// //     const latestFrontendFilesRef = useRef<Record<string, string>>(initialBootData.files);
// //     const hadInitialSnapshotRef = useRef<boolean>(initialBootData.hasSnapshot);
// //     const [runId, setRunId] = useState(Date.now().toString());

// //     const executionEngine: ExecutionEngine = useMemo(() => {
// //         const rawTpl = String(block?.template || template || '').toLowerCase();
// //         if (forceDaytonaFallback) return 'daytona';
// //         if (['node', 'python', 'sql'].includes(rawTpl)) return 'daytona';
// //         const isReact = rawTpl.includes('react') || Object.keys(lockedFiles).some(p => /\.(jsx|tsx)$/i.test(p));
// //         if (isReact) return (typeof window !== 'undefined' && Boolean((window as any).crossOriginIsolated)) ? 'webcontainer' : 'daytona';
// //         return 'local-browser';
// //     }, [block?.template, template, lockedFiles, forceDaytonaFallback]);

// //     const canonicalKeysRef = useRef<Set<string>>(new Set(Object.keys(initialBootData.files).map(p => p.startsWith('/') ? p : '/' + p)));

// //     const saveDebounceRef = useRef<ReturnType<typeof setTimeout> | null>(null);
// //     const lastSavedSnapshotRef = useRef<string>(
// //         initialBootData.hasSnapshot ? createSafeSnapshot(initialBootData.files, envConsentRef.current) : ''
// //     );
// //     const warnedDroppedFilesRef = useRef<Set<string>>(new Set());

// //     // 1. Recover unflushed offline draft from IndexedDB once on mount
// //     useEffect(() => {
// //         let mounted = true;
// //         loadOfflineDraft(`web_sandbox_${safeBlockId}`).then((cached) => {
// //             if (!mounted || !cached || !cached.dirty || !cached.files || Object.keys(cached.files).length === 0) return;
// //             const remoteMs = learnerAns?.lastSavedAt ? new Date(learnerAns.lastSavedAt).getTime() : 0;
// //             const localMs = cached.updatedAt ? new Date(cached.updatedAt).getTime() : 0;
// //             if (localMs > remoteMs && !hasLocalEditsRef.current) {
// //                 const sanitized = sanitizeProjectFiles(cached.files);
// //                 const tpl = getEffectiveTemplate(sanitized, block?.template);
// //                 const processed = processProjectData(sanitized, assignedPort, tpl, safeBlockId);
// //                 setLockedFiles(processed);
// //                 setTemplate(resolveSandpackTemplate(tpl));
// //                 latestFrontendFilesRef.current = processed;
// //                 canonicalKeysRef.current = new Set(Object.keys(processed).map(p => p.startsWith('/') ? p : '/' + p));
// //                 hadInitialSnapshotRef.current = true;
// //                 hasLocalEditsRef.current = true;
// //                 setOpenTabs([]);
// //                 setActiveTab(null);
// //                 setRunId(Date.now().toString());
// //                 setBootComplete(true);
// //                 setLoadingCloudSnapshot(false);
// //                 setTimeout(() => flushSaveRef.current(true), 500);
// //             }
// //         });
// //         return () => { mounted = false; };
// //         // eslint-disable-next-line react-hooks/exhaustive-deps
// //     }, [safeBlockId]);

// //     // 2. Hydrate from learnerAns.storagePath / inline learnerAns.snapshot / starter code
// //     useEffect(() => {
// //         let cancelled = false;

// //         const loadProject = async () => {
// //             try {
// //                 if (hasLocalEditsRef.current) return;

// //                 const blk = blockRef.current;
// //                 const learnerStoragePath = learnerAns?.storagePath || '';
// //                 const needsStorageFetch = Boolean(learnerStoragePath && hydratedStoragePathRef.current !== learnerStoragePath);

// //                 if (hadInitialSnapshotRef.current && !needsStorageFetch) return;

// //                 setLoadingCloudSnapshot(true);

// //                 let rawFilesToLoad: Record<string, string> = {};
// //                 let isLearnerAnswer = false;

// //                 // Priority 1: Offloaded learner snapshot in Firebase Storage
// //                 if (needsStorageFetch) {
// //                     try {
// //                         const fetchedRaw = await measurePerformance(
// //                             'learner_snapshot_storage_fetch',
// //                             async () => {
// //                                 const storage = getStorage();
// //                                 const jsonRef = fbStorageRef(storage, learnerStoragePath);
// //                                 const buffer = await getBytes(jsonRef);
// //                                 return new TextDecoder().decode(buffer);
// //                             },
// //                             { storagePath: learnerStoragePath, blockId: safeBlockId }
// //                         );
// //                         const parsedOffloaded = parseAndRepairLearnerSnapshot(fetchedRaw, blk?.template);
// //                         if (parsedOffloaded && Object.keys(parsedOffloaded).length > 0) {
// //                             rawFilesToLoad = parsedOffloaded;
// //                             isLearnerAnswer = true;
// //                             hydratedStoragePathRef.current = learnerStoragePath;
// //                         }
// //                     } catch (err: any) {
// //                         reportSandboxCrash('LearnerSnapshotFetchError', err.message || 'Failed to fetch learner snapshot from Storage', err.stack, { storagePath: learnerStoragePath });
// //                     }
// //                 }

// //                 // Priority 2: Inline learner snapshot in Firestore
// //                 if (!isLearnerAnswer) {
// //                     const parsedInline = parseAndRepairLearnerSnapshot(learnerAns?.snapshot || learnerAns, blk?.template);
// //                     if (parsedInline && Object.keys(parsedInline).length > 0) {
// //                         rawFilesToLoad = parsedInline;
// //                         isLearnerAnswer = true;
// //                     }
// //                 }

// //                 // Priority 3: Starter files (inline or offloaded)
// //                 if (!isLearnerAnswer) {
// //                     rawFilesToLoad = { ...(blk?.initialFiles || {}) };
// //                     if (Object.keys(rawFilesToLoad).length === 0 && blk?.initialFilesStoragePath) {
// //                         try {
// //                             rawFilesToLoad = await measurePerformance(
// //                                 'starter_code_storage_fetch',
// //                                 async () => {
// //                                     const storage = getStorage();
// //                                     const jsonRef = fbStorageRef(storage, blk.initialFilesStoragePath!);
// //                                     const buffer = await getBytes(jsonRef);
// //                                     const jsonStr = new TextDecoder().decode(buffer);
// //                                     return JSON.parse(jsonStr);
// //                                 },
// //                                 { storagePath: blk.initialFilesStoragePath || '', blockId: safeBlockId }
// //                             );
// //                         } catch (err: any) {
// //                             reportSandboxCrash('StarterCodeFetchError', err.message || 'Failed to fetch offloaded starter code', err.stack, { storagePath: blk.initialFilesStoragePath });
// //                         }
// //                     }
// //                 }

// //                 if (cancelled || hasLocalEditsRef.current) return;
// //                 if (Object.keys(rawFilesToLoad).length === 0) return;

// //                 const filesToLoad = sanitizeProjectFiles(rawFilesToLoad);
// //                 const localEnvFiles = loadLocalOnlyEnvFiles(safeBlockId);
// //                 Object.entries(localEnvFiles).forEach(([path, content]) => {
// //                     filesToLoad[path] = content;
// //                     envConsentRef.current[path] = 'local';
// //                 });

// //                 const tpl = getEffectiveTemplate(filesToLoad, blk?.template);
// //                 const processed = processProjectData(filesToLoad, assignedPort, tpl, safeBlockId);
// //                 const processedSerialized = createSafeSnapshot(processed, envConsentRef.current);

// //                 if (processedSerialized === createSafeSnapshot(latestFrontendFilesRef.current, envConsentRef.current)) {
// //                     if (isLearnerAnswer) {
// //                         hadInitialSnapshotRef.current = true;
// //                         lastSavedSnapshotRef.current = processedSerialized;
// //                     }
// //                     return;
// //                 }

// //                 setLockedFiles(processed);
// //                 setTemplate(resolveSandpackTemplate(tpl));
// //                 canonicalKeysRef.current = new Set(Object.keys(processed).map(p => p.startsWith('/') ? p : '/' + p));
// //                 latestFrontendFilesRef.current = processed;
// //                 if (isLearnerAnswer) {
// //                     hadInitialSnapshotRef.current = true;
// //                     lastSavedSnapshotRef.current = processedSerialized;
// //                 }
// //                 setOpenTabs([]);
// //                 setActiveTab(null);
// //                 setRunId(Date.now().toString());
// //             } finally {
// //                 if (!cancelled) {
// //                     setLoadingCloudSnapshot(false);
// //                     setBootComplete(true);
// //                 }
// //             }
// //         };

// //         loadProject();
// //         return () => { cancelled = true; };
// //         // eslint-disable-next-line react-hooks/exhaustive-deps
// //     }, [learnerAns?.storagePath, starterKey, block?.initialFilesStoragePath, block?.template, assignedPort, safeBlockId]);

// //     useEffect(() => {
// //         if (executionEngine === 'local-browser') {
// //             setLocalHtmlSrcDoc(buildLocalHtmlBundle(latestFrontendFilesRef.current, safeBlockId));
// //         }
// //     }, [executionEngine, lockedFiles, safeBlockId]);

// //     useEffect(() => {
// //         if (openTabs.length > 0) return;
// //         const files = Object.keys(latestFrontendFilesRef.current);
// //         if (files.length === 0) return;
// //         const preferred = ['/src/App.tsx', '/src/App.jsx', '/src/App.js', '/index.html', '/index.js', '/src/main.tsx', '/src/main.jsx'];
// //         const first = preferred.find(p => files.includes(p)) || files[0];
// //         setOpenTabs([first]); setActiveTab(first);
// //     }, [lockedFiles, openTabs.length]);

// //     const [previewUrl, setPreviewUrl] = useState<string>('');
// //     useEffect(() => { previewUrlRef.current = previewUrl; }, [previewUrl]);
// //     const [wcInstance, setWcInstance] = useState<WebContainer | null>(null);
// //     const [statusText, setStatusText] = useState('Ready');
// //     const [wcReady, setWcReady] = useState(false);
// //     const [iframeKey, setIframeKey] = useState(0);
// //     const [bootFailed, setBootFailed] = useState(false);
// //     const [isStartingServer, setIsStartingServer] = useState(false);
// //     const previewOriginRef = useRef<string>('');
// //     const wcInstanceRef = useRef<WebContainer | null>(null);

// //     const [activeTerminalTab, setActiveTerminalTab] = useState<'logs' | 'shell'>('shell');
// //     const debugTerminalRef = useRef<HTMLDivElement>(null);
// //     const shellTerminalRef = useRef<HTMLDivElement>(null);
// //     const debugXtermRef = useRef<Terminal | null>(null);
// //     const shellXtermRef = useRef<Terminal | null>(null);
// //     const debugFitRef = useRef<FitAddon | null>(null);
// //     const shellFitRef = useRef<FitAddon | null>(null);
// //     const devProcessRef = useRef<WebContainerProcess | null>(null);
// //     const shellProcessRef = useRef<WebContainerProcess | null>(null);
// //     const shellWriterRef = useRef<WritableStreamDefaultWriter<string> | null>(null);
// //     const resizeObserverRef = useRef<ResizeObserver | null>(null);
// //     const shellResizeObserverRef = useRef<ResizeObserver | null>(null);

// //     const flushSave = useCallback((isImmediate = false) => {
// //         if (!hasLocalEditsRef.current && !hadInitialSnapshotRef.current) return;
// //         if (loadingCloudSnapshot) return;

// //         const filtered: Record<string, string> = {};
// //         for (const [p, c] of Object.entries(latestFrontendFilesRef.current)) {
// //             filtered[p] = c;
// //             if (isSensitivePath(p) && envConsentRef.current[p] === 'local') try { localStorage.setItem(envContentKey(safeBlockId, p), c); } catch { }
// //         }
// //         if (Object.keys(filtered).length === 0) return;
// //         if (!readOnly) {
// //             saveOfflineDraft(`web_sandbox_${safeBlockId}`, { files: filtered, dirty: !navigator.onLine, updatedAt: new Date().toISOString() });
// //         }
// //         if (!onChangeRef.current || readOnly) return;

// //         const serialized = createSafeSnapshot(filtered, envConsentRef.current, (path) => {
// //             if (!warnedDroppedFilesRef.current.has(path)) {
// //                 warnedDroppedFilesRef.current.add(path);
// //                 toast?.error(`"${path}" is too large to save (max 500KB) and was left out of your saved project.`);
// //             }
// //         });
// //         const unchanged = !isImmediate && serialized === lastSavedSnapshotRef.current;
// //         if (unchanged) {
// //             setDirty(false);
// //             setSaving(false);
// //             return;
// //         }
// //         let deps = {}; try { if (filtered['/package.json']) deps = JSON.parse(filtered['/package.json']).dependencies || {}; } catch { }
// //         const pending = serialized;

// //         measurePerformance('ide_autosave_commit', async () => {
// //             const r = onChangeRef.current!({ snapshot: serialized, dependencies: deps, immediate: isImmediate });
// //             if (r && typeof (r as any).then === 'function') await (r as Promise<void>);
// //         }, { blockId: safeBlockId, fileCount: String(Object.keys(filtered).length) })
// //             .then(() => {
// //                 lastSavedSnapshotRef.current = pending;
// //                 hadInitialSnapshotRef.current = true;
// //                 setSaving(false);
// //                 setDirty(false);
// //                 setJustSaved(true);
// //                 saveOfflineDraft(`web_sandbox_${safeBlockId}`, { files: filtered, dirty: false, updatedAt: new Date().toISOString() });
// //             })
// //             .catch((err: any) => {
// //                 setSaving(false);
// //                 reportSandboxCrash('AutoSaveError', err.message || 'Firestore auto-save rejected', err.stack, { blockId: block?.id });
// //             });
// //     }, [block?.id, safeBlockId, readOnly, toast, loadingCloudSnapshot]);
// //     const flushSaveRef = useRef(flushSave);
// //     useEffect(() => { flushSaveRef.current = flushSave; }, [flushSave]);

// //     const scheduleSave = useCallback(() => {
// //         if (saveDebounceRef.current) clearTimeout(saveDebounceRef.current);
// //         saveDebounceRef.current = setTimeout(() => {
// //             flushSaveRef.current(false);
// //             saveDebounceRef.current = null;
// //         }, 400);
// //     }, []);

// //     const handleLiveFilesUpdate = useCallback((liveFiles: Record<string, string>) => {
// //         if (executionEngine === 'local-browser') setLocalHtmlSrcDoc(buildLocalHtmlBundle(liveFiles, safeBlockId));
// //     }, [executionEngine, safeBlockId]);

// //     const handleFilesChange = useCallback((answer: { snapshot: string }) => {
// //         if (readOnly || loadingCloudSnapshot) return;
// //         const files = safeParseSnapshot(answer.snapshot);
// //         if (!files || Object.keys(files).length === 0) return;

// //         const prevSerialized = createSafeSnapshot(latestFrontendFilesRef.current, envConsentRef.current);
// //         latestFrontendFilesRef.current = files;

// //         saveOfflineDraft(`web_sandbox_${safeBlockId}`, {
// //             files,
// //             dirty: true,
// //             updatedAt: new Date().toISOString(),
// //         });

// //         const differsFromPrev = answer.snapshot !== prevSerialized;
// //         const differsFromLastSaved = answer.snapshot !== lastSavedSnapshotRef.current;

// //         if (differsFromPrev && differsFromLastSaved) {
// //             hasLocalEditsRef.current = true;
// //             setDirty(true);
// //             setSaving(true);
// //             scheduleSave();
// //         }
// //     }, [scheduleSave, readOnly, safeBlockId, loadingCloudSnapshot]);

// //     const handleFileOpsNotify = useCallback((op: 'add' | 'remove' | 'rename', path: string, oldPath?: string) => {
// //         hasLocalEditsRef.current = true;
// //         setDirty(true);
// //         if (op === 'add') canonicalKeysRef.current.add(path);
// //         else if (op === 'remove') canonicalKeysRef.current.delete(path);
// //         else if (op === 'rename' && oldPath) { canonicalKeysRef.current.delete(oldPath); canonicalKeysRef.current.add(path); }
// //     }, []);

// //     const pushToDaytona = useCallback(async () => {
// //         if (!bootComplete || readOnly || isPushingDaytona) return;
// //         if (!navigator.onLine) {
// //             setQueuedDaytonaPush(true);
// //             debugXtermRef.current?.writeln('\r\n\x1b[1;33m>> Offline: Push queued. Will retry when back online.\x1b[0m');
// //             toast?.info('Offline: Push queued.');
// //             return;
// //         }
// //         if (!resolvedSubmissionId) {
// //             debugXtermRef.current?.writeln('\r\n\x1b[1;33m>> Preview Mode: Daytona needs an active submission.\x1b[0m');
// //             toast?.info('Preview Mode: open as an enrolled learner to run on Daytona.');
// //             return;
// //         }
// //         setIsPushingDaytona(true); setQueuedDaytonaPush(false);
// //         setIsTerminalOpen(true);
// //         setActiveTerminalTab('logs');
// //         debugXtermRef.current?.writeln('\r\n\x1b[1;36m>> Syncing workspace to Daytona Cloud Sandbox...\x1b[0m');
// //         const clean: Record<string, string> = {};
// //         for (const [k, v] of Object.entries(latestFrontendFilesRef.current)) {
// //             if (!shouldIgnorePath(k) && typeof v === 'string' && !v.startsWith(BASE64_PREFIX)) clean[k.startsWith('/') ? k : `/${k}`] = v;
// //         }
// //         try {
// //             const fn = httpsCallable(getFunctions(), 'pushToDaytonaSandbox');
// //             const res: any = await fn({ submissionId: resolvedSubmissionId, blockId: block.id, template: mapToDaytonaTemplate(block?.template || template), files: clean, commitMessage: `Web IDE push (${new Date().toLocaleTimeString()})` });
// //             if (res.data?.output) debugXtermRef.current?.writeln(`\x1b[0;37m${res.data.output}\x1b[0m`);
// //             debugXtermRef.current?.writeln('\x1b[1;32m>> Daytona build & commit completed.\x1b[0m');
// //             if (res.data?.previewUrl) { setCloudPreview({ url: res.data.previewUrl, token: res.data.previewToken }); setIframeKey(k => k + 1); }
// //             flushSaveRef.current(true);
// //             toast?.success('Code pushed & executed on Daytona!');
// //         } catch (err: any) {
// //             debugXtermRef.current?.writeln(`\r\n\x1b[1;31m>> Daytona Error: ${err.message || 'Execution failed'}\x1b[0m`);
// //             toast?.error(err.message || 'Failed to push code to Daytona.');
// //         } finally { setIsPushingDaytona(false); }
// //     }, [bootComplete, readOnly, isPushingDaytona, resolvedSubmissionId, block?.id, block?.template, template, toast]);
// //     const pushToDaytonaRef = useRef(pushToDaytona);
// //     useEffect(() => { pushToDaytonaRef.current = pushToDaytona; }, [pushToDaytona]);

// //     const handleRunCode = useCallback(async () => {
// //         if (!bootComplete) return;
// //         if (!readOnly) flushSaveRef.current(true);
// //         setIsTerminalOpen(true);
// //         setActiveTerminalTab('logs');
// //         debugXtermRef.current?.writeln(`\r\n\x1b[1;32m>> Running code (${new Date().toLocaleTimeString()})...\x1b[0m`);

// //         if (executionEngine === 'local-browser') {
// //             setLocalHtmlSrcDoc(buildLocalHtmlBundle(latestFrontendFilesRef.current, safeBlockId));
// //             setIframeKey(k => k + 1);
// //             return;
// //         }

// //         if (executionEngine === 'webcontainer') {
// //             const wc = wcInstanceRef.current;
// //             if (bootFailed || !wc) {
// //                 setBootFailed(false);
// //                 setRunId(Date.now().toString());
// //                 return;
// //             }

// //             setIsStartingServer(true);
// //             setPreviewUrl('');
// //             setStatusText('Installing & starting dev server...');
// //             const WORK_DIR = `/${safeBlockId}`;

// //             try {
// //                 if (devProcessRef.current) {
// //                     try { devProcessRef.current.kill(); } catch { }
// //                     devProcessRef.current = null;
// //                 }

// //                 // Sync latest sanitized files to WebContainer before running
// //                 const processed = processProjectData(latestFrontendFilesRef.current, assignedPort, template, safeBlockId);
// //                 for (const [relPath, content] of Object.entries(processed)) {
// //                     const fullPath = `${WORK_DIR}${relPath.startsWith('/') ? relPath : `/${relPath}`}`;
// //                     const parts = relPath.split('/').filter(Boolean);
// //                     if (parts.length > 1) {
// //                         await wc.fs.mkdir(`${WORK_DIR}/` + parts.slice(0, -1).join('/'), { recursive: true }).catch(() => { });
// //                     }
// //                     const payload = typeof content === 'string' && content.startsWith(BASE64_PREFIX)
// //                         ? decodeBase64ToBytes(content.substring(BASE64_PREFIX.length))
// //                         : makeWellFormed(String(content));
// //                     await wc.fs.writeFile(fullPath, payload).catch(() => { });
// //                 }

// //                 debugXtermRef.current?.writeln('\x1b[1;33m>> Installing dependencies (low-memory mode)...\x1b[0m');
// //                 const inst = await wc.spawn(
// //                     'npm',
// //                     ['install', '--no-package-lock', '--no-audit', '--no-fund', '--prefer-offline', '--legacy-peer-deps', '--force'],
// //                     { cwd: WORK_DIR, env: { npm_config_cache: '/tmp/.npm', NODE_OPTIONS: '--max-old-space-size=1024' } }
// //                 );
// //                 inst.output.pipeTo(new WritableStream({ write: d => debugXtermRef.current?.write(d) })).catch(() => { });
// //                 await inst.exit;
// //                 await wc.fs.rm('/tmp/.npm', { recursive: true, force: true }).catch(() => { });

// //                 debugXtermRef.current?.writeln('\x1b[1;36m>> Starting Vite dev server...\x1b[0m');
// //                 const dev = await wc.spawn('npm', ['run', 'dev'], { cwd: WORK_DIR });
// //                 devProcessRef.current = dev;
// //                 dev.output.pipeTo(new WritableStream({ write: d => debugXtermRef.current?.write(d) })).catch(() => { });
// //                 dev.exit.then((code) => {
// //                     setIsStartingServer(false);
// //                     if (code !== 0 && !previewUrlRef.current) {
// //                         setStatusText('Server Error');
// //                         debugXtermRef.current?.writeln(`\r\n\x1b[1;31m>> Dev server exited with code ${code}.\x1b[0m`);
// //                     }
// //                 });
// //             } catch (err: any) {
// //                 setIsStartingServer(false);
// //                 debugXtermRef.current?.writeln(`\r\n\x1b[1;31m>> Run failed: ${err?.message || err}\x1b[0m`);
// //             }
// //             return;
// //         }

// //         pushToDaytonaRef.current();
// //     }, [bootComplete, readOnly, executionEngine, safeBlockId, bootFailed, assignedPort, template]);

// //     const handleRunCodeRef = useRef(handleRunCode);
// //     useEffect(() => { handleRunCodeRef.current = handleRunCode; }, [handleRunCode]);

// //     useEffect(() => {
// //         const online = () => { setIsOnline(true); flushSaveRef.current(true); if (queuedDaytonaPush) pushToDaytonaRef.current(); };
// //         const offline = () => setIsOnline(false);
// //         window.addEventListener('online', online); window.addEventListener('offline', offline);
// //         return () => { window.removeEventListener('online', online); window.removeEventListener('offline', offline); };
// //     }, [queuedDaytonaPush]);

// //     useEffect(() => {
// //         const shouldFlush = () => hasLocalEditsRef.current || hadInitialSnapshotRef.current;
// //         const before = () => { if (shouldFlush()) flushSaveRef.current(true); };
// //         const vis = () => { if (document.visibilityState === 'hidden' && shouldFlush()) flushSaveRef.current(true); };
// //         window.addEventListener('beforeunload', before); document.addEventListener('visibilitychange', vis);
// //         return () => { window.removeEventListener('beforeunload', before); document.removeEventListener('visibilitychange', vis); };
// //     }, []);

// //     useEffect(() => () => {
// //         if (saveDebounceRef.current) clearTimeout(saveDebounceRef.current);
// //         if (hasLocalEditsRef.current || hadInitialSnapshotRef.current) {
// //             flushSaveRef.current(true);
// //         }
// //     }, []);

// //     useEffect(() => { const id = setInterval(() => flushSaveRef.current(false), 15000); return () => clearInterval(id); }, []);

// //     useEffect(() => {
// //         const onMsg = (e: MessageEvent) => {
// //             if (e.data && e.data.type === 'REQUEST_CODE') {
// //                 if (e.source && e.source === window.parent && window.parent !== window && e.origin && e.origin !== 'null') {
// //                     window.parent.postMessage({ type: 'RECEIVE_CODE', code: JSON.stringify(latestFrontendFilesRef.current || {}) }, e.origin);
// //                 }
// //                 return;
// //             }
// //             if (previewOriginRef.current && e.origin && e.origin !== 'null' && e.origin !== previewOriginRef.current) return;
// //             if (e.data?.source === 'preview-console' && e.data?.blockId === safeBlockId && debugXtermRef.current) {
// //                 let prefix = '\x1b[34m[LOG]\x1b[0m';
// //                 if (e.data.m === 'warn') prefix = '\x1b[33m[WARN]\x1b[0m';
// //                 if (e.data.m === 'error') prefix = '\x1b[31m[ERROR]\x1b[0m';
// //                 if (e.data.m === 'info') prefix = '\x1b[36m[INFO]\x1b[0m';
// //                 debugXtermRef.current.writeln(`${prefix} ${String(e.data.p).slice(0, 2000)}`);
// //             }
// //         };
// //         window.addEventListener('message', onMsg);
// //         return () => window.removeEventListener('message', onMsg);
// //     }, [safeBlockId]);

// //     const containerRef = useRef<HTMLDivElement>(null);
// //     const [hasBeenVisible, setHasBeenVisible] = useState(false);
// //     useEffect(() => {
// //         if (hasBeenVisible || !containerRef.current) return;
// //         const io = new IntersectionObserver((es) => { if (es[0]?.isIntersecting) { setHasBeenVisible(true); io.disconnect(); } }, { threshold: 0.1 });
// //         io.observe(containerRef.current);
// //         return () => io.disconnect();
// //     }, [hasBeenVisible]);

// //     // ── Panel splitters (pixel based) ────────────────────────────────────────
// //     const sideSplit = useResizable({ axis: 'x', initial: 240, min: 170, max: 640, collapseAt: 110, reserve: 48 + 320, storageKey: 'mlab_ide_side_px_v2' });
// //     const rightSplit = useResizable({ axis: 'x', initial: 460, min: 240, max: 1600, reverse: true, collapseAt: 140, reserve: 240 + 1, storageKey: 'mlab_ide_preview_px_v2' });
// //     const bottomSplit = useResizable({ axis: 'y', initial: 220, min: 90, max: 900, reverse: true, collapseAt: 56, reserve: 140, storageKey: 'mlab_ide_term_px_v2' });
// //     const anyDragging = sideSplit.dragging || rightSplit.dragging || bottomSplit.dragging;
// //     const { setCollapsed: setTermCollapsed, toggleCollapsed: toggleTermCollapsed } = bottomSplit;
// //     const { toggleCollapsed: toggleSideCollapsed, setCollapsed: setSideCollapsed } = sideSplit;
// //     const sidebarOpen = !sideSplit.collapsed;
// //     const termCollapsed = bottomSplit.collapsed;

// //     useEffect(() => {
// //         if (!hasBeenVisible || !bootComplete) return;
// //         let mounted = true;
// //         const abort = new AbortController();
// //         setPreviewUrl('');
// //         const debugTerm = new Terminal({ theme: { background: '#0f172a', foreground: '#38bdf8' }, fontFamily: 'monospace', fontSize: 12, convertEol: true });
// //         const debugFit = new FitAddon(); debugTerm.loadAddon(debugFit);
// //         debugXtermRef.current = debugTerm; debugFitRef.current = debugFit;
// //         const shellTerm = new Terminal({ theme: { background: '#0f172a', foreground: '#e2e8f0' }, fontFamily: 'monospace', fontSize: 12, convertEol: true, cursorBlink: true });
// //         const shellFit = new FitAddon(); shellTerm.loadAddon(shellFit);
// //         shellXtermRef.current = shellTerm; shellFitRef.current = shellFit;
// //         if (debugTerminalRef.current) { try { debugTerm.open(debugTerminalRef.current); } catch { } resizeObserverRef.current = new ResizeObserver(() => { if (mounted && debugTerminalRef.current?.clientWidth) try { debugFit.fit(); } catch { } }); resizeObserverRef.current.observe(debugTerminalRef.current); }
// //         if (shellTerminalRef.current) { try { shellTerm.open(shellTerminalRef.current); } catch { } shellResizeObserverRef.current = new ResizeObserver(() => { if (mounted && shellTerminalRef.current?.clientWidth) try { shellFit.fit(); shellProcessRef.current?.resize({ cols: shellTerm.cols, rows: shellTerm.rows }); } catch { } }); shellResizeObserverRef.current.observe(shellTerminalRef.current); }
// //         let shellInputListener: { dispose: () => void } | null = null;
// //         let serverReadyUnsub: (() => void) | null = null;

// //         if (executionEngine !== 'webcontainer') {
// //             setWcReady(false); setWcInstance(null); setIsStartingServer(false);
// //             if (executionEngine === 'local-browser') {
// //                 setStatusText('Local Sandbox Ready ($0)');
// //                 debugTerm.writeln('\x1b[1;32m>> LOCAL BROWSER SANDBOX ONLINE (Instant Live Preview • $0 Cloud Cost)\x1b[0m');
// //                 debugTerm.writeln('\x1b[0;37m>> Click "Run" (Ctrl+Enter) anytime to re-execute, or switch to the Shell tab to run commands.\x1b[0m\n');
// //             } else {
// //                 setStatusText('Daytona Cloud Ready (On-Demand)');
// //                 debugTerm.writeln('\x1b[1;36m>> DAYTONA HYBRID MODE READY (Linux MicroVM • On-Demand)\x1b[0m');
// //                 debugTerm.writeln('\x1b[0;37m>> Click "Run" (Ctrl+Enter) to execute in Daytona, or use the Shell tab.\x1b[0m\n');
// //             }

// //             printShellWelcomeGuide(shellTerm, 'hybrid');
// //             let buf = '';
// //             const prompt = () => shellTerm.write('\x1b[1;32m$\x1b[0m ');
// //             prompt();
// //             shellInputListener = shellTerm.onData((ch) => {
// //                 if (!mounted) return;
// //                 if (ch.startsWith('\x1b')) return;
// //                 if (ch === '\r') {
// //                     shellTerm.writeln('');
// //                     const cmd = buf.trim(); buf = '';
// //                     if (cmd === 'help') {
// //                         printShellWelcomeGuide(shellTerm, 'hybrid');
// //                     } else if (cmd === 'ls') {
// //                         Object.keys(latestFrontendFilesRef.current).forEach(p => shellTerm.writeln(`  ${p}`));
// //                     } else if (cmd.startsWith('cat ')) {
// //                         const target = '/' + cmd.slice(4).trim().replace(/^\/+/, '');
// //                         const content = latestFrontendFilesRef.current[target];
// //                         if (content !== undefined) shellTerm.writeln(content.startsWith(BASE64_PREFIX) ? '(binary file)' : content);
// //                         else shellTerm.writeln(`\x1b[1;31mcat: ${target}: No such file\x1b[0m`);
// //                     } else if (cmd.startsWith('npm install') || cmd.startsWith('npm i ')) {
// //                         const pkgArg = cmd.replace(/^npm\s+(install|i)\s*/, '').trim();
// //                         if (!pkgArg) {
// //                             shellTerm.writeln('\x1b[1;33mUsage: npm install <package-name> (e.g. npm install axios)\x1b[0m');
// //                         } else {
// //                             shellTerm.writeln(`\x1b[1;36m>> Adding "${pkgArg}" to /package.json and syncing with Daytona...\x1b[0m`);
// //                             installPkgRef.current?.(pkgArg);
// //                             setTimeout(() => pushToDaytonaRef.current(), 250);
// //                         }
// //                     } else if (cmd === 'npm run dev' || cmd === 'npm start' || cmd === 'run') {
// //                         shellTerm.writeln('\x1b[1;32m>> Starting project...\x1b[0m');
// //                         handleRunCodeRef.current();
// //                     } else if (cmd === 'push' || cmd === 'git push') {
// //                         pushToDaytonaRef.current();
// //                     } else if (cmd === 'clear') {
// //                         shellTerm.clear();
// //                     } else if (cmd.length > 0) {
// //                         shellTerm.writeln(`\x1b[1;36m>> Executing "${cmd}" via Daytona Cloud...\x1b[0m`);
// //                         pushToDaytonaRef.current();
// //                     }
// //                     prompt();
// //                 } else if (ch === '\u007F') {
// //                     if (buf.length > 0) { buf = buf.slice(0, -1); shellTerm.write('\b \b'); }
// //                 } else if (ch === '\u0003') {
// //                     buf = '';
// //                     shellTerm.writeln('^C');
// //                     prompt();
// //                 } else {
// //                     const printable = ch.replace(/[\r\n\x00-\x1f]/g, '');
// //                     if (printable) { buf += printable; shellTerm.write(printable); }
// //                 }
// //             });
// //             return () => {
// //                 mounted = false;
// //                 if (resizeObserverRef.current) resizeObserverRef.current.disconnect();
// //                 if (shellResizeObserverRef.current) shellResizeObserverRef.current.disconnect();
// //                 if (shellInputListener) shellInputListener.dispose();
// //                 debugTerm.dispose(); shellTerm.dispose();
// //             };
// //         }

// //         setIsStartingServer(true);
// //         setStatusText('Booting WebContainer...');
// //         const boot = async () => {
// //             const WORK_DIR = `/${safeBlockId}`;
// //             try {
// //                 const wc = await measurePerformance('webcontainer_boot_time', async () => {
// //                     const inst = await getWebContainer();
// //                     if (devProcessRef.current) try { devProcessRef.current.kill(); } catch { } devProcessRef.current = null;
// //                     if (shellProcessRef.current) try { shellProcessRef.current.kill(); } catch { } shellProcessRef.current = null;
// //                     try { await inst.fs.rm(WORK_DIR, { recursive: true, force: true }); } catch { }
// //                     const tree = convertToTree(processProjectData(lockedFilesRef.current, assignedPort, template, safeBlockId));
// //                     await inst.mount({ [safeBlockId]: { directory: tree } });
// //                     return inst;
// //                 }, { blockId: safeBlockId, template: template || 'vanilla' });
// //                 if (!mounted) return;
// //                 setWcInstance(wc); wcInstanceRef.current = wc; setWcReady(true);
// //                 debugTerm.writeln('\x1b[1;32m>> SYSTEM ONLINE - MOUNTING FILESYSTEM\x1b[0m');
// //                 await wc.fs.mkdir(`${WORK_DIR}/.bin`, { recursive: true });
// //                 await wc.fs.writeFile(`${WORK_DIR}/.bin/git`, GIT_SHIM_SCRIPT);
// //                 setStatusText('Installing dependencies...');
// //                 debugTerm.writeln('\x1b[1;33m>> Queuing npm install...\x1b[0m');
// //                 await measurePerformance('npm_install_time', async () => {
// //                     await new Promise<void>(resolve => {
// //                         globalNpmMutex = globalNpmMutex.then(async () => {
// //                             if (!mounted) return resolve();
// //                             let inst: any = null;
// //                             try {
// //                                 debugTerm.writeln('\x1b[1;33m>> Running npm install (low-memory mode)...\x1b[0m');
// //                                 inst = await wc.spawn(
// //                                     'npm',
// //                                     ['install', '--no-package-lock', '--no-audit', '--no-fund', '--prefer-offline', '--legacy-peer-deps', '--force'],
// //                                     { cwd: WORK_DIR, env: { npm_config_cache: '/tmp/.npm', NODE_OPTIONS: '--max-old-space-size=1024' } }
// //                                 );
// //                                 inst.output.pipeTo(new WritableStream({ write: d => { if (mounted) debugTerm.write(d); } }), { signal: abort.signal }).catch(() => { });
// //                                 const code = await Promise.race([inst.exit, new Promise<number>((_, rej) => setTimeout(() => rej(new Error('npm install timed out')), 300000))]);
// //                                 await wc.fs.rm('/tmp/.npm', { recursive: true, force: true }).catch(() => { });
// //                                 if (code !== 0) debugTerm.writeln(`\r\n\x1b[1;33m>> Warning: npm install exited with code ${code}.\x1b[0m`);
// //                             } catch (err: any) {
// //                                 if (mounted) debugTerm.writeln(`\x1b[1;31m>> NPM Error: ${err.message || err}\x1b[0m`);
// //                                 reportSandboxCrash('NpmInstallError', err.message || 'npm install failed', err.stack, { blockId: safeBlockId });
// //                                 try { inst?.kill(); } catch { }
// //                             }
// //                             resolve();
// //                         });
// //                     });
// //                 }, { blockId: safeBlockId });
// //                 if (!mounted) return;
// //                 setStatusText('Starting dev server...');
// //                 debugTerm.writeln('\n\x1b[1;36m>> Booting local runtime server...\x1b[0m');
// //                 const dev = await wc.spawn('npm', ['run', 'dev'], { cwd: WORK_DIR });
// //                 devProcessRef.current = dev;
// //                 dev.output.pipeTo(new WritableStream({ write: d => { if (mounted) debugTerm.write(d); } }), { signal: abort.signal }).catch(() => { });
// //                 dev.exit.then((code) => {
// //                     if (mounted) {
// //                         setIsStartingServer(false);
// //                         if (code !== 0 && !previewUrlRef.current) {
// //                             setStatusText('Server Error');
// //                             debugTerm.writeln(`\r\n\x1b[1;31m>> Dev server exited with code ${code}.\x1b[0m`);
// //                         }
// //                     }
// //                 });
// //                 const shell = await wc.spawn('jsh', { terminal: { cols: shellTerm.cols || 80, rows: shellTerm.rows || 15 }, cwd: WORK_DIR });
// //                 shellProcessRef.current = shell;
// //                 shell.output.pipeTo(new WritableStream({ write: d => { if (mounted) shellTerm.write(d); } }), { signal: abort.signal }).catch(() => { });
// //                 const iw = shell.input.getWriter();
// //                 shellWriterRef.current = iw;
// //                 await iw.write('chmod +x .bin/git && export PATH="$PWD/.bin:$PATH"\nclear\n').catch(() => { });
// //                 printShellWelcomeGuide(shellTerm, 'webcontainer');
// //                 shellInputListener = shellTerm.onData(d => { if (mounted) iw.write(d).catch(() => { }); });
// //                 serverReadyUnsub = wc.on('server-ready', (port, url) => {
// //                     if (!mounted) return;
// //                     try { previewOriginRef.current = new URL(url).origin; } catch { }
// //                     setIsStartingServer(false);
// //                     setPreviewUrl(url);
// //                     setStatusText('Online');
// //                     setIframeKey(k => k + 1);
// //                     debugTerm.writeln(`\n\x1b[1;32m>> Preview running on port ${port}\x1b[0m\n`);
// //                 });
// //             } catch (err: any) {
// //                 if (mounted) {
// //                     setIsStartingServer(false);
// //                     debugTerm.writeln(`\r\n\x1b[1;33m>> WebContainer unavailable (${err.message}). Switching to Daytona Cloud...\x1b[0m`);
// //                     reportSandboxCrash('WebContainerBootError', err.message || 'WebContainer boot failed', err.stack, { blockId: safeBlockId });
// //                     setForceDaytonaFallback(true);
// //                 }
// //             }
// //         };
// //         setBootFailed(false); boot();
// //         const unload = () => { abort.abort(); if (devProcessRef.current) try { devProcessRef.current.kill(); } catch { } if (shellProcessRef.current) try { shellProcessRef.current.kill(); } catch { } };
// //         window.addEventListener('beforeunload', unload);
// //         return () => {
// //             mounted = false; abort.abort(); window.removeEventListener('beforeunload', unload);
// //             if (resizeObserverRef.current) resizeObserverRef.current.disconnect();
// //             if (shellResizeObserverRef.current) shellResizeObserverRef.current.disconnect();
// //             if (shellInputListener) shellInputListener.dispose();
// //             if (serverReadyUnsub) serverReadyUnsub();
// //             shellWriterRef.current = null;
// //             debugTerm.dispose(); shellTerm.dispose();
// //             if (devProcessRef.current) try { devProcessRef.current.kill(); } catch { }
// //             if (shellProcessRef.current) try { shellProcessRef.current.kill(); } catch { }
// //             setWcInstance(null);
// //             setIsStartingServer(false);
// //         };
// //     }, [runId, template, assignedPort, safeBlockId, hasBeenVisible, bootComplete, executionEngine]);

// //     // Re-fit terminals whenever the layout around them changes.
// //     useEffect(() => {
// //         if (!isTerminalOpen) return;
// //         const fitBoth = () => {
// //             try {
// //                 if (debugXtermRef.current?.element && debugTerminalRef.current?.clientWidth && debugFitRef.current) debugFitRef.current.fit();
// //                 if (shellXtermRef.current?.element && shellTerminalRef.current?.clientWidth && shellFitRef.current) {
// //                     shellFitRef.current.fit();
// //                     shellProcessRef.current?.resize({ cols: shellXtermRef.current.cols, rows: shellXtermRef.current.rows });
// //                 }
// //             } catch { }
// //         };
// //         const t1 = setTimeout(fitBoth, 40);
// //         const t2 = setTimeout(() => {
// //             fitBoth();
// //             if (activeTerminalTab === 'shell' && !termCollapsed) shellXtermRef.current?.focus();
// //         }, 220);
// //         return () => { clearTimeout(t1); clearTimeout(t2); };
// //     }, [isMaximized, activeTerminalTab, sidebarOpen, previewFullscreen, isTerminalOpen, termCollapsed]);

// //     // Maximize / fullscreen: lock page scroll and neutralise ancestors
// //     useEffect(() => {
// //         if (!isMaximized && !previewFullscreen) return;
// //         const prevHtml = document.documentElement.style.overflow;
// //         const prevBody = document.body.style.overflow;
// //         document.documentElement.style.overflow = 'hidden';
// //         document.body.style.overflow = 'hidden';
// //         const PROPS = ['overflow', 'transform', 'filter', 'perspective', 'contain', 'will-change', 'animation', 'z-index'];
// //         const VALUES = ['hidden', 'none', 'none', 'none', 'none', 'auto', 'none', String(MAX_LAYER)];
// //         const saved: Array<{ node: HTMLElement; prev: Array<[string, string, string]> }> = [];
// //         let el = containerRef.current?.parentElement;
// //         while (el && el !== document.body) {
// //             const node: HTMLElement = el;
// //             const isStatic = window.getComputedStyle(node).position === 'static';
// //             const prevEntries: Array<[string, string, string]> = PROPS.map((p) => [p, node.style.getPropertyValue(p), node.style.getPropertyPriority(p)]);
// //             if (isStatic) {
// //                 prevEntries.push(['position', node.style.getPropertyValue('position'), node.style.getPropertyPriority('position')]);
// //             }
// //             saved.push({ node, prev: prevEntries });
// //             PROPS.forEach((p, i) => node.style.setProperty(p, VALUES[i], 'important'));
// //             if (isStatic) {
// //                 node.style.setProperty('position', 'relative', 'important');
// //             }
// //             el = el.parentElement;
// //         }
// //         return () => {
// //             document.documentElement.style.overflow = prevHtml;
// //             document.body.style.overflow = prevBody;
// //             saved.forEach(({ node, prev }) => prev.forEach(([p, v, pr]) => { if (v) node.style.setProperty(p, v, pr); else node.style.removeProperty(p); }));
// //         };
// //     }, [isMaximized, previewFullscreen]);

// //     const handleSave = useCallback(() => flushSaveRef.current(true), []);

// //     const handleOpenTerminal = useCallback(() => {
// //         setIsTerminalOpen(true);
// //         setActiveTerminalTab('shell');
// //         setTermCollapsed(false);
// //     }, [setTermCollapsed]);

// //     const handleCloseTerminal = useCallback(() => setIsTerminalOpen(false), []);

// //     const toggleTerminal = useCallback(() => {
// //         if (isTerminalOpen) handleCloseTerminal(); else handleOpenTerminal();
// //     }, [isTerminalOpen, handleCloseTerminal, handleOpenTerminal]);

// //     const sendQuickTerminalCommand = useCallback((cmd: string, execute = false) => {
// //         setIsTerminalOpen(true);
// //         setActiveTerminalTab('shell');
// //         setTermCollapsed(false);
// //         setTimeout(() => {
// //             shellXtermRef.current?.focus();
// //             if (executionEngine === 'webcontainer' && shellWriterRef.current) {
// //                 shellWriterRef.current.write(execute ? `${cmd}\n` : cmd).catch(() => { });
// //             } else if (shellXtermRef.current) {
// //                 if (cmd === 'help') {
// //                     shellXtermRef.current.writeln('');
// //                     printShellWelcomeGuide(shellXtermRef.current, 'hybrid');
// //                     shellXtermRef.current.write('\x1b[1;32m$\x1b[0m ');
// //                 } else if (cmd === 'npm run dev') {
// //                     shellXtermRef.current.writeln('npm run dev');
// //                     handleRunCodeRef.current();
// //                     shellXtermRef.current.write('\x1b[1;32m$\x1b[0m ');
// //                 } else {
// //                     shellXtermRef.current.writeln('\r\n\x1b[1;36mType: npm install <package-name>  (e.g. npm install axios)\x1b[0m');
// //                     shellXtermRef.current.write('\x1b[1;32m$\x1b[0m ');
// //                 }
// //             }
// //         }, 80);
// //     }, [setTermCollapsed, executionEngine]);

// //     useKeyboardShortcuts(containerRef, {
// //         onSave: handleSave,
// //         onRun: handleRunCode,
// //         onPush: pushToDaytona,
// //         onPalette: () => setCmdOpen(true),
// //         onToggleTerminal: toggleTerminal,
// //         onToggleSidebar: toggleSideCollapsed,
// //     });

// //     const handleOpenFile = useCallback((p: string) => {
// //         setOpenTabs(tabs => tabs.includes(p) ? tabs : [...tabs, p]);
// //         setActiveTab(p);
// //     }, []);
// //     const handleAddTab = useCallback((p: string) => setOpenTabs(t => t.includes(p) ? t : [...t, p]), []);
// //     const handleRemoveTab = useCallback((p: string) => {
// //         const tabs = openTabsRef.current;
// //         const idx = tabs.indexOf(p);
// //         const remaining = tabs.filter(x => x !== p);
// //         setOpenTabs(remaining);
// //         setActiveTab(prev => prev === p ? (remaining[Math.min(idx, remaining.length - 1)] ?? null) : prev);
// //     }, []);
// //     const handleRenameTab = useCallback((from: string, to: string) => {
// //         setOpenTabs(t => t.map(x => x === from ? to : x));
// //         setActiveTab(a => a === from ? to : a);
// //     }, []);

// //     useEffect(() => {
// //         if (!activeTab && openTabs.length > 0) setActiveTab(openTabs[openTabs.length - 1]);
// //     }, [openTabs, activeTab]);

// //     const handleZipImportClick = () => document.getElementById('mlab-zip-import')?.click();
// //     const handleFileSelect = (e: React.ChangeEvent<HTMLInputElement>) => {
// //         const f = e.target.files?.[0]; if (!f) return;
// //         setPendingZipFile(f); e.target.value = '';
// //     };

// //     const processZipBlob = async (blob: Blob) => {
// //         try {
// //             setImportingStatus('Reading ZIP archive…');
// //             await yieldToMain();

// //             await measurePerformance('zip_import_time', async () => {
// //                 const zip = new JSZip();
// //                 const contents = await zip.loadAsync(blob);

// //                 const paths = Object.keys(contents.files).filter(p => {
// //                     const fn = p.split('/').pop() || '';
// //                     if (contents.files[p].dir) return false;
// //                     if (p.includes('__MACOSX') || p.includes('node_modules/') || p.includes('.git/') || p.includes('dist/') || p.includes('.next/')) return false;
// //                     if (fn.startsWith('._') || fn === '.DS_Store' || fn === 'Thumbs.db' || fn === 'package-lock.json' || fn === 'yarn.lock') return false;
// //                     return true;
// //                 });

// //                 if (paths.length === 0) throw new Error('The ZIP file contains no importable files.');
// //                 if (paths.length > 1500) throw new Error('This ZIP has too many files (max 1500).');

// //                 const isBin = (p: string) => BINARY_EXTS.some(x => p.toLowerCase().endsWith(x));
// //                 let extracted: Record<string, string> = {};
// //                 const sensitive: Array<[string, string]> = [];
// //                 let totalBytes = 0;
// //                 let skippedLargeCount = 0;
// //                 const MAX_FILE_BYTES = 350 * 1024;
// //                 const MAX_TOTAL_BYTES = 8 * 1024 * 1024;

// //                 const BATCH_SIZE = 30;
// //                 for (let i = 0; i < paths.length; i += BATCH_SIZE) {
// //                     const batch = paths.slice(i, i + BATCH_SIZE);
// //                     setImportingStatus(`Extracting files (${Math.min(i + BATCH_SIZE, paths.length)} / ${paths.length})…`);
// //                     await yieldToMain();

// //                     for (const p of batch) {
// //                         const entry = contents.files[p];
// //                         const cp = '/' + p.replace(/^\/+/, '').replace(/\/+/g, '/');
// //                         if (isBin(cp)) {
// //                             const b64 = await entry.async('base64');
// //                             if (b64.length > MAX_FILE_BYTES || totalBytes + b64.length > MAX_TOTAL_BYTES) {
// //                                 skippedLargeCount++;
// //                                 continue;
// //                             }
// //                             extracted[cp] = `${BASE64_PREFIX}${b64}`;
// //                             totalBytes += b64.length;
// //                         } else {
// //                             const txt = await entry.async('string');
// //                             if (txt.length > MAX_FILE_BYTES || totalBytes + txt.length > MAX_TOTAL_BYTES) {
// //                                 skippedLargeCount++;
// //                                 continue;
// //                             }
// //                             extracted[cp] = txt;
// //                             totalBytes += txt.length;
// //                             if (isSensitivePath(cp)) sensitive.push([cp, txt]);
// //                         }
// //                     }
// //                 }

// //                 setImportingStatus('Optimizing dependencies & file structure…');
// //                 await yieldToMain();

// //                 const newFiles = sanitizeProjectFiles(extracted);
// //                 extracted = {};
// //                 const tpl = getEffectiveTemplate(newFiles, block?.template);
// //                 const clean = processProjectData(newFiles, assignedPort, tpl, safeBlockId);

// //                 setImportingStatus('Unloading previous workspace…');
// //                 lastSavedSnapshotRef.current = '';
// //                 hasLocalEditsRef.current = true;
// //                 setOpenTabs([]);
// //                 setActiveTab(null);
// //                 setPreviewUrl('');
// //                 setLockedFiles({});
// //                 await new Promise(r => setTimeout(r, 120));

// //                 setImportingStatus('Mounting imported files locally…');
// //                 await yieldToMain();

// //                 canonicalKeysRef.current = new Set(Object.keys(clean).map(p => '/' + p.replace(/^\/+/, '')));
// //                 latestFrontendFilesRef.current = clean;
// //                 setTemplate(resolveSandpackTemplate(tpl));
// //                 setLockedFiles(clean);
// //                 setRunId(Date.now().toString());

// //                 sensitive.forEach(([p, c]) => queueEnvConsent(p, c));

// //                 setTimeout(() => flushSaveRef.current(true), 1000);
// //                 if (skippedLargeCount > 0) {
// //                     toast?.info(`Imported ${Object.keys(clean).length} files (${skippedLargeCount} large media/bundle files skipped to keep memory light).`);
// //                 } else {
// //                     toast?.success(`Imported ${Object.keys(clean).length} files locally!`);
// //                 }
// //             }, { blockId: safeBlockId });
// //         } catch (err: any) {
// //             reportSandboxCrash('ZipImportError', err.message || 'Failed to extract', err.stack);
// //             toast?.error(err?.message && /ZIP/.test(err.message) ? err.message : 'Failed to process ZIP file.');
// //         } finally {
// //             setImportingStatus(null);
// //         }
// //     };

// //     const confirmZipImport = async () => {
// //         if (!pendingZipFile) return;
// //         const f = pendingZipFile;
// //         setPendingZipFile(null);
// //         setImportingStatus('Preparing import…');
// //         await yieldToMain();
// //         await processZipBlob(f);
// //     };

// //     const handleGithubImport = async () => {
// //         if (!githubUrl.trim()) return;
// //         try {
// //             setIsFetchingGithub(true);
// //             await measurePerformance('github_import_time', async () => {
// //                 const m = githubUrl.trim().match(/github\.com\/([^\/\s?#]+)\/([^\/\s?#]+)(?:\/tree\/([^\s?#]+))?/);
// //                 if (!m) throw new Error('Invalid GitHub URL.');
// //                 const user = m[1]; const repo = m[2].replace(/\.git$/, ''); const branch = m[3];
// //                 const r = await fetch(`https://api.github.com/repos/${user}/${repo}/zipball${branch ? `/${branch}` : ''}`);
// //                 if (r.status === 403 || r.status === 429) throw new Error('GitHub rate limit reached. Try again in a few minutes.');
// //                 if (!r.ok) throw new Error('Could not fetch repo. Ensure it is public.');
// //                 const blob = await r.blob();
// //                 setShowGithubModal(false); setGithubUrl(''); setPendingZipFile(blob);
// //             }, { githubUrl, blockId: safeBlockId });
// //         } catch (err: any) {
// //             reportSandboxCrash('GithubImportError', err.message || 'Failed to pull GitHub repo', err.stack, { githubUrl });
// //             toast?.error(err.message || 'Failed to import from GitHub.');
// //         } finally { setIsFetchingGithub(false); }
// //     };

// //     const handleDownloadZip = async () => {
// //         try {
// //             await measurePerformance('zip_export_time', async () => {
// //                 const zip = new JSZip();
// //                 const files = Object.keys(latestFrontendFilesRef.current).length > 0 ? latestFrontendFilesRef.current : lockedFiles;
// //                 Object.entries(files).forEach(([p, c]) => {
// //                     if (isSensitivePath(p) && envConsentRef.current[p] === 'local') return;
// //                     if (canonicalKeysRef.current.has(p)) {
// //                         const cp = p.startsWith('/') ? p.substring(1) : p;
// //                         if (typeof c === 'string' && c.startsWith(BASE64_PREFIX)) zip.file(cp, c.substring(BASE64_PREFIX.length), { base64: true });
// //                         else zip.file(cp, c as string);
// //                     }
// //                 });
// //                 const url = URL.createObjectURL(await zip.generateAsync({ type: 'blob' }));
// //                 const a = document.createElement('a'); a.href = url; a.download = `codetribe_project_${safeBlockId}.zip`;
// //                 document.body.appendChild(a); a.click(); document.body.removeChild(a);
// //                 setTimeout(() => URL.revokeObjectURL(url), 10000);
// //                 toast?.success('Project Downloaded Successfully!');
// //             }, { blockId: safeBlockId });
// //         } catch (err: any) {
// //             reportSandboxCrash('ZipExportError', err.message || 'Failed to package ZIP', err.stack, { blockId: block.id });
// //             toast?.error('Failed to generate ZIP download.');
// //         }
// //     };

// //     const containerStyle: React.CSSProperties = useMemo(() => isMaximized ? {
// //         position: 'fixed', top: 0, left: 0, right: 0, bottom: 0, width: '100vw', height: '100dvh',
// //         zIndex: MAX_LAYER,
// //         overflow: 'hidden', background: VS.editorBg, display: 'flex', flexDirection: 'column', margin: 0, padding: 0, boxSizing: 'border-box',
// //     } : {
// //         position: 'relative', width: '100%', height, marginTop: '1rem', border: `1px solid ${VS.borderStrong}`, borderRadius: 8,
// //         overflow: 'hidden', background: VS.editorBg, display: 'flex', flexDirection: 'column', minWidth: 0,
// //         isolation: 'isolate', boxSizing: 'border-box',
// //     }, [isMaximized, height]);

// //     const paletteCommands: PaletteCmd[] = useMemo(() => [
// //         { id: 'run', label: 'Run Code', category: 'IDE', shortcut: 'Ctrl+Enter', run: handleRunCode },
// //         { id: 'push', label: 'Push to Daytona', category: 'IDE', shortcut: 'Ctrl+Shift+G', run: pushToDaytona },
// //         { id: 'save', label: 'Save Now', category: 'File', shortcut: 'Ctrl+S', run: handleSave },
// //         { id: 'importzip', label: 'Import ZIP…', category: 'File', run: handleZipImportClick },
// //         { id: 'importgh', label: 'Import from GitHub…', category: 'File', run: () => setShowGithubModal(true) },
// //         { id: 'exportzip', label: 'Export Project ZIP', category: 'File', run: handleDownloadZip },
// //         { id: 'toggleterm', label: 'Toggle Terminal', category: 'View', shortcut: 'Ctrl+`', run: toggleTerminal },
// //         { id: 'toggleside', label: 'Toggle Sidebar', category: 'View', shortcut: 'Ctrl+B', run: toggleSideCollapsed },
// //         { id: 'resetlayout', label: 'Reset Panel Sizes', category: 'View', run: () => { sideSplit.reset(); rightSplit.reset(); bottomSplit.reset(); } },
// //         { id: 'fullscreen', label: isMaximized ? 'Exit Fullscreen' : 'Enter Fullscreen', category: 'View', run: () => setIsMaximized(v => !v) },
// //         // eslint-disable-next-line react-hooks/exhaustive-deps
// //     ], [handleRunCode, pushToDaytona, handleSave, handleDownloadZip, toggleTerminal, toggleSideCollapsed, isMaximized, sideSplit.reset, rightSplit.reset, bottomSplit.reset]);

// //     const menus: MenuDef[] = [
// //         {
// //             label: 'File', items: [
// //                 { label: 'Save', shortcut: 'Ctrl+S', onClick: handleSave },
// //                 { label: 'Import ZIP…', onClick: handleZipImportClick, disabled: readOnly },
// //                 { label: 'Import from GitHub…', onClick: () => setShowGithubModal(true), disabled: readOnly },
// //                 { label: 'Export Project ZIP', onClick: handleDownloadZip },
// //             ],
// //         },
// //         {
// //             label: 'View', items: [
// //                 { label: 'Toggle Sidebar', shortcut: 'Ctrl+B', onClick: toggleSideCollapsed },
// //                 { label: 'Toggle Terminal', shortcut: 'Ctrl+`', onClick: toggleTerminal },
// //                 { label: 'Reset Panel Sizes', onClick: () => { sideSplit.reset(); rightSplit.reset(); bottomSplit.reset(); } },
// //                 { label: isMaximized ? 'Exit Fullscreen' : 'Fullscreen IDE', onClick: () => setIsMaximized(v => !v) },
// //             ],
// //         },
// //         {
// //             label: 'Run', items: [
// //                 { label: 'Run Code', shortcut: 'Ctrl+Enter', onClick: handleRunCode },
// //                 { label: 'Show Terminal', shortcut: 'Ctrl+`', onClick: handleOpenTerminal },
// //                 { label: 'Push to Daytona', shortcut: 'Ctrl+Shift+G', onClick: pushToDaytona, disabled: readOnly },
// //             ]
// //         },
// //         { label: 'Help', items: [{ label: 'Command Palette', shortcut: 'Ctrl+Shift+P', onClick: () => setCmdOpen(true) }] },
// //     ];

// //     const previewSrc = executionEngine !== 'local-browser' ? (previewUrl || cloudPreview?.url || null) : null;
// //     const previewSrcDoc = executionEngine === 'local-browser' ? localHtmlSrcDoc : undefined;
// //     const isRunningAny = (executionEngine === 'daytona' && isPushingDaytona) || (executionEngine === 'webcontainer' && isStartingServer);

// //     const terminalPanelStyle: React.CSSProperties = !isTerminalOpen ? { display: 'none' } : previewFullscreen ? {
// //         position: 'fixed', bottom: 12, left: '50%', transform: 'translateX(-50%)',
// //         width: 'min(1100px, 94vw)', height: 240, zIndex: MAX_LAYER,
// //         background: VS.sidebarBg, border: `1px solid ${VS.borderStrong}`, borderRadius: 6,
// //         boxShadow: '0 8px 24px rgba(0,0,0,0.6)', overflow: 'hidden',
// //         display: 'flex', flexDirection: 'column',
// //     } : {
// //         display: 'flex', flexDirection: 'column', flexShrink: 0, background: VS.sidebarBg, overflow: 'hidden', minWidth: 0,
// //         height: termCollapsed ? 28 : bottomSplit.size,
// //         maxHeight: termCollapsed ? 28 : 'calc(100% - 140px)',
// //     };

// //     const headerNode = (
// //         <>
// //             <Menubar menus={menus} onCommandPalette={() => setCmdOpen(true)} rightSlot={
// //                 <>
// //                     <button onClick={handleRunCode} disabled={!bootComplete || isRunningAny}
// //                         title="Run Code (Ctrl+Enter)"
// //                         style={{ background: '#94c73d', border: 'none', color: '#073f4e', cursor: (!bootComplete || isRunningAny) ? 'wait' : 'pointer', padding: '3px 10px', borderRadius: 3, fontSize: 11.5, fontWeight: 800, display: 'flex', alignItems: 'center', gap: 5, flexShrink: 0, opacity: bootComplete ? 1 : 0.6 }}>
// //                         {isRunningAny ? <Loader2 size={12} className="mlab-spin" /> : <Play size={12} fill="#073f4e" />}
// //                         <span className="ap-hide-mobile">{isRunningAny ? 'Running…' : 'Run'}</span>
// //                     </button>
// //                     {!readOnly && (
// //                         <button onClick={pushToDaytona} disabled={!bootComplete || isPushingDaytona} title="Push to Daytona (Ctrl+Shift+G)"
// //                             style={{ background: VS.borderStrong, border: `1px solid ${VS.border}`, color: VS.text, cursor: (!bootComplete || isPushingDaytona) ? 'wait' : 'pointer', padding: '3px 10px', borderRadius: 3, fontSize: 11.5, fontWeight: 600, display: 'flex', alignItems: 'center', gap: 5, flexShrink: 0, opacity: bootComplete ? 1 : 0.6 }}>
// //                             {isPushingDaytona ? <Loader2 size={12} className="mlab-spin" /> : <CloudUpload size={12} color="#94c73d" />}
// //                             <span className="ap-hide-mobile">{isPushingDaytona ? 'Pushing…' : queuedDaytonaPush ? 'Queued' : 'Push'}</span>
// //                         </button>
// //                     )}
// //                     <button onClick={() => setIsMaximized(v => !v)} title={isMaximized ? 'Exit fullscreen' : 'Fullscreen'} aria-label="Toggle fullscreen IDE"
// //                         style={{ background: 'transparent', border: 'none', color: VS.text, cursor: 'pointer', padding: 4, display: 'flex', alignItems: 'center', flexShrink: 0 }}>
// //                         {isMaximized ? <Minimize size={14} /> : <Maximize size={14} />}
// //                     </button>
// //                 </>
// //             } />
// //             {!isOnline && (
// //                 <div style={{ background: '#fef3c7', color: '#92400e', padding: '3px 12px', fontSize: 11, fontWeight: 600, display: 'flex', alignItems: 'center', gap: 6, flexShrink: 0 }}>
// //                     <WifiOff size={11} /> You are offline — drafts are saving locally and will sync when you reconnect.
// //                 </div>
// //             )}
// //             {readOnly && (
// //                 <div style={{ background: '#ef4444', color: '#fff', padding: '3px 12px', fontSize: 11, fontWeight: 600, flexShrink: 0 }}>
// //                     GRADING MODE — editor is locked for review only.
// //                 </div>
// //             )}
// //         </>
// //     );

// //     const bootHeaderNode = (
// //         <div style={{ background: VS.menubarBg, color: VS.text, padding: '0 16px', height: 30, display: 'flex', alignItems: 'center', gap: 8, fontSize: 12.5, borderBottom: `1px solid ${VS.editorBg}`, flexShrink: 0 }}>
// //             <Loader2 size={14} className="mlab-spin" />
// //             <span>Loading project…</span>
// //         </div>
// //     );

// //     const bootSpinnerNode = (
// //         <div style={{ flex: 1, display: 'flex', flexDirection: 'column', alignItems: 'center', justifyContent: 'center', gap: 16, background: VS.editorBg, minHeight: 200 }}>
// //             <Loader2 size={42} className="mlab-spin" style={{ color: VS.accent }} />
// //             <div style={{ color: VS.textBright, fontSize: 15, fontWeight: 600 }}>Loading your project…</div>
// //             <div style={{ color: VS.textDim, fontSize: 12.5, textAlign: 'center', maxWidth: 360, lineHeight: 1.5 }}>
// //                 Fetching your most recent code from the cloud. The editor will open as soon as it arrives.
// //             </div>
// //         </div>
// //     );

// //     const sidebarWidthCss = sideSplit.collapsed ? 0 : sideSplit.size;

// //     return (
// //         <div ref={containerRef} className={anyDragging ? 'mlab-dragging' : undefined} style={containerStyle}>
// //             <style>{`
// //                 @keyframes spin { to { transform: rotate(360deg); } }
// //                 .mlab-spin { animation: spin 1s linear infinite; }

// //                 /* ── Sashes: 1px visible line, 9px invisible hit area, VS Code style hover ── */
// //                 .mlab-sash { position: relative; flex: 0 0 auto; z-index: 30; touch-action: none; outline: none; background: transparent; }
// //                 .mlab-sash-x { width: 1px; cursor: col-resize; }
// //                 .mlab-sash-y { height: 1px; cursor: row-resize; }
// //                 .mlab-sash::after { content: ''; position: absolute; }
// //                 .mlab-sash-x::after { top: 0; bottom: 0; left: -4px; width: 9px; }
// //                 .mlab-sash-y::after { left: 0; right: 0; top: -4px; height: 9px; }
// //                 .mlab-sash::before { content: ''; position: absolute; background: ${VS.borderStrong}; transition: background 100ms linear; }
// //                 .mlab-sash-x::before { top: 0; bottom: 0; left: 0; width: 1px; }
// //                 .mlab-sash-y::before { left: 0; right: 0; top: 0; height: 1px; }
// //                 .mlab-sash:hover::before { background: ${VS.accent}; transition-delay: 150ms; }
// //                 .mlab-sash-x:hover::before, .mlab-sash-x.active::before, .mlab-sash-x:focus-visible::before { left: -1px; width: 3px; }
// //                 .mlab-sash-y:hover::before, .mlab-sash-y.active::before, .mlab-sash-y:focus-visible::before { top: -1px; height: 3px; }
// //                 .mlab-sash.active::before, .mlab-sash:focus-visible::before { background: ${VS.accent}; transition-delay: 0s; }

// //                 /* While dragging, iframes must not swallow pointer events. */
// //                 .mlab-dragging iframe { pointer-events: none !important; }
// //                 .mlab-dragging { user-select: none; }

// //                 .mlab-tab:hover .mlab-tab-close { opacity: 1 !important; }
// //                 .mlab-tab-close:hover { background: rgba(255,255,255,0.12) !important; border-radius: 3px; }

// //                 .sp-wrapper {
// //                     display: flex !important; flex-direction: column !important; flex: 1 1 0% !important;
// //                     height: 100% !important; max-height: 100% !important; min-height: 0 !important;
// //                     width: 100% !important; max-width: 100% !important; min-width: 0 !important; overflow: hidden !important;
// //                 }
// //                 .sp-layout, .sp-stack {
// //                     height: 100% !important; max-height: 100% !important; min-height: 0 !important;
// //                     width: 100% !important; max-width: 100% !important; min-width: 0 !important; overflow: hidden !important;
// //                 }
// //                 .sp-editor, .sp-code-editor { height: 100% !important; width: 100% !important; max-width: 100% !important; min-width: 0 !important; }
// //                 .sp-tabs { display: none !important; }
// //             `}</style>

// //             <input id="mlab-zip-import" type="file" accept=".zip" hidden onChange={handleFileSelect} />

// //             {bootComplete ? headerNode : bootHeaderNode}

// //             {bootComplete ? (
// //                 <SandpackProvider
// //                     key={runId}
// //                     template={resolveSandpackTemplate(template)}
// //                     files={lockedFiles}
// //                     theme="dark"
// //                     options={{ autorun: false, autoReload: false }}
// //                 >
// //                     {/* Vertical stack: [main row] / sash / [terminal] */}
// //                     <div ref={bottomSplit.containerRef} style={{ flex: 1, display: 'flex', flexDirection: 'column', minHeight: 0, minWidth: 0 }}>

// //                         {/* MAIN ROW: activity bar | sidebar | sash | (editor | sash | preview) */}
// //                         <div ref={sideSplit.containerRef} style={{ flex: '1 1 0', display: 'flex', minHeight: 120, minWidth: 0, overflow: 'hidden' }}>
// //                             <ActivityBar
// //                                 active={activeView}
// //                                 panelOpen={sidebarOpen}
// //                                 onChange={(v) => {
// //                                     if (v === activeView && sidebarOpen) setSideCollapsed(true);
// //                                     else { setActiveView(v); setSideCollapsed(false); }
// //                                 }}
// //                             />

// //                             <div style={{ width: sidebarWidthCss, maxWidth: 'calc(100% - 48px - 280px)', flex: '0 0 auto', minWidth: 0, display: sidebarOpen ? 'flex' : 'none', flexDirection: 'column', overflow: 'hidden', background: VS.sidebarBg }}>
// //                                 {activeView === 'explorer' && (
// //                                     <Explorer readOnly={readOnly} activeFile={activeTab} onOpen={handleOpenFile} onAddTab={handleAddTab} onRemoveTab={handleRemoveTab} onRenameTab={handleRenameTab} onFileOpsNotify={handleFileOpsNotify} onSensitiveFileDetected={queueEnvConsent} notify={notify} />
// //                                 )}
// //                                 {activeView === 'search' && <SearchView onOpen={handleOpenFile} />}
// //                                 {activeView === 'scm' && <SCMView onPush={pushToDaytona} isPushing={isPushingDaytona} />}
// //                                 {activeView === 'run' && <RunView onRun={handleRunCode} onShowTerminal={handleOpenTerminal} />}
// //                             </div>
// //                             <Sash axis="x" dragging={sideSplit.dragging} handleProps={sideSplit.handleProps} label="Resize sidebar" />

// //                             <div style={{ flex: 1, minWidth: 0, display: 'flex', flexDirection: 'column', overflow: 'hidden' }}>
// //                                 <div ref={rightSplit.containerRef} style={{ flex: 1, display: 'flex', minHeight: 0, minWidth: 0, overflow: 'hidden' }}>

// //                                     {/* EDITOR COLUMN */}
// //                                     <div style={{ flex: '1 1 0', minWidth: 0, display: 'flex', flexDirection: 'column', overflow: 'hidden' }}>
// //                                         <EditorTabs open={openTabs} active={activeTab} onSelect={setActiveTab} onClose={handleRemoveTab} />
// //                                         <Breadcrumbs path={activeTab} />
// //                                         <div style={{ flex: 1, minHeight: 0, minWidth: 0, position: 'relative', background: VS.editorBg, overflow: 'hidden', width: '100%' }}>
// //                                             {activeTab ? (
// //                                                 <div style={{ position: 'absolute', inset: 0 }}>
// //                                                     <SandpackCodeEditor showTabs={false} style={{ height: '100%', width: '100%', minWidth: 0 }} readOnly={readOnly} />
// //                                                 </div>
// //                                             ) : (
// //                                                 <div style={{ position: 'absolute', inset: 0, display: 'flex', alignItems: 'center', justifyContent: 'center', flexDirection: 'column', gap: 8, color: VS.textDim, fontSize: 13 }}>
// //                                                     <FilePlus size={32} opacity={0.3} />
// //                                                     <div>Open a file from the Explorer to start editing</div>
// //                                                 </div>
// //                                             )}
// //                                         </div>
// //                                     </div>

// //                                     <Sash axis="x" dragging={rightSplit.dragging} handleProps={rightSplit.handleProps} label="Resize preview" />

// //                                     {/* PREVIEW COLUMN */}
// //                                     <div style={{ width: rightSplit.collapsed ? 0 : rightSplit.size, minWidth: 0, maxWidth: 'calc(100% - 241px)', flex: '0 1 auto', display: 'flex', flexDirection: 'column', overflow: 'hidden', visibility: rightSplit.collapsed ? 'hidden' : 'visible' }}>
// //                                         <PreviewPanel
// //                                             src={previewSrc}
// //                                             srcDoc={previewSrcDoc}
// //                                             reloadKey={iframeKey}
// //                                             onRefresh={() => { setIframeKey(k => k + 1); if (executionEngine === 'local-browser') setLocalHtmlSrcDoc(buildLocalHtmlBundle(latestFrontendFilesRef.current, safeBlockId)); }}
// //                                             onRun={handleRunCode}
// //                                             isRunning={isRunningAny}
// //                                             statusText={statusText}
// //                                             onFullscreenChange={setPreviewFullscreen}
// //                                             header={headerNode}
// //                                         />
// //                                     </div>
// //                                 </div>
// //                             </div>
// //                         </div>

// //                         {/* TERMINAL */}
// //                         {isTerminalOpen && !previewFullscreen && (
// //                             <Sash axis="y" dragging={bottomSplit.dragging} handleProps={bottomSplit.handleProps} label="Resize terminal panel" />
// //                         )}
// //                         <div style={terminalPanelStyle}>
// //                             <div style={{ padding: '0 8px', background: VS.editorBg, display: 'flex', alignItems: 'center', gap: 6, flexShrink: 0, height: 28, width: '100%', boxSizing: 'border-box', overflow: 'hidden' }}>
// //                                 <button onClick={() => { setActiveTerminalTab('logs'); setTermCollapsed(false); }}
// //                                     style={{ background: activeTerminalTab === 'logs' ? VS.borderStrong : 'transparent', border: 'none', color: activeTerminalTab === 'logs' ? VS.textBright : VS.textDim, cursor: 'pointer', display: 'flex', alignItems: 'center', gap: 5, padding: '3px 10px', borderRadius: 3, fontSize: 11.5, fontWeight: 600, flexShrink: 0 }}>
// //                                     <ScrollText size={12} /> Logs
// //                                 </button>
// //                                 <button onClick={() => { setActiveTerminalTab('shell'); setTermCollapsed(false); setTimeout(() => shellXtermRef.current?.focus(), 40); }}
// //                                     style={{ background: activeTerminalTab === 'shell' ? VS.borderStrong : 'transparent', border: 'none', color: activeTerminalTab === 'shell' ? VS.textBright : VS.textDim, cursor: 'pointer', display: 'flex', alignItems: 'center', gap: 5, padding: '3px 10px', borderRadius: 3, fontSize: 11.5, fontWeight: 600, flexShrink: 0 }}>
// //                                     <SquareTerminal size={12} /> Shell
// //                                 </button>

// //                                 <div style={{ width: 1, height: 14, background: VS.borderStrong, margin: '0 2px', flexShrink: 0 }} />

// //                                 {!readOnly && (
// //                                     <>
// //                                         <button
// //                                             onClick={() => sendQuickTerminalCommand('npm install ', false)}
// //                                             title="Install an npm package in Shell"
// //                                             style={{ background: 'transparent', border: `1px solid ${VS.borderStrong}`, color: '#38bdf8', cursor: 'pointer', display: 'flex', alignItems: 'center', gap: 4, padding: '2px 7px', borderRadius: 3, fontSize: 11, flexShrink: 0, whiteSpace: 'nowrap' }}
// //                                         >
// //                                             <PackagePlus size={11} /> npm install
// //                                         </button>
// //                                         <button
// //                                             onClick={() => sendQuickTerminalCommand('npm run dev', true)}
// //                                             title="Start dev server / run project"
// //                                             style={{ background: 'transparent', border: `1px solid ${VS.borderStrong}`, color: '#94c73d', cursor: 'pointer', display: 'flex', alignItems: 'center', gap: 4, padding: '2px 7px', borderRadius: 3, fontSize: 11, flexShrink: 0, whiteSpace: 'nowrap' }}
// //                                         >
// //                                             <Play size={10} /> npm run dev
// //                                         </button>
// //                                     </>
// //                                 )}
// //                                 <button
// //                                     onClick={() => sendQuickTerminalCommand('help', true)}
// //                                     title="Show terminal commands & instructions"
// //                                     style={{ background: 'transparent', border: 'none', color: VS.textDim, cursor: 'pointer', display: 'flex', alignItems: 'center', gap: 4, padding: '2px 6px', borderRadius: 3, fontSize: 11, flexShrink: 0 }}
// //                                 >
// //                                     <HelpCircle size={12} /> Help
// //                                 </button>

// //                                 <div style={{ flex: 1 }} />
// //                                 <button
// //                                     onClick={() => {
// //                                         if (activeTerminalTab === 'logs') debugXtermRef.current?.clear();
// //                                         else shellXtermRef.current?.clear();
// //                                     }}
// //                                     title="Clear active terminal" aria-label="Clear active terminal"
// //                                     style={{ background: 'transparent', border: 'none', color: VS.textDim, cursor: 'pointer', display: 'flex', padding: 3 }}
// //                                 >
// //                                     <Trash2 size={12} />
// //                                 </button>
// //                                 <button onClick={toggleTermCollapsed} title={termCollapsed ? 'Expand' : 'Collapse'} aria-label={termCollapsed ? 'Expand terminal' : 'Collapse terminal'} style={{ background: 'transparent', border: 'none', color: VS.textDim, cursor: 'pointer', display: 'flex', padding: 3 }}>
// //                                     {termCollapsed ? <ChevronUp size={14} /> : <ChevronDown size={14} />}
// //                                 </button>
// //                                 <button onClick={() => setIsTerminalOpen(false)} title="Close Panel" aria-label="Close terminal panel" style={{ background: 'transparent', border: 'none', color: VS.textDim, cursor: 'pointer', display: 'flex', padding: 3 }}>
// //                                     <X size={14} />
// //                                 </button>
// //                             </div>
// //                             <div
// //                                 onClick={() => activeTerminalTab === 'shell' && shellXtermRef.current?.focus()}
// //                                 style={{ flex: 1, position: 'relative', overflow: 'hidden', minHeight: 0, display: termCollapsed ? 'none' : 'block', width: '100%' }}
// //                             >
// //                                 <div style={{ position: 'absolute', inset: 0, padding: 8, background: '#0f172a', visibility: activeTerminalTab === 'logs' ? 'visible' : 'hidden', pointerEvents: activeTerminalTab === 'logs' ? 'auto' : 'none' }}>
// //                                     <div ref={debugTerminalRef} style={{ width: '100%', height: '100%', minHeight: 10, display: 'block' }} />
// //                                 </div>
// //                                 <div style={{ position: 'absolute', inset: 0, padding: 8, background: '#0f172a', visibility: activeTerminalTab === 'shell' ? 'visible' : 'hidden', pointerEvents: activeTerminalTab === 'shell' ? 'auto' : 'none' }}>
// //                                     <div ref={shellTerminalRef} style={{ width: '100%', height: '100%', minHeight: 10, display: 'block' }} />
// //                                 </div>
// //                             </div>
// //                         </div>
// //                     </div>

// //                     <ActiveFileSync path={activeTab} installPkgRef={installPkgRef} />
// //                     {!readOnly && wcReady && <WebContainerSyncBridge wcInstance={wcInstance} blockId={safeBlockId} canonicalKeysRef={canonicalKeysRef} onSensitiveFileDetected={queueEnvConsent} readOnly={readOnly} />}
// //                     <StateHarvester
// //                         readOnly={readOnly}
// //                         onChange={handleFilesChange}
// //                         onLiveFiles={handleLiveFilesUpdate}
// //                         envConsentRef={envConsentRef}
// //                     />
// //                 </SandpackProvider>
// //             ) : bootSpinnerNode}

// //             <StatusBar
// //                 engine={executionEngine}
// //                 online={isOnline}
// //                 bootComplete={bootComplete}
// //                 loadingCloud={loadingCloudSnapshot}
// //                 saving={saving}
// //                 saved={justSaved}
// //                 dirty={dirty}
// //                 port={assignedPort}
// //                 files={Object.keys(latestFrontendFilesRef.current).length}
// //                 isTerminalOpen={isTerminalOpen}
// //                 onToggleTerminal={toggleTerminal}
// //             />

// //             <CommandPalette open={cmdOpen} commands={paletteCommands} onClose={() => setCmdOpen(false)} />

// //             {/* IMPORT PROCESSING OVERLAY */}
// //             {importingStatus && createPortal(
// //                 <div style={{ position: 'fixed', inset: 0, zIndex: MAX_LAYER, background: 'rgba(15, 23, 42, 0.88)', display: 'flex', alignItems: 'center', justifyContent: 'center' }}>
// //                     <div role="status" aria-live="polite" style={{ background: VS.sidebarBg, border: `1px solid ${VS.borderStrong}`, borderTop: '4px solid #94c73d', borderRadius: 8, width: '100%', maxWidth: 400, padding: 28, textAlign: 'center', boxShadow: '0 25px 50px rgba(0,0,0,0.6)' }}>
// //                         <Loader2 size={36} className="mlab-spin" color="#94c73d" style={{ margin: '0 auto 14px' }} />
// //                         <div style={{ color: '#f8fafc', fontSize: 16, fontWeight: 700, marginBottom: 6 }}>
// //                             Importing Project
// //                         </div>
// //                         <div style={{ color: '#94a3b8', fontSize: 13 }}>
// //                             {importingStatus}
// //                         </div>
// //                     </div>
// //                 </div>,
// //                 portalTarget || document.body
// //             )}

// //             {/* ENV CONSENT MODAL */}
// //             {pendingEnvQueue.length > 0 && createPortal(
// //                 <div style={{ position: 'fixed', inset: 0, zIndex: MAX_LAYER, background: 'rgba(15, 23, 42, 0.85)', display: 'flex', alignItems: 'center', justifyContent: 'center' }}>
// //                     <div role="dialog" aria-modal="true" style={{ background: VS.sidebarBg, border: `1px solid ${VS.borderStrong}`, borderRadius: 8, width: '100%', maxWidth: 480, padding: 24, boxShadow: '0 25px 50px rgba(0,0,0,0.5)' }}>
// //                         <div style={{ display: 'flex', alignItems: 'center', gap: 10, marginBottom: 12 }}>
// //                             <div style={{ background: '#fef3c7', padding: 8, borderRadius: 6 }}><ShieldAlert size={22} color="#d97706" /></div>
// //                             <h3 style={{ margin: 0, color: '#f8fafc', fontSize: 18, textTransform: 'uppercase' }}>Sensitive File Detected</h3>
// //                         </div>
// //                         <p style={{ color: '#cbd5e1', fontSize: 14, lineHeight: 1.5, marginBottom: 16 }}>
// //                             You created or imported <strong style={{ color: '#38bdf8' }}>"{pendingEnvQueue[0].path}"</strong>, which may contain secrets.
// //                         </p>
// //                         <div style={{ background: '#0f172a', padding: 12, border: `1px solid ${VS.borderStrong}`, borderRadius: 6, marginBottom: 20, fontSize: 12.5, color: '#94a3b8', lineHeight: 1.5 }}>
// //                             <div style={{ color: '#f8fafc', fontWeight: 'bold', marginBottom: 4 }}>How should this file be saved?</div>
// //                             <ul style={{ margin: '4px 0 0 16px', padding: 0 }}>
// //                                 <li><strong style={{ color: '#38bdf8' }}>Save to Database:</strong> Store in Firestore (visible to assessors).</li>
// //                                 <li><strong style={{ color: '#e2e8f0' }}>Keep Local Only:</strong> Saved in this browser only.</li>
// //                             </ul>
// //                         </div>
// //                         <div style={{ display: 'flex', gap: 10, justifyContent: 'flex-end' }}>
// //                             <button onClick={() => resolveEnvConsent('local')} style={{ padding: '8px 16px', background: 'transparent', color: '#94a3b8', border: `1px solid ${VS.borderStrong}`, cursor: 'pointer', fontWeight: 'bold', fontSize: 13, borderRadius: 4 }}>Keep Local Only</button>
// //                             <button onClick={() => resolveEnvConsent('saved')} style={{ padding: '8px 16px', background: '#38bdf8', color: '#0f172a', border: 'none', cursor: 'pointer', fontWeight: 'bold', fontSize: 13, borderRadius: 4 }}>Save to Database</button>
// //                         </div>
// //                     </div>
// //                 </div>,
// //                 portalTarget || document.body
// //             )}

// //             {/* GITHUB MODAL */}
// //             {showGithubModal && createPortal(
// //                 <div style={{ position: 'fixed', inset: 0, zIndex: MAX_LAYER, background: 'rgba(15, 23, 42, 0.8)', display: 'flex', alignItems: 'center', justifyContent: 'center' }}
// //                     onKeyDown={(e) => { if (e.key === 'Escape' && !isFetchingGithub) setShowGithubModal(false); if (e.key === 'Enter' && githubUrl && !isFetchingGithub) handleGithubImport(); }}>
// //                     <div role="dialog" aria-modal="true" style={{ background: VS.sidebarBg, padding: 24, borderRadius: 8, width: '100%', maxWidth: 420, border: `1px solid ${VS.borderStrong}`, boxShadow: '0 25px 50px rgba(0,0,0,0.5)' }}>
// //                         <h3 style={{ color: '#fff', margin: '0 0 10px 0', display: 'flex', alignItems: 'center', gap: 8 }}><Github size={20} /> Import from GitHub</h3>
// //                         <p style={{ color: '#94a3b8', fontSize: 13, marginBottom: 15 }}>Enter a public GitHub repo URL. This will overwrite your current project.</p>
// //                         <input autoFocus type="text" placeholder="https://github.com/user/repo" value={githubUrl} onChange={(e) => setGithubUrl(e.target.value)}
// //                             style={{ width: '100%', boxSizing: 'border-box', padding: 10, background: VS.editorBg, border: `1px solid ${VS.borderStrong}`, color: '#fff', borderRadius: 4, marginBottom: 20, fontSize: 14, outline: 'none' }} />
// //                         <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 10 }}>
// //                             <button onClick={() => setShowGithubModal(false)} disabled={isFetchingGithub} style={{ padding: '8px 16px', background: 'transparent', color: '#cbd5e1', border: 'none', cursor: 'pointer', fontWeight: 'bold' }}>Cancel</button>
// //                             <button onClick={handleGithubImport} disabled={isFetchingGithub || !githubUrl} style={{ padding: '8px 16px', background: '#3b82f6', color: '#fff', border: 'none', borderRadius: 4, cursor: 'pointer', fontWeight: 'bold', display: 'flex', alignItems: 'center', gap: 6, opacity: (isFetchingGithub || !githubUrl) ? 0.5 : 1 }}>
// //                                 {isFetchingGithub ? <Loader2 size={14} className="mlab-spin" /> : <Download size={14} />}
// //                                 {isFetchingGithub ? 'Pulling...' : 'Import Repo'}
// //                             </button>
// //                         </div>
// //                     </div>
// //                 </div>,
// //                 portalTarget || document.body
// //             )}

// //             {/* ZIP OVERWRITE CONFIRMATION */}
// //             {pendingZipFile && createPortal(
// //                 <div style={{ position: 'fixed', inset: 0, zIndex: MAX_LAYER, background: 'rgba(15, 23, 42, 0.8)', display: 'flex', alignItems: 'center', justifyContent: 'center' }}
// //                     onKeyDown={(e) => { if (e.key === 'Escape') setPendingZipFile(null); }}>
// //                     <div role="alertdialog" aria-modal="true" style={{ background: 'white', borderRadius: 8, width: '100%', maxWidth: 420, borderTop: '5px solid #d97706', boxShadow: '0 25px 50px rgba(0,0,0,0.5)', overflow: 'hidden' }}>
// //                         <div style={{ padding: '24px 24px 16px', textAlign: 'center', background: '#fffbeb', borderBottom: '1px solid #fde68a' }}>
// //                             <div style={{ display: 'inline-flex', padding: 12, background: 'white', border: '1px solid #d97706', borderRadius: 4, marginBottom: 12 }}><AlertTriangle size={28} color="#d97706" /></div>
// //                             <div style={{ fontSize: 12, fontWeight: 'bold', color: '#d97706', letterSpacing: '0.1em', textTransform: 'uppercase' }}>WARNING</div>
// //                         </div>
// //                         <div style={{ padding: 24, textAlign: 'center' }}>
// //                             <h3 style={{ margin: '0 0 12px 0', color: '#0f172a', fontSize: 18, textTransform: 'uppercase' }}>Overwrite Existing Code?</h3>
// //                             <p style={{ margin: '0 0 24px 0', fontSize: 14, color: '#475569', lineHeight: 1.5 }}>Importing this ZIP will completely replace your current project files. This action cannot be undone.</p>
// //                             <div style={{ display: 'flex', gap: 12, justifyContent: 'center' }}>
// //                                 <button autoFocus onClick={() => setPendingZipFile(null)} style={{ flex: 1, padding: '10px 16px', background: 'white', color: '#64748b', border: '1px solid #cbd5e1', cursor: 'pointer', fontWeight: 'bold', borderRadius: 4, textTransform: 'uppercase' }}>Cancel</button>
// //                                 <button onClick={confirmZipImport} style={{ flex: 1, padding: '10px 16px', background: '#d97706', color: 'white', border: 'none', borderRadius: 4, cursor: 'pointer', fontWeight: 'bold', textTransform: 'uppercase' }}>Yes, Import</button>
// //                             </div>
// //                         </div>
// //                     </div>
// //                 </div>,
// //                 portalTarget || document.body
// //             )}
// //         </div>
// //     );
// // };

// // export default CodeSandboxPlayer;


// // // // src/components/common/CodeSandboxPlayer/CodeSandboxPlayer.tsx

// // // import React, { useState, useEffect, useLayoutEffect, useRef, useMemo, useCallback } from 'react';
// // // import {
// // //     Play, Loader2, Trash2, Pencil, FilePlus, Download, Github,
// // //     RefreshCw, AlertTriangle, ScrollText, SquareTerminal,
// // //     ShieldAlert, CloudUpload, WifiOff, Cpu, Cloud, Files, Search, GitBranch,
// // //     ChevronRight, ChevronDown, ChevronUp, FolderPlus, FileJson, FileImage,
// // //     FileText, FileType2, FileLock, FileCog, Folder, FolderOpen, X, Wifi,
// // //     CheckCircle2, Smartphone, Tablet, Monitor, RotateCw,
// // //     Copy, Maximize2, Minimize2, Maximize, Minimize, PackagePlus, HelpCircle,
// // // } from 'lucide-react';
// // // import {
// // //     SandpackProvider, SandpackCodeEditor, useSandpack,
// // // } from "@codesandbox/sandpack-react";
// // // import { useToast } from '../Toast/Toast';
// // // import JSZip from 'jszip';
// // // import { Terminal } from 'xterm';
// // // import { FitAddon } from 'xterm-addon-fit';
// // // import 'xterm/css/xterm.css';
// // // import { getWebContainer } from './webcontainerManager';
// // // import type { FileSystemTree, WebContainer, WebContainerProcess } from '@webcontainer/api';
// // // import { createPortal } from 'react-dom';
// // // import { collection, addDoc, serverTimestamp } from 'firebase/firestore';
// // // import { getAnalytics, logEvent } from 'firebase/analytics';
// // // import { trace } from 'firebase/performance';
// // // import { getStorage, ref as fbStorageRef, getBytes } from 'firebase/storage';
// // // import { getFunctions, httpsCallable } from 'firebase/functions';
// // // import { db, perf } from '../../../lib/firebase';

// // // // ════════════════════════════════════════════════════════════════════════════
// // // // TYPES
// // // // ════════════════════════════════════════════════════════════════════════════
// // // export interface SandboxFileMap { [path: string]: string; }
// // // export interface SandboxBlock {
// // //     id: string; title?: string; template?: string; question?: string;
// // //     initialFiles?: SandboxFileMap; initialFilesStoragePath?: string;
// // // }
// // // export interface SandboxAnswerPayload {
// // //     snapshot?: string | SandboxFileMap;
// // //     dependencies?: Record<string, string>;
// // //     immediate?: boolean; lastSavedAt?: string; storagePath?: string;
// // // }
// // // export interface CodeSandboxPlayerProps {
// // //     block: SandboxBlock;
// // //     learnerAns: SandboxAnswerPayload | null | undefined;
// // //     onChange?: (answer: SandboxAnswerPayload) => void | Promise<void>;
// // //     readOnly?: boolean;
// // //     portalTarget?: HTMLElement;
// // //     submissionId?: string;
// // //     /** Height of the inline (non-maximized) IDE. Default 750px. */
// // //     height?: number | string;
// // // }
// // // type ExecutionEngine = 'local-browser' | 'webcontainer' | 'daytona';

// // // const MAX_LAYER = 2147483647;

// // // // ════════════════════════════════════════════════════════════════════════════
// // // // INDEXEDDB OFFLINE DRAFT STORE
// // // // ════════════════════════════════════════════════════════════════════════════
// // // const IDB_NAME = 'mlab_offline_sandboxes';
// // // const IDB_STORE = 'drafts';
// // // const openDraftDb = (): Promise<IDBDatabase | null> =>
// // //     new Promise((resolve) => {
// // //         if (typeof indexedDB === 'undefined') return resolve(null);
// // //         try {
// // //             const req = indexedDB.open(IDB_NAME, 1);
// // //             req.onupgradeneeded = () => {
// // //                 if (!req.result.objectStoreNames.contains(IDB_STORE)) req.result.createObjectStore(IDB_STORE);
// // //             };
// // //             req.onsuccess = () => resolve(req.result);
// // //             req.onerror = () => resolve(null);
// // //         } catch { resolve(null); }
// // //     });
// // // const saveOfflineDraft = async (key: string, payload: { files: Record<string, string>; dirty: boolean; updatedAt: string }): Promise<void> => {
// // //     const idb = await openDraftDb(); if (!idb) return;
// // //     return new Promise((resolve) => {
// // //         try {
// // //             const tx = idb.transaction(IDB_STORE, 'readwrite');
// // //             tx.objectStore(IDB_STORE).put(payload, key);
// // //             tx.oncomplete = () => { idb.close(); resolve(); };
// // //             tx.onerror = () => { idb.close(); resolve(); };
// // //             tx.onabort = () => { idb.close(); resolve(); };
// // //         } catch { resolve(); }
// // //     });
// // // };
// // // const loadOfflineDraft = async (key: string): Promise<{ files: Record<string, string>; dirty: boolean; updatedAt: string } | null> => {
// // //     const idb = await openDraftDb(); if (!idb) return null;
// // //     return new Promise((resolve) => {
// // //         try {
// // //             const tx = idb.transaction(IDB_STORE, 'readonly');
// // //             const req = tx.objectStore(IDB_STORE).get(key);
// // //             req.onsuccess = () => { idb.close(); resolve(req.result || null); };
// // //             req.onerror = () => { idb.close(); resolve(null); };
// // //         } catch { resolve(null); }
// // //     });
// // // };

// // // // ════════════════════════════════════════════════════════════════════════════
// // // // TELEMETRY (best-effort, rate-limited so a crash loop can't flood Firestore)
// // // // ════════════════════════════════════════════════════════════════════════════
// // // let crashReportsThisSession = 0;
// // // const MAX_CRASH_REPORTS = 25;
// // // const reportSandboxCrash = async (errorName: string, errorMessage: string, errorStack?: string, extraCtx?: Record<string, any>) => {
// // //     if (crashReportsThisSession++ >= MAX_CRASH_REPORTS) return;
// // //     try { const analytics = getAnalytics(); logEvent(analytics, 'exception', { description: `[CodeSandbox:${errorName}] ${errorMessage}`.substring(0, 100), fatal: false }); } catch { }
// // //     try {
// // //         await addDoc(collection(db, 'system_crashes'), {
// // //             errorName: `CodeSandboxPlayer: ${errorName}`, errorMessage: errorMessage || 'Unknown IDE Exception',
// // //             errorStack: errorStack || '', componentStack: 'CodeSandboxPlayer Component', url: window.location.href,
// // //             userAgent: navigator.userAgent, extraContext: extraCtx || {}, timestamp: serverTimestamp(),
// // //             createdAt: new Date().toISOString(),
// // //         });
// // //     } catch { /* telemetry is best-effort */ }
// // // };
// // // const measurePerformance = async <T,>(traceName: string, asyncFn: () => Promise<T>, attributes?: Record<string, string>): Promise<T> => {
// // //     if (!perf) return await asyncFn();
// // //     let customTrace: ReturnType<typeof trace> | null = null;
// // //     try {
// // //         customTrace = trace(perf, traceName);
// // //         if (attributes) Object.entries(attributes).forEach(([k, v]) => { if (v !== undefined && v !== null) customTrace!.putAttribute(k, String(v).slice(0, 100)); });
// // //         customTrace.start();
// // //     } catch { customTrace = null; }
// // //     try { const r = await asyncFn(); try { customTrace?.stop(); } catch { } return r; }
// // //     catch (e: any) { try { customTrace?.putAttribute('has_error', 'true'); customTrace?.stop(); } catch { } throw e; }
// // // };

// // // // ════════════════════════════════════════════════════════════════════════════
// // // // UTILITIES
// // // // ════════════════════════════════════════════════════════════════════════════
// // // const sanitizeBlockId = (id: string | undefined): string => {
// // //     const clean = String(id || '').replace(/[^a-zA-Z0-9_-]/g, '');
// // //     return clean || 'mlab-default';
// // // };
// // // const isSensitivePath = (relPath: string) => {
// // //     const fn = relPath.split('/').filter(Boolean).pop() || '';
// // //     return fn === '.env' || fn.startsWith('.env.');
// // // };
// // // const envConsentKey = (blockId: string, path: string) => `mlab_env_consent_${blockId}_${path}`;
// // // const envContentKey = (blockId: string, path: string) => `mlab_env_local_${blockId}_${path}`;
// // // const loadLocalOnlyEnvFiles = (blockId: string): Record<string, string> => {
// // //     const out: Record<string, string> = {};
// // //     try {
// // //         const prefix = `mlab_env_local_${blockId}_`;
// // //         for (let i = 0; i < localStorage.length; i++) {
// // //             const key = localStorage.key(i)!;
// // //             if (key.startsWith(prefix)) { const p = key.slice(prefix.length); const v = localStorage.getItem(key); if (v !== null) out[p] = v; }
// // //         }
// // //     } catch { }
// // //     return out;
// // // };
// // // const SYNC_IGNORE_SEGMENTS = ['node_modules', '.git', 'dist', '.bin', '.vite', '.cache', '.npm-cache', '__MACOSX'];
// // // const SYNC_IGNORE_FILES = ['package-lock.json', 'yarn.lock', 'pnpm-lock.yaml', '.DS_Store', 'Thumbs.db'];
// // // const SYNC_IGNORE_EXTS = ['.psd', '.ai', '.xd', '.sketch', '.fig', '.pdf', '.mp4', '.mov', '.zip', '.rar', '.tar', '.gz', '.7z'];
// // // const shouldIgnorePath = (relPath: string) => {
// // //     const parts = relPath.split('/').filter(Boolean);
// // //     if (parts.some(p => SYNC_IGNORE_SEGMENTS.includes(p))) return true;
// // //     const fn = parts[parts.length - 1] || '';
// // //     if (fn.startsWith('._')) return true;
// // //     if (SYNC_IGNORE_FILES.includes(fn)) return true;
// // //     if (SYNC_IGNORE_EXTS.some(ext => fn.toLowerCase().endsWith(ext))) return true;
// // //     return false;
// // // };
// // // const makeWellFormed = (str: string): string => {
// // //     if (typeof (str as any).toWellFormed === 'function') return (str as any).toWellFormed();
// // //     return str.replace(/[\uD800-\uDBFF](?![\uDC00-\uDFFF])|([^\uD800-\uDBFF]|^)[\uDC00-\uDFFF]/g, '$1\uFFFD');
// // // };
// // // const BINARY_EXTS = ['.png', '.jpg', '.jpeg', '.gif', '.ico', '.webp', '.woff', '.woff2', '.ttf', '.otf', '.eot', '.mp3', '.mp4', '.pdf'];
// // // const BASE64_PREFIX = '__mlab_base64__';
// // // const decodeBase64ToBytes = (b64: string): Uint8Array => {
// // //     const s = atob(b64); const arr = new Uint8Array(s.length);
// // //     for (let j = 0; j < s.length; j++) arr[j] = s.charCodeAt(j);
// // //     return arr;
// // // };

// // // export const sanitizeProjectFiles = (rawFiles: Record<string, string>): Record<string, string> => {
// // //     if (!rawFiles || typeof rawFiles !== 'object') return {};
// // //     const cleanMap: Record<string, string> = {};
// // //     const validPaths: string[] = [];
// // //     Object.keys(rawFiles).forEach((path) => {
// // //         const normalized = '/' + path.replace(/^\/+/, '').replace(/\/+/g, '/');
// // //         if (shouldIgnorePath(normalized)) return;
// // //         cleanMap[normalized] = rawFiles[path];
// // //         validPaths.push(normalized);
// // //     });
// // //     if (validPaths.length === 0) return {};
// // //     const rootSegments = new Set(validPaths.map((p) => p.split('/').filter(Boolean)[0]));
// // //     let prefixToStrip = '';
// // //     if (rootSegments.size === 1) {
// // //         const single = Array.from(rootSegments)[0];
// // //         const allHaveSub = validPaths.every((p) => { const parts = p.split('/').filter(Boolean); return parts.length > 1 && parts[0] === single; });
// // //         if (allHaveSub) prefixToStrip = `/${single}`;
// // //     }
// // //     const finalMap: Record<string, string> = {};
// // //     Object.keys(cleanMap).forEach((path) => {
// // //         let np = path;
// // //         if (prefixToStrip && np.startsWith(prefixToStrip)) np = np.slice(prefixToStrip.length);
// // //         np = '/' + np.replace(/^\/+/, '').replace(/\/+/g, '/');
// // //         finalMap[np] = cleanMap[path];
// // //     });
// // //     return finalMap;
// // // };

// // // const getRelativePath = (fromFile: string, toFile: string): string => {
// // //     const fromParts = fromFile.split('/').filter(Boolean).slice(0, -1);
// // //     const toParts = toFile.split('/').filter(Boolean);
// // //     while (fromParts.length > 0 && toParts.length > 0 && fromParts[0] === toParts[0]) { fromParts.shift(); toParts.shift(); }
// // //     const up = fromParts.map(() => '..');
// // //     const rel = [...up, ...toParts].join('/');
// // //     return rel.startsWith('.') ? rel : `./${rel}`;
// // // };
// // // const NODE_BUILTINS = new Set(['fs', 'path', 'crypto', 'http', 'https', 'events', 'os', 'util', 'stream', 'url', 'child_process', 'buffer', 'zlib', 'net', 'tls', 'readline', 'assert', 'vm', 'worker_threads', 'process', 'querystring', 'timers', 'dns', 'cluster']);
// // // const discoverPackageDependencies = (files: Record<string, string>): Record<string, string> => {
// // //     const detected: Record<string, string> = {};
// // //     const importRegex = /(?:import|from|require)\s*\(?\s*['"]([^'"\.\/][^'"]*)['"]\s*\)?/g;
// // //     Object.entries(files).forEach(([path, code]) => {
// // //         if (path.includes('.config.') || path.includes('eslint') || path.includes('tailwind') || path.includes('postcss') || path.endsWith('.d.ts')) return;
// // //         if (!/\.(jsx?|tsx?|mjs)$/i.test(path)) return;
// // //         let match: RegExpExecArray | null;
// // //         importRegex.lastIndex = 0;
// // //         while ((match = importRegex.exec(code)) !== null) {
// // //             let pkg = match[1];
// // //             // path aliases (@/foo, ~/foo, #foo) and node: builtins are not npm packages
// // //             if (pkg.startsWith('@/') || pkg.startsWith('~') || pkg.startsWith('#') || pkg.startsWith('node:')) continue;
// // //             if (pkg.startsWith('@')) pkg = pkg.split('/').slice(0, 2).join('/');
// // //             else pkg = pkg.split('/')[0];
// // //             if (pkg && pkg !== '@' && !NODE_BUILTINS.has(pkg) && !['react', 'react-dom'].includes(pkg)) detected[pkg] = '*';
// // //         }
// // //     });
// // //     return detected;
// // // };
// // // const IMPORT_EXTS = ['', '.js', '.jsx', '.ts', '.tsx', '.mjs', '.json', '.css', '/index.js', '/index.jsx', '/index.ts', '/index.tsx'];
// // // const repairRelativeImports = (files: Record<string, string>): void => {
// // //     const fileKeys = Object.keys(files);
// // //     const exists = (target: string) => IMPORT_EXTS.some(ext => files[target + ext] !== undefined);
// // //     fileKeys.forEach((filePath) => {
// // //         if (!/\.(jsx?|tsx?|html|css)$/i.test(filePath)) return;
// // //         const importRegex = /(import\s+(?:[\s\S]*?\s+from\s+)?['"]|src=["'])(\.\/[^'"]+|\.\.\/[^'"]+)(['"])/g;
// // //         files[filePath] = files[filePath].replace(importRegex, (full, prefix, relPath, suffix) => {
// // //             const currentDir = filePath.split('/').filter(Boolean).slice(0, -1);
// // //             const relParts = relPath.split('/');
// // //             const resolved = [...currentDir];
// // //             for (const part of relParts) { if (part === '.') continue; if (part === '..') resolved.pop(); else resolved.push(part); }
// // //             const target = '/' + resolved.filter(Boolean).join('/');
// // //             if (exists(target)) return full;
// // //             const base = relPath.split('/').pop() || '';
// // //             const onDisk = fileKeys.find(k => k.endsWith('/' + base) || k === '/' + base);
// // //             if (onDisk) return `${prefix}${getRelativePath(filePath, onDisk)}${suffix}`;
// // //             return full;
// // //         });
// // //     });
// // // };
// // // const repairHtmlEntryPoint = (files: Record<string, string>): void => {
// // //     const htmlKey = Object.keys(files).find(p => p.toLowerCase().endsWith('/index.html') || p.toLowerCase() === '/index.html');
// // //     if (!htmlKey || !files[htmlKey]) return;
// // //     const html = files[htmlKey];
// // //     const m = html.match(/<script[^>]+src=["']([^"']+)["']/i);
// // //     if (!m) return;
// // //     const rawSrc = m[1];
// // //     if (/^https?:\/\//i.test(rawSrc)) return;
// // //     const norm = '/' + rawSrc.replace(/^\/+/, '');
// // //     if (files[norm]) return;
// // //     const candidates = Object.keys(files).filter(p => /\.(jsx?|tsx?)$/i.test(p));
// // //     const best = candidates.find(p => { const c = files[p] || ''; return c.includes('createRoot') || c.includes('ReactDOM') || c.includes('render('); })
// // //         || candidates.find(p => p.includes('main') || p.includes('index')) || candidates[0];
// // //     if (best) files[htmlKey] = html.replace(rawSrc, getRelativePath(htmlKey, best));
// // // };
// // // const createSafeSnapshot = (files: Record<string, string>, consentMap: Record<string, 'saved' | 'local'> = {}, onDropped?: (path: string) => void) => {
// // //     const safe: Record<string, string> = {};
// // //     for (const [path, content] of Object.entries(files)) {
// // //         if (shouldIgnorePath(path)) continue;
// // //         if (isSensitivePath(path) && consentMap[path] !== 'saved') continue;
// // //         if (content.length > 500000) { onDropped?.(path); continue; }
// // //         safe[path] = content;
// // //     }
// // //     return JSON.stringify(safe);
// // // };
// // // const isValidSnapshot = (obj: unknown): obj is SandboxFileMap => {
// // //     if (!obj || typeof obj !== 'object' || Array.isArray(obj)) return false;
// // //     return Object.entries(obj as Record<string, unknown>).every(([p, c]) => typeof p === 'string' && p.length < 500 && typeof c === 'string');
// // // };
// // // export const safeParseSnapshot = (raw: string): SandboxFileMap | null => {
// // //     try { const p = JSON.parse(raw); return isValidSnapshot(p) ? p : null; } catch { return null; }
// // // };
// // // export const parseAndRepairLearnerSnapshot = (raw: any, blockTemplate?: string): SandboxFileMap | null => {
// // //     if (!raw) return null;
// // //     if (typeof raw === 'string' && raw.trim().length > 0) {
// // //         try {
// // //             const parsed = JSON.parse(raw);
// // //             if (parsed && typeof parsed === 'object') return parseAndRepairLearnerSnapshot(parsed, blockTemplate);
// // //         } catch {
// // //             const isHtml = raw.includes('<html') || raw.includes('<!DOCTYPE') || raw.includes('</body>');
// // //             return { [isHtml ? '/index.html' : '/index.js']: raw };
// // //         }
// // //     }
// // //     if (typeof raw === 'object' && !Array.isArray(raw)) {
// // //         if (raw.snapshot) return parseAndRepairLearnerSnapshot(raw.snapshot, blockTemplate);
// // //         if (raw.codeData) return parseAndRepairLearnerSnapshot(raw.codeData, blockTemplate);
// // //         const safe: SandboxFileMap = {};
// // //         let hasFiles = false;
// // //         const ignore = ['lastSavedAt', 'storagePath', 'dependencies', 'snapshot', 'codeData', 'immediate'];
// // //         for (const [k, v] of Object.entries(raw)) {
// // //             if (ignore.includes(k)) continue;
// // //             if (typeof k === 'string' && typeof v === 'string') {
// // //                 safe[k.startsWith('/') ? k : `/${k}`] = v; hasFiles = true;
// // //             }
// // //         }
// // //         if (hasFiles) return safe;
// // //         if (typeof raw.code === 'string' && raw.code.trim().length > 0) {
// // //             const isHtml = blockTemplate === 'html' || raw.code.includes('<html') || raw.code.includes('<!DOCTYPE');
// // //             return { [isHtml ? '/index.html' : '/index.js']: raw.code };
// // //         }
// // //     }
// // //     return null;
// // // };
// // // const convertToTree = (files: Record<string, string>): FileSystemTree => {
// // //     const tree: FileSystemTree = {};
// // //     for (const [path, content] of Object.entries(files)) {
// // //         const parts = path.split('/').filter(Boolean);
// // //         let cur = tree;
// // //         for (let i = 0; i < parts.length; i++) {
// // //             const part = parts[i];
// // //             if (i === parts.length - 1) {
// // //                 let fc: string | Uint8Array = content;
// // //                 if (typeof content === 'string') {
// // //                     if (content.startsWith(BASE64_PREFIX)) fc = decodeBase64ToBytes(content.substring(BASE64_PREFIX.length));
// // //                     else fc = makeWellFormed(content);
// // //                 }
// // //                 cur[part] = { file: { contents: fc } };
// // //             } else {
// // //                 if (!cur[part]) cur[part] = { directory: {} };
// // //                 cur = (cur[part] as any).directory;
// // //             }
// // //         }
// // //     }
// // //     return tree;
// // // };
// // // const getEffectiveTemplate = (files: Record<string, string>, fallback: string | undefined): string => {
// // //     const e = fallback?.toLowerCase();
// // //     if (e === 'javascript' || e === 'html' || e === 'vanilla') return 'vanilla';
// // //     if (e === 'typescript' || e === 'vanilla-ts') return 'vanilla-ts';
// // //     if (e === 'node') return 'node';
// // //     if (e === 'vite-react' || e === 'create-react-app' || e === 'react') return 'vite-react';
// // //     if (e === 'python') return 'python';
// // //     if (e === 'sql') return 'sql';
// // //     const hasReact = Object.keys(files).some(p => p.endsWith('.jsx') || p.endsWith('.tsx'));
// // //     return hasReact ? 'vite-react' : 'vanilla';
// // // };
// // // const resolveSandpackTemplate = (t?: string): any => {
// // //     if (!t) return 'vanilla';
// // //     const map: Record<string, string> = {
// // //         javascript: 'vanilla', html: 'vanilla', typescript: 'vanilla-ts',
// // //         'create-react-app': 'react', 'vite-react': 'vite-react', 'vite-react-ts': 'vite-react-ts',
// // //         node: 'node', python: 'vanilla', sql: 'vanilla',
// // //     };
// // //     return map[t] || t;
// // // };
// // // const mapToDaytonaTemplate = (raw?: string): string => {
// // //     const t = String(raw || '').toLowerCase();
// // //     if (t.includes('react')) return 'vite-react';
// // //     if (t === 'node') return 'node';
// // //     if (t === 'python') return 'python';
// // //     if (t === 'sql') return 'sql';
// // //     if (t === 'html') return 'html';
// // //     return 'vanilla';
// // // };
// // // const buildLocalHtmlBundle = (files: Record<string, string>, blockId: string): string => {
// // //     const htmlKey = Object.keys(files).find((p) => p.toLowerCase().endsWith('.html'));
// // //     const rawHtml = htmlKey ? files[htmlKey] : '<div id="app"></div>';
// // //     const stripped = rawHtml
// // //         .replace(/<link[^>]+href=["'](?!https?:)[^"']+["'][^>]*>/gi, '')
// // //         .replace(/<script[^>]+src=["'](?!https?:)[^"']+["'][^>]*>\s*<\/script>/gi, '');
// // //     const css = Object.entries(files).filter(([k]) => k.endsWith('.css')).map(([, v]) => v).join('\n').replace(/<\/style/gi, '<\\/style');
// // //     const js = Object.entries(files)
// // //         .filter(([k]) => k.endsWith('.js') && !k.endsWith('.config.js'))
// // //         .map(([, v]) =>
// // //             v
// // //                 .replace(/^\s*import\s+(?:[\s\S]*?\s+from\s+)?['"]\.\/[^'"]+['"]\s*;?\s*$/gm, '')
// // //                 .replace(/^\s*export\s+(default\s+)?/gm, '')
// // //         )
// // //         .join('\n')
// // //         .replace(/<\/script/gi, '<\\/script');
// // //     const shim = `<script>(function(){const o={...console};['log','warn','error','info'].forEach(m=>{console[m]=(...a)=>{o[m](...a);try{window.parent.postMessage({source:'preview-console',blockId:'${blockId}',m,p:a.map(x=>typeof x==='object'?JSON.stringify(x):String(x)).join(' ')},'*')}catch(e){}}});window.addEventListener('error',e=>window.parent.postMessage({source:'preview-console',blockId:'${blockId}',m:'error',p:e.message},'*'));})();</script>`;
// // //     const head = `<style>${css}</style>${shim}`;
// // //     const script = js.trim() ? `<script>${js}</script>` : '';
// // //     if (/<html/i.test(stripped)) {
// // //         let out = /<\/head>/i.test(stripped) ? stripped.replace(/<\/head>/i, `${head}</head>`) : stripped.replace(/<html[^>]*>/i, (m) => `${m}<head>${head}</head>`);
// // //         out = /<\/body>/i.test(out) ? out.replace(/<\/body>/i, `${script}</body>`) : `${out}${script}`;
// // //         return out;
// // //     }
// // //     return `<!DOCTYPE html><html><head><meta charset="UTF-8">${head}</head><body>${stripped}${script}</body></html>`;
// // // };

// // // const processProjectData = (rawFiles: Record<string, string>, targetPort: number, templateType: string, blockId: string): Record<string, string> => {
// // //     const out = sanitizeProjectFiles(rawFiles);
// // //     repairRelativeImports(out);
// // //     repairHtmlEntryPoint(out);
// // //     Object.keys(out).forEach(fp => {
// // //         if (/\.(jsx|tsx)$/i.test(fp)) {
// // //             if (!out[fp].includes("from 'react'") && !out[fp].includes('from "react"')) out[fp] = `import React from 'react';\n${out[fp]}`;
// // //         }
// // //     });
// // //     const hasSrcApp = Object.keys(out).some(p => p.startsWith('/src/App.') || p.startsWith('/src/main.') || p.startsWith('/src/index.'));
// // //     if (hasSrcApp) ['/App.js', '/App.jsx', '/App.ts', '/App.tsx', '/index.js', '/index.jsx', '/index.ts', '/index.tsx', '/styles.css', '/style.css'].forEach(g => { if (out[g]) delete out[g]; });
// // //     const discovered = discoverPackageDependencies(out);
// // //     if (!out['/package.json']) out['/package.json'] = JSON.stringify({ name: 'mlab-workspace-project', type: 'module' }, null, 2);
// // //     try {
// // //         const pkg = JSON.parse(out['/package.json']);
// // //         pkg.type = pkg.type || 'module';
// // //         pkg.dependencies = pkg.dependencies || {};
// // //         pkg.devDependencies = pkg.devDependencies || {};
// // //         pkg.scripts = pkg.scripts || {};
// // //         Object.keys(discovered).forEach(dep => { if (!pkg.dependencies[dep] && !pkg.devDependencies[dep]) pkg.dependencies[dep] = '*'; });
// // //         if (!pkg.scripts.dev && !pkg.scripts.start) {
// // //             if (templateType === 'node') pkg.scripts.dev = 'node index.js';
// // //             else { pkg.scripts.dev = `vite --port ${targetPort}`; pkg.devDependencies.vite = pkg.devDependencies.vite || '^4.5.3'; }
// // //         } else if (pkg.scripts.dev && pkg.scripts.dev.includes('vite') && !pkg.scripts.dev.includes('--port')) {
// // //             pkg.scripts.dev = `${pkg.scripts.dev} --port ${targetPort}`;
// // //         }
// // //         const hasVite = pkg.devDependencies.vite || pkg.dependencies.vite || out['/vite.config.js'] || out['/vite.config.ts'];
// // //         const hasReact = pkg.dependencies.react || pkg.devDependencies.react || templateType.includes('react') || discovered.react || Object.keys(out).some(p => /\.(jsx|tsx)$/i.test(p));
// // //         if (hasVite && hasReact) {
// // //             pkg.dependencies.react = pkg.dependencies.react || '*';
// // //             pkg.dependencies['react-dom'] = pkg.dependencies['react-dom'] || '*';
// // //             pkg.devDependencies['@vitejs/plugin-react'] = pkg.devDependencies['@vitejs/plugin-react'] || '^4.2.1';
// // //         }
// // //         delete pkg.engines; delete pkg.packageManager;
// // //         out['/package.json'] = JSON.stringify(pkg, null, 2);
// // //     } catch { }
// // //     const hasConfig = Object.keys(out).some(p => p.includes('.config.') || p.endsWith('rc') || p.endsWith('rc.js') || p.endsWith('rc.json'));
// // //     if (!hasConfig && out['/package.json']?.includes('vite')) {
// // //         const hasReact = out['/package.json']?.includes('react');
// // //         out['/vite.config.js'] = hasReact
// // //             ? `import { defineConfig } from 'vite';\nimport react from '@vitejs/plugin-react';\nexport default defineConfig({ plugins: [react()], esbuild: { jsx: 'automatic' }, server: { port: ${targetPort}, hmr: { clientPort: 443 } } });\n`
// // //             : `import { defineConfig } from 'vite';\nexport default defineConfig({ server: { port: ${targetPort}, hmr: { clientPort: 443 } } });\n`;
// // //     }
// // //     const interceptor = `\n<script>\n(function(){var o={...console};['log','warn','error','info'].forEach(function(m){console[m]=function(){var a=[].slice.call(arguments);o[m].apply(console,a);try{window.parent.postMessage({source:'preview-console',blockId:'${blockId}',m:m,p:a.map(function(x){return typeof x==='object'?JSON.stringify(x):String(x)}).join(' ')},'*')}catch(e){}}});window.addEventListener('error',function(e){window.parent.postMessage({source:'preview-console',blockId:'${blockId}',m:'error',p:e.message},'*')});})();\n</script>\n`;
// // //     const htmlKey = Object.keys(out).find(p => p.toLowerCase().endsWith('/index.html') || p.toLowerCase() === '/index.html');
// // //     if (htmlKey && out[htmlKey]) {
// // //         let html = out[htmlKey];
// // //         if (!html.includes('</body>') && !html.includes('</html>')) html = `<!DOCTYPE html>\n<html lang="en">\n<head>\n<meta charset="UTF-8"><title>App</title>\n</head>\n<body>\n<div id="root">\n${html}\n</div>\n</body>\n</html>`;

// // //         if (!html.includes("preview-console")) {
// // //             out[htmlKey] = html.includes('<head>') ? html.replace('<head>', `<head>${interceptor}`) : `${interceptor}${html}`;
// // //         } else out[htmlKey] = html;
// // //     }
// // //     return out;
// // // };

// // // const GIT_SHIM_SCRIPT = `#!/usr/bin/env node\nconsole.log("\\n\\x1b[1;33m⚠️  Git runs on the cloud container when you click 'Push'.\\x1b[0m");\nconsole.log("  • Commit & Build: Click Push in the top bar.");\nconsole.log("  • Auto-Save: IndexedDB + Firestore.");\nconsole.log("  • Export: Click ZIP in the toolbar.\\n");\n`;

// // // const printShellWelcomeGuide = (term: Terminal, mode: 'hybrid' | 'webcontainer') => {
// // //     term.writeln('\x1b[1;36m╔════════════════════════════════════════════════════════════════╗\x1b[0m');
// // //     term.writeln('\x1b[1;36m║\x1b[0m  \x1b[1;37mmLab Workspace Terminal — Quick Start & Command Guide\x1b[0m         \x1b[1;36m║\x1b[0m');
// // //     term.writeln('\x1b[1;36m╚════════════════════════════════════════════════════════════════╝\x1b[0m');
// // //     if (mode === 'webcontainer') {
// // //         term.writeln('  \x1b[1;32m• Install packages :\x1b[0m \x1b[1;33mnpm install <package>\x1b[0m  (e.g. npm install axios)');
// // //         term.writeln('  \x1b[1;32m• Start dev server :\x1b[0m \x1b[1;33mnpm run dev\x1b[0m          (auto-starts on boot)');
// // //         term.writeln('  \x1b[1;32m• Stop a process   :\x1b[0m \x1b[1;33mCtrl + C\x1b[0m');
// // //         term.writeln('  \x1b[1;32m• Sync to Cloud    :\x1b[0m Click \x1b[1;36mPush\x1b[0m in the top bar to save & build in Linux\r\n');
// // //     } else {
// // //         term.writeln('  \x1b[1;32m• Install packages :\x1b[0m \x1b[1;33mnpm install <package>\x1b[0m  (adds to package.json & syncs)');
// // //         term.writeln('  \x1b[1;32m• Start / Run code :\x1b[0m \x1b[1;33mnpm run dev\x1b[0m  or  \x1b[1;33mrun\x1b[0m  (or press Ctrl+Enter)');
// // //         term.writeln('  \x1b[1;32m• Push to Daytona  :\x1b[0m \x1b[1;33mpush\x1b[0m                 (commits & runs in Linux VM)');
// // //         term.writeln('  \x1b[1;32m• Inspect files    :\x1b[0m \x1b[1;33mls\x1b[0m  |  \x1b[1;33mcat <file>\x1b[0m  |  \x1b[1;33mhelp\x1b[0m  |  \x1b[1;33mclear\x1b[0m\r\n');
// // //     }
// // // };

// // // // ════════════════════════════════════════════════════════════════════════════
// // // // RESIZABLE PANEL HOOK  (pixel based, pointer-captured, VS Code style)
// // // //
// // // //  • Sizes are in PIXELS and computed from the pointer delta since grab, so the
// // // //    sash stays glued to the cursor (no percentage drift, no handle-width error).
// // // //  • Pointer capture means the drag keeps working over iframes, the editor,
// // // //    xterm — anywhere — and ends cleanly on release/cancel/blur.
// // // //  • Updates are rAF-throttled.
// // // //  • Dragging below `collapseAt` collapses the panel; dragging back reopens it.
// // // //  • Double-click resets, arrow keys / Home / End / Enter work for a11y.
// // // //  • Max is clamped against the live container size so it can never overflow.
// // // // ════════════════════════════════════════════════════════════════════════════
// // // type Axis = 'x' | 'y';
// // // interface UseResizableOptions {
// // //     axis: Axis;
// // //     initial: number;
// // //     min: number;
// // //     max: number;
// // //     /** Panel sits AFTER the sash (right of / below it), so dragging toward the start grows it. */
// // //     reverse?: boolean;
// // //     storageKey?: string;
// // //     /** px of the container that must remain for sibling panels. */
// // //     reserve?: number;
// // //     /** Raw size below which the panel collapses (must be <= min). */
// // //     collapseAt?: number;
// // // }
// // // interface ResizableState { size: number; collapsed: boolean; }
// // // const readStoredPanel = (key: string | undefined, min: number, max: number): ResizableState | null => {
// // //     if (!key || typeof window === 'undefined') return null;
// // //     try {
// // //         const raw = localStorage.getItem(key); if (!raw) return null;
// // //         const p = JSON.parse(raw);
// // //         if (typeof p?.size === 'number' && Number.isFinite(p.size) && p.size >= min && p.size <= max) return { size: p.size, collapsed: Boolean(p.collapsed) };
// // //     } catch { }
// // //     return null;
// // // };
// // // function useResizable({ axis, initial, min, max, reverse = false, storageKey, reserve = 0, collapseAt }: UseResizableOptions) {
// // //     const [state, setState] = useState<ResizableState>(() => readStoredPanel(storageKey, min, max) ?? { size: initial, collapsed: false });
// // //     const [dragging, setDragging] = useState(false);
// // //     const containerRef = useRef<HTMLDivElement | null>(null);
// // //     const stateRef = useRef(state); stateRef.current = state;
// // //     const drag = useRef<{ startPos: number; startSize: number; pointerId: number } | null>(null);
// // //     const raf = useRef<number | null>(null);
// // //     const pending = useRef<number | null>(null);

// // //     const clamp = useCallback((v: number) => {
// // //         let hi = max;
// // //         const el = containerRef.current;
// // //         if (el) {
// // //             const total = axis === 'x' ? el.clientWidth : el.clientHeight;
// // //             if (total > 0) hi = Math.min(hi, Math.max(min, total - reserve));
// // //         }
// // //         return Math.round(Math.max(min, Math.min(hi, v)));
// // //     }, [axis, max, min, reserve]);

// // //     useEffect(() => {
// // //         if (!storageKey || dragging) return;
// // //         try { localStorage.setItem(storageKey, JSON.stringify(state)); } catch { }
// // //     }, [state, storageKey, dragging]);

// // //     const applyRaw = useCallback((raw: number) => {
// // //         if (collapseAt != null && raw < collapseAt) setState((s) => (s.collapsed ? s : { ...s, collapsed: true }));
// // //         else setState({ size: clamp(raw), collapsed: false });
// // //     }, [clamp, collapseAt]);

// // //     const resetBodyStyles = () => { document.body.style.cursor = ''; document.body.style.userSelect = ''; };

// // //     const endDrag = useCallback((e?: React.PointerEvent<HTMLElement>) => {
// // //         const d = drag.current; if (!d) return;
// // //         if (raf.current != null) { cancelAnimationFrame(raf.current); raf.current = null; }
// // //         if (pending.current != null) { applyRaw(pending.current); pending.current = null; }
// // //         if (e) { try { e.currentTarget.releasePointerCapture(d.pointerId); } catch { } }
// // //         drag.current = null;
// // //         setDragging(false);
// // //         resetBodyStyles();
// // //     }, [applyRaw]);

// // //     const onPointerDown = useCallback((e: React.PointerEvent<HTMLElement>) => {
// // //         if (e.pointerType === 'mouse' && e.button !== 0) return;
// // //         e.preventDefault();
// // //         try { e.currentTarget.setPointerCapture(e.pointerId); } catch { }
// // //         const s = stateRef.current;
// // //         drag.current = { startPos: axis === 'x' ? e.clientX : e.clientY, startSize: s.collapsed ? 0 : s.size, pointerId: e.pointerId };
// // //         setDragging(true);
// // //         document.body.style.cursor = axis === 'x' ? 'col-resize' : 'row-resize';
// // //         document.body.style.userSelect = 'none';
// // //     }, [axis]);

// // //     const onPointerMove = useCallback((e: React.PointerEvent<HTMLElement>) => {
// // //         const d = drag.current; if (!d || e.pointerId !== d.pointerId) return;
// // //         const pos = axis === 'x' ? e.clientX : e.clientY;
// // //         pending.current = d.startSize + (pos - d.startPos) * (reverse ? -1 : 1);
// // //         if (raf.current == null) {
// // //             raf.current = requestAnimationFrame(() => {
// // //                 raf.current = null;
// // //                 if (pending.current != null) { applyRaw(pending.current); pending.current = null; }
// // //             });
// // //         }
// // //     }, [axis, reverse, applyRaw]);

// // //     const setSize = useCallback((v: number | ((s: number) => number)) => {
// // //         setState((s) => ({ size: clamp(typeof v === 'function' ? v(s.size) : v), collapsed: false }));
// // //     }, [clamp]);
// // //     const setCollapsed = useCallback((c: boolean) => setState((s) => (s.collapsed === c ? s : { ...s, collapsed: c })), []);
// // //     const toggleCollapsed = useCallback(() => setState((s) => ({ ...s, collapsed: !s.collapsed })), []);
// // //     const reset = useCallback(() => setState({ size: clamp(initial), collapsed: false }), [clamp, initial]);

// // //     const onKeyDown = useCallback((e: React.KeyboardEvent<HTMLElement>) => {
// // //         const fwd = axis === 'x' ? 'ArrowRight' : 'ArrowDown';
// // //         const back = axis === 'x' ? 'ArrowLeft' : 'ArrowUp';
// // //         const step = e.shiftKey ? 64 : 16;
// // //         if (e.key === fwd || e.key === back) {
// // //             e.preventDefault();
// // //             const dir = (e.key === fwd ? 1 : -1) * (reverse ? -1 : 1);
// // //             const cur = stateRef.current.collapsed ? 0 : stateRef.current.size;
// // //             applyRaw(cur + dir * step);
// // //         } else if (e.key === 'Home') { e.preventDefault(); setSize(min); }
// // //         else if (e.key === 'End') { e.preventDefault(); setSize(max); }
// // //         else if (e.key === 'Enter') { e.preventDefault(); toggleCollapsed(); }
// // //     }, [axis, reverse, applyRaw, setSize, min, max, toggleCollapsed]);

// // //     useEffect(() => () => {
// // //         if (raf.current != null) cancelAnimationFrame(raf.current);
// // //         if (drag.current) resetBodyStyles();
// // //     }, []);

// // //     const handleProps = useMemo(() => ({
// // //         onPointerDown, onPointerMove,
// // //         onPointerUp: endDrag, onPointerCancel: endDrag, onLostPointerCapture: endDrag,
// // //         onDoubleClick: reset, onKeyDown,
// // //         tabIndex: 0, role: 'separator' as const,
// // //         'aria-orientation': (axis === 'x' ? 'vertical' : 'horizontal') as 'vertical' | 'horizontal',
// // //         'aria-valuenow': state.collapsed ? 0 : state.size, 'aria-valuemin': 0, 'aria-valuemax': max,
// // //     }), [onPointerDown, onPointerMove, endDrag, reset, onKeyDown, axis, state, max]);

// // //     return { size: state.size, collapsed: state.collapsed, dragging, setSize, setCollapsed, toggleCollapsed, reset, handleProps, containerRef };
// // // }

// // // /** A thin 1px sash with a generous invisible hit area (see .mlab-sash CSS). */
// // // const Sash: React.FC<{ axis: Axis; dragging: boolean; handleProps: React.HTMLAttributes<HTMLDivElement>; label: string; }> = ({ axis, dragging, handleProps, label }) => (
// // //     <div {...handleProps} aria-label={label} title="Drag to resize · Double-click to reset"
// // //         className={`mlab-sash mlab-sash-${axis}${dragging ? ' active' : ''}`} />
// // // );

// // // // ════════════════════════════════════════════════════════════════════════════
// // // // FILE TREE BUILDER
// // // // ════════════════════════════════════════════════════════════════════════════
// // // interface FileNode { name: string; path: string; type: 'file' | 'folder'; children?: FileNode[]; }
// // // function buildFileTree(files: Record<string, string>): FileNode[] {
// // //     const root: Record<string, any> = {};
// // //     for (const rawPath of Object.keys(files)) {
// // //         const parts = rawPath.split('/').filter(Boolean);
// // //         let cur = root;
// // //         parts.forEach((part, idx) => {
// // //             if (!cur[part]) cur[part] = idx === parts.length - 1 ? { __file: true, __path: '/' + parts.join('/') } : {};
// // //             cur = cur[part];
// // //         });
// // //     }
// // //     const walk = (obj: Record<string, any>, parent = ''): FileNode[] =>
// // //         Object.entries(obj).filter(([k]) => !k.startsWith('__')).map(([name, val]: [string, any]) => {
// // //             const fullPath = parent + '/' + name;
// // //             if (val.__file) return { name, path: fullPath, type: 'file' as const };
// // //             return { name, path: fullPath, type: 'folder' as const, children: walk(val, fullPath) };
// // //         }).sort((a, b) => a.type !== b.type ? (a.type === 'folder' ? -1 : 1) : a.name.localeCompare(b.name));
// // //     return walk(root);
// // // }
// // // function splitParent(path: string): { parent: string; name: string } {
// // //     const clean = path.startsWith('/') ? path : `/${path}`;
// // //     const parts = clean.split('/').filter(Boolean);
// // //     const name = parts.pop() || '';
// // //     return { parent: '/' + parts.join('/'), name };
// // // }
// // // const joinPath = (dir: string, name: string) => (dir === '/' ? `/${name}` : `${dir}/${name}`);
// // // const validateEntryName = (name: string): string | null => {
// // //     const n = name.trim();
// // //     if (!n) return 'Name cannot be empty.';
// // //     if (n.includes('\\')) return 'Name cannot contain backslashes.';
// // //     const segs = n.split('/');
// // //     if (segs.some(s => s === '' || s === '.' || s === '..')) return 'Invalid path.';
// // //     if (n.length > 200) return 'Name is too long.';
// // //     return null;
// // // };

// // // // ════════════════════════════════════════════════════════════════════════════
// // // // FILE ICONS
// // // // ════════════════════════════════════════════════════════════════════════════
// // // const FILE_ICON_MAP: Record<string, { Icon: any; color: string }> = {
// // //     js: { Icon: FileText, color: '#f1e05a' }, mjs: { Icon: FileText, color: '#f1e05a' }, cjs: { Icon: FileText, color: '#f1e05a' },
// // //     jsx: { Icon: FileText, color: '#61dafb' }, ts: { Icon: FileText, color: '#3178c6' }, tsx: { Icon: FileText, color: '#61dafb' },
// // //     json: { Icon: FileJson, color: '#cbcb41' }, html: { Icon: FileText, color: '#e34c26' }, htm: { Icon: FileText, color: '#e34c26' },
// // //     css: { Icon: FileText, color: '#42a5f5' }, scss: { Icon: FileText, color: '#c6538c' }, sass: { Icon: FileText, color: '#c6538c' },
// // //     md: { Icon: FileText, color: '#9e9e9e' }, txt: { Icon: FileText, color: '#9e9e9e' },
// // //     png: { Icon: FileImage, color: '#a855f7' }, jpg: { Icon: FileImage, color: '#a855f7' }, jpeg: { Icon: FileImage, color: '#a855f7' },
// // //     gif: { Icon: FileImage, color: '#a855f7' }, svg: { Icon: FileImage, color: '#a855f7' }, webp: { Icon: FileImage, color: '#a855f7' },
// // //     env: { Icon: FileLock, color: '#f87171' }, yml: { Icon: FileCog, color: '#8dd6f9' }, yaml: { Icon: FileCog, color: '#8dd6f9' },
// // //     toml: { Icon: FileCog, color: '#8dd6f9' }, py: { Icon: FileText, color: '#3776ab' }, sql: { Icon: FileType2, color: '#f97316' },
// // // };
// // // function getFileIcon(name: string) {
// // //     const ext = name.split('.').pop()?.toLowerCase() ?? '';
// // //     return FILE_ICON_MAP[ext] ?? { Icon: FileText, color: '#94a3b8' };
// // // }

// // // // ════════════════════════════════════════════════════════════════════════════
// // // // VS CODE COLOR TOKENS
// // // // ════════════════════════════════════════════════════════════════════════════
// // // const VS = {
// // //     activityBg: '#333333', sidebarBg: '#252526', editorBg: '#1e1e1e',
// // //     tabBg: '#2d2d2d', tabActiveBg: '#1e1e1e', menubarBg: '#3c3c3c',
// // //     statusBg: '#007acc', border: '#2d2d2d', borderStrong: '#3c3c3c',
// // //     text: '#cccccc', textDim: '#969696', textBright: '#ffffff',
// // //     accent: '#007acc', hover: '#2a2d2e', selection: '#094771',
// // // };

// // // // ════════════════════════════════════════════════════════════════════════════
// // // // ACTIVITY BAR
// // // // ════════════════════════════════════════════════════════════════════════════
// // // type ActivityView = 'explorer' | 'search' | 'scm' | 'run';
// // // const ACTIVITY_ITEMS: Array<{ id: ActivityView; icon: any; label: string }> = [
// // //     { id: 'explorer', icon: Files, label: 'Explorer' },
// // //     { id: 'search', icon: Search, label: 'Search' },
// // //     { id: 'scm', icon: GitBranch, label: 'Source Control' },
// // //     { id: 'run', icon: Play, label: 'Run' },
// // // ];
// // // const ActivityBar: React.FC<{ active: ActivityView; panelOpen: boolean; onChange: (v: ActivityView) => void }> = ({ active, panelOpen, onChange }) => (
// // //     <div style={{ width: 48, flexShrink: 0, background: VS.activityBg, display: 'flex', flexDirection: 'column', alignItems: 'center' }}>
// // //         {ACTIVITY_ITEMS.map(({ id, icon: Icon, label }) => {
// // //             const on = active === id && panelOpen;
// // //             return (
// // //                 <button key={id} title={label} aria-label={label} aria-pressed={on} onClick={() => onChange(id)}
// // //                     style={{ width: 48, height: 48, background: 'transparent', border: 'none', borderLeft: `2px solid ${on ? '#ffffff' : 'transparent'}`, color: on ? '#ffffff' : '#858585', cursor: 'pointer', display: 'flex', alignItems: 'center', justifyContent: 'center' }}>
// // //                     <Icon size={22} strokeWidth={1.6} />
// // //                 </button>
// // //             );
// // //         })}
// // //     </div>
// // // );

// // // // ════════════════════════════════════════════════════════════════════════════
// // // // EXPLORER
// // // // ════════════════════════════════════════════════════════════════════════════
// // // interface ExplorerProps {
// // //     readOnly: boolean;
// // //     activeFile: string | null;
// // //     onOpen: (path: string) => void;
// // //     onAddTab: (path: string) => void;
// // //     onRemoveTab: (path: string) => void;
// // //     onRenameTab: (from: string, to: string) => void;
// // //     onFileOpsNotify: (op: 'add' | 'remove' | 'rename', path: string, oldPath?: string) => void;
// // //     onSensitiveFileDetected?: (path: string, content: string) => void;
// // //     notify: (type: 'error' | 'info', message: string) => void;
// // // }
// // // const ROW_H = 22; const INDENT = 12;
// // // const Explorer: React.FC<ExplorerProps> = ({ readOnly, activeFile, onOpen, onAddTab, onRemoveTab, onRenameTab, onFileOpsNotify, onSensitiveFileDetected, notify }) => {
// // //     const { sandpack } = useSandpack();
// // //     const files: Record<string, string> = useMemo(() => {
// // //         const f: Record<string, string> = {};
// // //         for (const [k, v] of Object.entries(sandpack.files)) {
// // //             const p = k.startsWith('/') ? k : `/${k}`;
// // //             f[p] = v.code;
// // //         }
// // //         return f;
// // //     }, [sandpack.files]);
// // //     const tree = useMemo(() => buildFileTree(files), [files]);
// // //     const [expanded, setExpanded] = useState<Set<string>>(() => new Set());
// // //     const [pending, setPending] = useState<null | { type: 'file' | 'folder'; parentPath: string }>(null);
// // //     const [renamePath, setRenamePath] = useState<string | null>(null);
// // //     const [draft, setDraft] = useState('');
// // //     const [dragSrc, setDragSrc] = useState<string | null>(null);
// // //     const [dropTarget, setDropTarget] = useState<string | null>(null);
// // //     const [ctx, setCtx] = useState<{ x: number; y: number; node: FileNode } | null>(null);
// // //     const inputRef = useRef<HTMLInputElement>(null);
// // //     const settledRef = useRef(false);

// // //     const isDir = (path: string) => Object.keys(files).some((p) => p.startsWith(path + '/'));
// // //     const writeSandpackFile = (path: string, content: string) => {
// // //         if (sandpack.addFile) sandpack.addFile(path, content);
// // //         else sandpack.updateFile(path, content);
// // //     };
// // //     const deleteSandpackFile = (path: string) => { sandpack.deleteFile?.(path); };

// // //     useEffect(() => {
// // //         settledRef.current = false;
// // //         if ((pending || renamePath) && inputRef.current) { inputRef.current.focus(); inputRef.current.select?.(); }
// // //     }, [pending, renamePath]);
// // //     useEffect(() => {
// // //         if (!activeFile) return;
// // //         setExpanded((prev) => {
// // //             const next = new Set(prev); let acc = '';
// // //             const parts = activeFile.split('/').filter(Boolean);
// // //             for (let i = 0; i < parts.length - 1; i++) { acc += '/' + parts[i]; next.add(acc); }
// // //             return next;
// // //         });
// // //     }, [activeFile]);
// // //     useEffect(() => {
// // //         if (!ctx) return;
// // //         const close = () => setCtx(null);
// // //         const esc = (e: KeyboardEvent) => { if (e.key === 'Escape') close(); };
// // //         window.addEventListener('click', close); window.addEventListener('scroll', close, true); window.addEventListener('keydown', esc);
// // //         return () => { window.removeEventListener('click', close); window.removeEventListener('scroll', close, true); window.removeEventListener('keydown', esc); };
// // //     }, [ctx]);

// // //     const toggleFolder = (path: string) => setExpanded((prev) => { const n = new Set(prev); n.has(path) ? n.delete(path) : n.add(path); return n; });
// // //     const beginCreate = (type: 'file' | 'folder', parentPath: string) => {
// // //         setRenamePath(null); setDraft('');
// // //         setExpanded((prev) => new Set(prev).add(parentPath));
// // //         setPending({ type, parentPath });
// // //     };
// // //     const beginRename = (node: FileNode) => { setPending(null); setRenamePath(node.path); setDraft(node.name); };

// // //     const moveEntry = (oldPath: string, newPath: string): boolean => {
// // //         if (oldPath === newPath) return true;
// // //         const dir = isDir(oldPath);
// // //         if (dir && newPath.startsWith(oldPath + '/')) { notify('error', "A folder can't be moved into itself."); return false; }
// // //         const pairs: Array<[string, string]> = dir
// // //             ? Object.keys(files).filter((p) => p.startsWith(oldPath + '/')).map((p) => [p, newPath + p.slice(oldPath.length)] as [string, string])
// // //             : [[oldPath, newPath]];
// // //         if (isDir(newPath) || pairs.some(([, to]) => files[to] !== undefined)) { notify('error', 'A file or folder with this name already exists.'); return false; }
// // //         pairs.forEach(([from, to]) => writeSandpackFile(to, files[from]));
// // //         pairs.forEach(([from]) => deleteSandpackFile(from));
// // //         pairs.forEach(([from, to]) => { onFileOpsNotify('rename', to, from); onRenameTab(from, to); });
// // //         if (dir) setExpanded((prev) => new Set(Array.from(prev).map((p) => (p === oldPath || p.startsWith(oldPath + '/')) ? newPath + p.slice(oldPath.length) : p)));
// // //         return true;
// // //     };

// // //     const commitCreate = (fromBlur = false) => {
// // //         if (settledRef.current) return;
// // //         if (!pending) return;
// // //         const name = draft.trim();
// // //         if (!name) { settledRef.current = true; setPending(null); setDraft(''); return; }
// // //         const err = validateEntryName(name);
// // //         const full = joinPath(pending.parentPath, name);
// // //         const exists = files[full] !== undefined || isDir(full);
// // //         if (err || exists) {
// // //             notify('error', err || 'A file or folder with this name already exists.');
// // //             if (fromBlur) { settledRef.current = true; setPending(null); setDraft(''); }
// // //             return;
// // //         }
// // //         settledRef.current = true;
// // //         if (pending.type === 'folder') {
// // //             const placeholder = `${full}/.gitkeep`;
// // //             writeSandpackFile(placeholder, '');
// // //             onFileOpsNotify('add', placeholder);
// // //             setExpanded((prev) => new Set(prev).add(full));
// // //         } else {
// // //             const content = getDefaultContent(full);
// // //             writeSandpackFile(full, content);
// // //             onFileOpsNotify('add', full);
// // //             if (isSensitivePath(full)) onSensitiveFileDetected?.(full, content);
// // //             onAddTab(full); onOpen(full);
// // //         }
// // //         setExpanded((prev) => new Set(prev).add(pending.parentPath));
// // //         setPending(null); setDraft('');
// // //     };

// // //     const commitRename = (fromBlur = false) => {
// // //         if (settledRef.current) return;
// // //         if (!renamePath) return;
// // //         const name = draft.trim();
// // //         if (!name || name === splitParent(renamePath).name) { settledRef.current = true; setRenamePath(null); return; }
// // //         const err = validateEntryName(name);
// // //         if (err) {
// // //             notify('error', err);
// // //             if (fromBlur) { settledRef.current = true; setRenamePath(null); }
// // //             return;
// // //         }
// // //         const next = joinPath(splitParent(renamePath).parent, name);
// // //         const ok = moveEntry(renamePath, next);
// // //         if (ok || fromBlur) { settledRef.current = true; setRenamePath(null); }
// // //     };

// // //     const deleteNode = (path: string) => {
// // //         if (isDir(path)) {
// // //             Object.keys(files).forEach((p) => {
// // //                 if (p === path || p.startsWith(path + '/')) { deleteSandpackFile(p); onFileOpsNotify('remove', p); onRemoveTab(p); }
// // //             });
// // //         } else { deleteSandpackFile(path); onFileOpsNotify('remove', path); onRemoveTab(path); }
// // //     };

// // //     const duplicateFile = (path: string) => {
// // //         const base = path.replace(/\.[^.]+$/, ''); const ext = path.slice(base.length);
// // //         let copy = `${base}-copy${ext}`; let i = 1;
// // //         while (files[copy] !== undefined) { i++; copy = `${base}-copy${i}${ext}`; }
// // //         writeSandpackFile(copy, files[path]);
// // //         onFileOpsNotify('add', copy); onAddTab(copy); onOpen(copy);
// // //     };

// // //     const handleDrop = (targetDir: string) => {
// // //         const src = dragSrc;
// // //         setDragSrc(null); setDropTarget(null);
// // //         if (!src) return;
// // //         const name = splitParent(src).name;
// // //         const final = joinPath(targetDir, name);
// // //         if (final === src) return;
// // //         if (moveEntry(src, final)) setExpanded((prev) => new Set(prev).add(targetDir));
// // //     };

// // //     const renderInlineInput = (onCommit: (fromBlur: boolean) => void, onCancel: () => void, placeholder?: string) => (
// // //         <input ref={inputRef} value={draft} onChange={(e) => setDraft(e.target.value)} placeholder={placeholder}
// // //             onBlur={() => onCommit(true)} onClick={(e) => e.stopPropagation()}
// // //             onKeyDown={(e) => {
// // //                 if (e.key === 'Enter') onCommit(false);
// // //                 if (e.key === 'Escape') { settledRef.current = true; onCancel(); }
// // //             }}
// // //             style={{ flex: 1, minWidth: 0, background: VS.editorBg, color: '#fff', border: `1px solid ${VS.accent}`, outline: 'none', fontSize: 12, padding: '2px 4px', borderRadius: 2 }} />
// // //     );

// // //     const renderRow = (node: FileNode, depth: number): React.ReactNode => {
// // //         const isFolder = node.type === 'folder';
// // //         const isOpen = expanded.has(node.path);
// // //         const isActive = activeFile === node.path;
// // //         const isRenaming = renamePath === node.path;
// // //         const dropDir = isFolder ? node.path : splitParent(node.path).parent;
// // //         const isDrop = dropTarget === node.path;
// // //         const { Icon, color } = isFolder ? { Icon: Folder, color: '#94a3b8' } : getFileIcon(node.name);
// // //         return (
// // //             <React.Fragment key={node.path}>
// // //                 <div
// // //                     draggable={!readOnly && !isRenaming}
// // //                     onDragStart={(e) => { e.dataTransfer.effectAllowed = 'move'; try { e.dataTransfer.setData('text/plain', node.path); } catch { } setDragSrc(node.path); }}
// // //                     onDragEnd={() => { setDragSrc(null); setDropTarget(null); }}
// // //                     onDragOver={(e) => { if (!dragSrc) return; e.preventDefault(); e.stopPropagation(); setDropTarget(isFolder ? node.path : dropDir); }}
// // //                     onDragLeave={() => setDropTarget((t) => (t === node.path || t === dropDir ? null : t))}
// // //                     onDrop={(e) => { e.preventDefault(); e.stopPropagation(); handleDrop(dropDir); }}
// // //                     onClick={() => (isFolder ? toggleFolder(node.path) : onOpen(node.path))}
// // //                     onContextMenu={(e) => { e.preventDefault(); if (!readOnly) setCtx({ x: e.clientX, y: e.clientY, node }); }}
// // //                     title={node.path}
// // //                     style={{
// // //                         display: 'flex', alignItems: 'center', height: ROW_H, paddingLeft: 8 + depth * INDENT, paddingRight: 8,
// // //                         background: isActive ? '#37373d' : isDrop ? VS.selection : 'transparent',
// // //                         color: VS.text, fontSize: 12.5, cursor: 'pointer', userSelect: 'none', whiteSpace: 'nowrap', overflow: 'hidden',
// // //                     }}
// // //                     onMouseEnter={(e) => { if (!isActive && !isDrop) (e.currentTarget as HTMLDivElement).style.background = VS.hover; }}
// // //                     onMouseLeave={(e) => { if (!isActive && !isDrop) (e.currentTarget as HTMLDivElement).style.background = 'transparent'; }}
// // //                 >
// // //                     {isFolder ? (<span style={{ width: 14, display: 'flex', alignItems: 'center' }}>{isOpen ? <ChevronDown size={12} /> : <ChevronRight size={12} />}</span>) : (<span style={{ width: 14 }} />)}
// // //                     {isFolder && isOpen ? <FolderOpen size={14} color={color} style={{ marginRight: 6, flexShrink: 0 }} /> : <Icon size={14} color={color} style={{ marginRight: 6, flexShrink: 0 }} />}
// // //                     {isRenaming ? renderInlineInput(commitRename, () => setRenamePath(null))
// // //                         : (<span style={{ overflow: 'hidden', textOverflow: 'ellipsis' }}>{node.name}</span>)}
// // //                 </div>
// // //                 {isFolder && isOpen && pending?.parentPath === node.path && (
// // //                     <div style={{ paddingLeft: 8 + (depth + 1) * INDENT, height: ROW_H, display: 'flex', alignItems: 'center' }}>
// // //                         {renderInlineInput(commitCreate, () => setPending(null), pending.type === 'folder' ? 'folder name' : 'file name')}
// // //                     </div>
// // //                 )}
// // //                 {isFolder && isOpen && node.children?.map((c) => renderRow(c, depth + 1))}
// // //             </React.Fragment>
// // //         );
// // //     };

// // //     const ctxItems = ctx ? [
// // //         { label: 'New File…', icon: FilePlus, action: () => beginCreate('file', ctx.node.type === 'folder' ? ctx.node.path : splitParent(ctx.node.path).parent) },
// // //         { label: 'New Folder…', icon: FolderPlus, action: () => beginCreate('folder', ctx.node.type === 'folder' ? ctx.node.path : splitParent(ctx.node.path).parent) },
// // //         { label: 'Rename…', icon: Pencil, action: () => beginRename(ctx.node) },
// // //         { label: 'Duplicate', icon: Copy, action: () => ctx.node.type === 'file' && duplicateFile(ctx.node.path), disabled: ctx.node.type !== 'file' },
// // //         { label: 'Delete', icon: Trash2, action: () => { if (confirm(`Delete ${ctx.node.path}?`)) deleteNode(ctx.node.path); }, danger: true },
// // //     ] : [];

// // //     return (
// // //         <div style={{ display: 'flex', flexDirection: 'column', height: '100%', background: VS.sidebarBg, color: VS.text, fontSize: 12 }}>
// // //             <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', padding: '6px 10px', textTransform: 'uppercase', fontSize: 11, letterSpacing: '0.5px', color: '#bbbbbb' }}>
// // //                 <span>Explorer</span>
// // //                 {!readOnly && (
// // //                     <div style={{ display: 'flex', gap: 4 }}>
// // //                         <button title="New File" aria-label="New File" onClick={() => beginCreate('file', '/')} style={miniBtn}><FilePlus size={14} /></button>
// // //                         <button title="New Folder" aria-label="New Folder" onClick={() => beginCreate('folder', '/')} style={miniBtn}><FolderPlus size={14} /></button>
// // //                     </div>
// // //                 )}
// // //             </div>
// // //             <div style={{ flex: 1, overflow: 'auto', background: dropTarget === '/' ? 'rgba(9,71,113,0.35)' : 'transparent' }}
// // //                 onDragOver={(e) => { if (!dragSrc) return; e.preventDefault(); setDropTarget('/'); }}
// // //                 onDragLeave={(e) => { if (e.currentTarget === e.target) setDropTarget((t) => (t === '/' ? null : t)); }}
// // //                 onDrop={(e) => { e.preventDefault(); handleDrop('/'); }}>
// // //                 {pending?.parentPath === '/' && (
// // //                     <div style={{ paddingLeft: 8, height: ROW_H, display: 'flex', alignItems: 'center' }}>
// // //                         {renderInlineInput(commitCreate, () => setPending(null), pending.type === 'folder' ? 'folder name' : 'file name')}
// // //                     </div>
// // //                 )}
// // //                 {tree.map((n) => renderRow(n, 0))}
// // //             </div>
// // //             {ctx && createPortal(
// // //                 <div style={{ position: 'fixed', top: Math.min(ctx.y, window.innerHeight - 190), left: Math.min(ctx.x, window.innerWidth - 200), zIndex: MAX_LAYER, background: '#252526', border: '1px solid #454545', borderRadius: 4, boxShadow: '0 4px 16px rgba(0,0,0,0.5)', minWidth: 180, padding: '4px 0' }} onClick={(e) => e.stopPropagation()}>
// // //                     {ctxItems.map((item, i) => (
// // //                         <div key={i} onClick={() => { if (!(item as any).disabled) { item.action(); setCtx(null); } }}
// // //                             style={{ padding: '6px 12px', cursor: (item as any).disabled ? 'not-allowed' : 'pointer', color: (item as any).disabled ? '#5a5a5a' : ((item as any).danger ? '#f87171' : VS.text), display: 'flex', alignItems: 'center', gap: 8, fontSize: 12.5 }}
// // //                             onMouseEnter={(e) => !(item as any).disabled && (e.currentTarget.style.background = VS.selection)}
// // //                             onMouseLeave={(e) => (e.currentTarget.style.background = 'transparent')}>
// // //                             <item.icon size={14} /> {item.label}
// // //                         </div>
// // //                     ))}
// // //                 </div>, document.body)}
// // //         </div>
// // //     );
// // // };
// // // const miniBtn: React.CSSProperties = { background: 'transparent', border: 'none', color: VS.text, cursor: 'pointer', padding: 2, borderRadius: 3, display: 'flex', alignItems: 'center' };
// // // function getDefaultContent(path: string): string {
// // //     if (path.endsWith('.json')) return '{}\n';
// // //     if (path.endsWith('.md')) return `# ${path.split('/').pop()}\n`;
// // //     if (path.endsWith('.css')) return '/* styles */\n';
// // //     if (path.endsWith('.html')) return '<!DOCTYPE html>\n<html>\n<head></head>\n<body></body>\n</html>\n';
// // //     return '// new file\n';
// // // }

// // // // ════════════════════════════════════════════════════════════════════════════
// // // // SEARCH VIEW
// // // // ════════════════════════════════════════════════════════════════════════════
// // // const SearchView: React.FC<{ onOpen: (p: string) => void }> = ({ onOpen }) => {
// // //     const { sandpack } = useSandpack();
// // //     const [q, setQ] = useState('');
// // //     const results = useMemo(() => {
// // //         if (!q.trim()) return [];
// // //         const needle = q.toLowerCase();
// // //         const out: Array<{ path: string; line: number; text: string }> = [];
// // //         for (const [path, obj] of Object.entries(sandpack.files)) {
// // //             if (typeof obj.code !== 'string' || obj.code.startsWith(BASE64_PREFIX)) continue;
// // //             const lines = obj.code.split('\n');
// // //             for (let i = 0; i < lines.length; i++) {
// // //                 if (lines[i].toLowerCase().includes(needle)) out.push({ path: path.startsWith('/') ? path : '/' + path, line: i + 1, text: lines[i].trim().slice(0, 120) });
// // //                 if (out.length >= 200) return out;
// // //             }
// // //         }
// // //         return out;
// // //     }, [q, sandpack.files]);
// // //     return (
// // //         <div style={{ display: 'flex', flexDirection: 'column', height: '100%', background: VS.sidebarBg }}>
// // //             <div style={{ padding: '8px 10px', textTransform: 'uppercase', fontSize: 11, letterSpacing: '0.5px', color: '#bbbbbb', fontWeight: 600 }}>Search</div>
// // //             <input value={q} onChange={(e) => setQ(e.target.value)} placeholder="Search files…" aria-label="Search files"
// // //                 style={{ margin: '0 10px 8px', padding: '5px 8px', background: VS.editorBg, color: '#fff', border: `1px solid ${VS.borderStrong}`, outline: 'none', borderRadius: 3, fontSize: 12 }} />
// // //             <div style={{ flex: 1, overflow: 'auto', fontSize: 12 }}>
// // //                 {q && <div style={{ padding: '4px 10px', color: VS.textDim }}>{results.length}{results.length >= 200 ? '+' : ''} results</div>}
// // //                 {results.map((r, i) => (
// // //                     <div key={i} onClick={() => onOpen(r.path)}
// // //                         style={{ padding: '4px 10px', cursor: 'pointer', color: VS.text }}
// // //                         onMouseEnter={(e) => (e.currentTarget.style.background = VS.hover)}
// // //                         onMouseLeave={(e) => (e.currentTarget.style.background = 'transparent')}>
// // //                         <div style={{ fontSize: 11, color: VS.textDim }}>{r.path}:{r.line}</div>
// // //                         <div style={{ fontSize: 12, whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>{r.text}</div>
// // //                     </div>
// // //                 ))}
// // //             </div>
// // //         </div>
// // //     );
// // // };

// // // // ════════════════════════════════════════════════════════════════════════════
// // // // SCM / RUN VIEWS
// // // // ════════════════════════════════════════════════════════════════════════════
// // // const SCMView: React.FC<{ onPush: () => void; isPushing: boolean }> = ({ onPush, isPushing }) => (
// // //     <div style={{ display: 'flex', flexDirection: 'column', height: '100%', background: VS.sidebarBg, padding: 16 }}>
// // //         <div style={{ textTransform: 'uppercase', fontSize: 11, letterSpacing: '0.5px', color: '#bbbbbb', fontWeight: 600, marginBottom: 12 }}>Source Control</div>
// // //         <div style={{ color: VS.textDim, fontSize: 12, marginBottom: 16 }}>Commit & push your workspace to Daytona Cloud.</div>
// // //         <button onClick={onPush} disabled={isPushing} style={{ padding: '8px 12px', background: VS.accent, color: '#fff', border: 'none', borderRadius: 3, cursor: isPushing ? 'wait' : 'pointer', fontWeight: 600, fontSize: 12, display: 'flex', alignItems: 'center', gap: 6, justifyContent: 'center' }}>
// // //             {isPushing ? <Loader2 size={13} className="mlab-spin" /> : <CloudUpload size={13} />} {isPushing ? 'Pushing…' : 'Push to Cloud'}
// // //         </button>
// // //     </div>
// // // );

// // // const RunView: React.FC<{ onRun: () => void; onShowTerminal: () => void }> = ({ onRun, onShowTerminal }) => (
// // //     <div style={{ display: 'flex', flexDirection: 'column', height: '100%', background: VS.sidebarBg, padding: 16 }}>
// // //         <div style={{ textTransform: 'uppercase', fontSize: 11, letterSpacing: '0.5px', color: '#bbbbbb', fontWeight: 600, marginBottom: 12 }}>Run</div>
// // //         <div style={{ color: VS.textDim, fontSize: 12, marginBottom: 16 }}>Execute your code or open the terminal to install dependencies.</div>
// // //         <button onClick={onRun} style={{ padding: '8px 12px', background: '#94c73d', color: '#073f4e', border: 'none', borderRadius: 3, cursor: 'pointer', fontWeight: 800, fontSize: 12, display: 'flex', alignItems: 'center', gap: 6, justifyContent: 'center', marginBottom: 10 }}>
// // //             <Play size={13} fill="#073f4e" /> Run Code
// // //         </button>
// // //         <button onClick={onShowTerminal} style={{ padding: '8px 12px', background: VS.borderStrong, color: '#fff', border: 'none', borderRadius: 3, cursor: 'pointer', fontWeight: 600, fontSize: 12, display: 'flex', alignItems: 'center', gap: 6, justifyContent: 'center' }}>
// // //             <SquareTerminal size={13} /> Show Terminal
// // //         </button>
// // //     </div>
// // // );

// // // // ════════════════════════════════════════════════════════════════════════════
// // // // EDITOR TABS + BREADCRUMBS
// // // // ════════════════════════════════════════════════════════════════════════════
// // // const EditorTabs: React.FC<{ open: string[]; active: string | null; onSelect: (p: string) => void; onClose: (p: string) => void; }> = ({ open, active, onSelect, onClose }) => {
// // //     const activeRef = useRef<HTMLDivElement | null>(null);
// // //     useEffect(() => { activeRef.current?.scrollIntoView?.({ block: 'nearest', inline: 'nearest' }); }, [active, open.length]);
// // //     return (
// // //         <div style={{ display: 'flex', background: VS.tabBg, borderBottom: `1px solid ${VS.editorBg}`, overflowX: 'auto', overflowY: 'hidden', flexShrink: 0, minHeight: 34, width: '100%', maxWidth: '100%' }}>
// // //             {open.map((p) => {
// // //                 const name = p.split('/').pop() || p;
// // //                 const isActive = p === active;
// // //                 const { Icon, color } = getFileIcon(name);
// // //                 return (
// // //                     <div key={p} ref={isActive ? activeRef : undefined} className="mlab-tab" title={p}
// // //                         onClick={() => onSelect(p)}
// // //                         onAuxClick={(e) => { if (e.button === 1) { e.preventDefault(); onClose(p); } }}
// // //                         style={{ display: 'flex', alignItems: 'center', gap: 6, padding: '0 10px', height: 34, flexShrink: 0, background: isActive ? VS.tabActiveBg : VS.tabBg, color: isActive ? VS.textBright : VS.textDim, borderRight: `1px solid ${VS.editorBg}`, borderTop: `1px solid ${isActive ? VS.accent : 'transparent'}`, cursor: 'pointer', fontSize: 12.5, whiteSpace: 'nowrap' }}>
// // //                         <Icon size={13} color={color} />
// // //                         <span>{name}</span>
// // //                         <button className="mlab-tab-close" onClick={(e) => { e.stopPropagation(); onClose(p); }} title="Close" aria-label={`Close ${name}`}
// // //                             style={{ background: 'transparent', border: 'none', color: 'inherit', cursor: 'pointer', padding: 0, display: 'flex', opacity: isActive ? 1 : 0 }}>
// // //                             <X size={13} />
// // //                         </button>
// // //                     </div>
// // //                 );
// // //             })}
// // //         </div>
// // //     );
// // // };
// // // const Breadcrumbs: React.FC<{ path: string | null }> = ({ path }) => {
// // //     if (!path) return <div style={{ height: 22, background: VS.editorBg }} />;
// // //     const parts = path.split('/').filter(Boolean);
// // //     return (
// // //         <div style={{ height: 22, display: 'flex', alignItems: 'center', padding: '0 12px', fontSize: 11.5, color: VS.textDim, background: VS.editorBg, borderBottom: `1px solid ${VS.tabBg}`, overflow: 'hidden', flexShrink: 0, width: '100%' }}>
// // //             {parts.map((p, i) => (
// // //                 <React.Fragment key={i}>
// // //                     <span style={{ color: i === parts.length - 1 ? '#d4d4d4' : VS.textDim, whiteSpace: 'nowrap' }}>{p}</span>
// // //                     {i < parts.length - 1 && <ChevronRight size={12} style={{ margin: '0 2px', flexShrink: 0 }} />}
// // //                 </React.Fragment>
// // //             ))}
// // //         </div>
// // //     );
// // // };

// // // // ════════════════════════════════════════════════════════════════════════════
// // // // PREVIEW PANEL
// // // //   • "Fit" mode fills the pane (stretches wide/narrow with the sash).
// // // //   • Device modes emulate a fixed viewport and scale down to fit the pane.
// // // //   • Fullscreen is a floating window: drag the title bar to move, drag any of
// // // //     the 8 edges/corners to resize — edges stay glued to the cursor.
// // // // ════════════════════════════════════════════════════════════════════════════
// // // type Device = 'fit' | 'mobile' | 'tablet' | 'desktop';
// // // const DEVICES: Record<Exclude<Device, 'fit'>, { w: number; h: number; label: string; icon: any }> = {
// // //     mobile: { w: 375, h: 667, label: 'Mobile', icon: Smartphone },
// // //     tablet: { w: 768, h: 1024, label: 'Tablet', icon: Tablet },
// // //     desktop: { w: 1280, h: 800, label: 'Desktop', icon: Monitor },
// // // };
// // // interface Rect { x: number; y: number; w: number; h: number; }
// // // const FS_MIN_W = 320; const FS_MIN_H = 240;
// // // const clampNum = (v: number, lo: number, hi: number) => Math.max(lo, Math.min(hi, v));

// // // interface PreviewPanelProps { src?: string | null; srcDoc?: string; title?: string; reloadKey?: number; onRefresh?: () => void; onRun?: () => void; isRunning?: boolean; onFullscreenChange?: (fs: boolean) => void; header?: React.ReactNode; }
// // // const PreviewPanel: React.FC<PreviewPanelProps> = ({ src, srcDoc, title = 'Preview', reloadKey = 0, onRefresh, onRun, isRunning, onFullscreenChange, header }) => {
// // //     const [fullscreen, setFullscreen] = useState(false);
// // //     const [device, setDevice] = useState<Device>('fit');
// // //     const [rotated, setRotated] = useState(false);
// // //     const [rect, setRect] = useState<Rect | null>(null);
// // //     const [interacting, setInteracting] = useState(false);
// // //     const [boxEl, setBoxEl] = useState<HTMLDivElement | null>(null);
// // //     const [box, setBox] = useState({ w: 0, h: 0 });
// // //     const areaRef = useRef<HTMLDivElement | null>(null);
// // //     const interaction = useRef<null | { mode: 'move' | 'resize'; dir: string; sx: number; sy: number; r0: Rect; pointerId: number }>(null);

// // //     useEffect(() => { onFullscreenChange?.(fullscreen); }, [fullscreen, onFullscreenChange]);

// // //     // Track the size of the preview box so device frames can scale to fit.
// // //     useEffect(() => {
// // //         if (!boxEl) return;
// // //         const measure = () => setBox({ w: boxEl.clientWidth, h: boxEl.clientHeight });
// // //         measure();
// // //         const ro = new ResizeObserver(measure);
// // //         ro.observe(boxEl);
// // //         return () => ro.disconnect();
// // //     }, [boxEl]);

// // //     // Initialise the floating window centred in its area (once).
// // //     useLayoutEffect(() => {
// // //         if (!fullscreen || rect || !areaRef.current) return;
// // //         const aw = areaRef.current.clientWidth; const ah = areaRef.current.clientHeight;
// // //         const w = Math.min(1100, Math.round(aw * 0.9)); const h = Math.min(780, Math.round(ah * 0.92));
// // //         setRect({ x: Math.round((aw - w) / 2), y: Math.round((ah - h) / 2), w, h });
// // //     }, [fullscreen, rect]);

// // //     // Keep the floating window inside the viewport when it resizes; Esc exits.
// // //     useEffect(() => {
// // //         if (!fullscreen) return;
// // //         const onResize = () => {
// // //             const a = areaRef.current; if (!a) return;
// // //             setRect((r) => {
// // //                 if (!r) return r;
// // //                 const w = Math.min(r.w, a.clientWidth); const h = Math.min(r.h, a.clientHeight);
// // //                 return { w, h, x: clampNum(r.x, 0, Math.max(0, a.clientWidth - w)), y: clampNum(r.y, 0, Math.max(0, a.clientHeight - h)) };
// // //             });
// // //         };
// // //         const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') setFullscreen(false); };
// // //         window.addEventListener('resize', onResize); window.addEventListener('keydown', onKey);
// // //         return () => { window.removeEventListener('resize', onResize); window.removeEventListener('keydown', onKey); };
// // //     }, [fullscreen]);

// // //     const begin = (mode: 'move' | 'resize', dir: string) => (e: React.PointerEvent<HTMLElement>) => {
// // //         if (!rect) return;
// // //         if (e.pointerType === 'mouse' && e.button !== 0) return;
// // //         e.preventDefault(); e.stopPropagation();
// // //         try { e.currentTarget.setPointerCapture(e.pointerId); } catch { }
// // //         interaction.current = { mode, dir, sx: e.clientX, sy: e.clientY, r0: { ...rect }, pointerId: e.pointerId };
// // //         setInteracting(true);
// // //         document.body.style.userSelect = 'none';
// // //     };
// // //     const onMove = (e: React.PointerEvent<HTMLElement>) => {
// // //         const it = interaction.current; const area = areaRef.current;
// // //         if (!it || !area || e.pointerId !== it.pointerId) return;
// // //         const bw = area.clientWidth; const bh = area.clientHeight;
// // //         const dx = e.clientX - it.sx; const dy = e.clientY - it.sy;
// // //         let { x, y, w, h } = it.r0;
// // //         if (it.mode === 'move') {
// // //             x = clampNum(x + dx, 0, Math.max(0, bw - w)); y = clampNum(y + dy, 0, Math.max(0, bh - h));
// // //         } else {
// // //             const d = it.dir;
// // //             if (d.includes('e')) w = it.r0.w + dx;
// // //             if (d.includes('s')) h = it.r0.h + dy;
// // //             if (d.includes('w')) { w = it.r0.w - dx; x = it.r0.x + dx; }
// // //             if (d.includes('n')) { h = it.r0.h - dy; y = it.r0.y + dy; }
// // //             if (d.includes('e')) w = Math.min(w, bw - x);
// // //             if (d.includes('s')) h = Math.min(h, bh - y);
// // //             if (d.includes('w') && x < 0) { w += x; x = 0; }
// // //             if (d.includes('n') && y < 0) { h += y; y = 0; }
// // //             if (w < FS_MIN_W) { if (d.includes('w')) x -= (FS_MIN_W - w); w = FS_MIN_W; }
// // //             if (h < FS_MIN_H) { if (d.includes('n')) y -= (FS_MIN_H - h); h = FS_MIN_H; }
// // //         }
// // //         setRect({ x, y, w, h });
// // //     };
// // //     const onEnd = (e: React.PointerEvent<HTMLElement>) => {
// // //         const it = interaction.current; if (!it) return;
// // //         try { e.currentTarget.releasePointerCapture(it.pointerId); } catch { }
// // //         interaction.current = null; setInteracting(false);
// // //         document.body.style.userSelect = '';
// // //     };
// // //     useEffect(() => () => { document.body.style.userSelect = ''; }, []);

// // //     const cycleDevice = (k: Exclude<Device, 'fit'>) => { setDevice((d) => (d === k ? 'fit' : k)); setRotated(false); };

// // //     const dims = device === 'fit' ? null : (rotated ? { w: DEVICES[device].h, h: DEVICES[device].w } : { w: DEVICES[device].w, h: DEVICES[device].h });
// // //     const scale = dims && box.w > 0 && box.h > 0 ? Math.min(1, (box.w - 16) / dims.w, (box.h - 16) / dims.h) : 1;
// // //     // Local srcDoc runs learner code: never grant it the host app's origin.
// // //     const sandboxAttr = srcDoc !== undefined && !src
// // //         ? 'allow-scripts allow-modals allow-forms allow-popups'
// // //         : 'allow-scripts allow-same-origin allow-modals allow-forms allow-popups';

// // //     const iframeEl = (
// // //         <iframe key={reloadKey} src={src || undefined} srcDoc={src ? undefined : srcDoc} title="Preview" sandbox={sandboxAttr}
// // //             style={{ width: '100%', height: '100%', border: 'none', display: 'block', background: '#fff', pointerEvents: interacting ? 'none' : 'auto' }} />
// // //     );

// // //     const toolbar = (
// // //         <div style={{ display: 'flex', alignItems: 'center', gap: 6, background: VS.editorBg, borderBottom: `1px solid ${VS.border}`, padding: '4px 8px', flexShrink: 0, height: 34, minWidth: 0, width: '100%', boxSizing: 'border-box', overflow: 'hidden' }}>
// // //             <div onPointerDown={fullscreen ? begin('move', '') : undefined} onPointerMove={fullscreen ? onMove : undefined} onPointerUp={fullscreen ? onEnd : undefined} onPointerCancel={fullscreen ? onEnd : undefined}
// // //                 style={{ flex: 1, minWidth: 0, height: '100%', display: 'flex', alignItems: 'center', gap: 8, cursor: fullscreen ? 'move' : 'default', touchAction: 'none' }}>
// // //                 <span style={{ color: VS.text, fontSize: 12, fontWeight: 600, flexShrink: 0 }}>{title}</span>
// // //                 {dims && <span style={{ color: VS.textDim, fontSize: 11, whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>{dims.w}×{dims.h}{scale < 1 ? ` · ${Math.round(scale * 100)}%` : ''}</span>}
// // //             </div>
// // //             {fullscreen && onRun && (
// // //                 <button onClick={onRun} disabled={isRunning} title="Run Code (Ctrl+Enter)"
// // //                     style={{ background: '#94c73d', border: 'none', color: '#073f4e', cursor: isRunning ? 'wait' : 'pointer', padding: '4px 10px', borderRadius: 3, fontSize: 11.5, fontWeight: 800, display: 'flex', alignItems: 'center', gap: 5, flexShrink: 0 }}>
// // //                     {isRunning ? <Loader2 size={12} className="mlab-spin" /> : <Play size={12} fill="#073f4e" />}
// // //                     {isRunning ? 'Running…' : 'Run'}
// // //                 </button>
// // //             )}
// // //             {fullscreen && onRun && <div style={{ width: 1, height: 16, background: VS.borderStrong, margin: '0 4px', flexShrink: 0 }} />}
// // //             {(Object.keys(DEVICES) as Array<Exclude<Device, 'fit'>>).map((k) => {
// // //                 const D = DEVICES[k];
// // //                 const on = device === k;
// // //                 return (
// // //                     <button key={k} title={`${D.label} (${D.w}×${D.h}) — click again to fit`} aria-label={D.label} aria-pressed={on} onClick={() => cycleDevice(k)}
// // //                         style={{ background: on ? '#0e639c' : 'transparent', border: 'none', color: on ? '#fff' : VS.text, padding: 4, borderRadius: 3, cursor: 'pointer', display: 'flex', alignItems: 'center', flexShrink: 0 }}>
// // //                         <D.icon size={14} />
// // //                     </button>
// // //                 );
// // //             })}
// // //             <div style={{ width: 1, height: 16, background: VS.borderStrong, margin: '0 4px', flexShrink: 0 }} />
// // //             <button title="Rotate" aria-label="Rotate" disabled={device === 'fit'} onClick={() => setRotated((r) => !r)} style={{ ...tbBtn, opacity: device === 'fit' ? 0.4 : 1, cursor: device === 'fit' ? 'not-allowed' : 'pointer' }}><RotateCw size={14} /></button>
// // //             <button title="Reload" aria-label="Reload" onClick={onRefresh} style={tbBtn}><RefreshCw size={14} /></button>
// // //             <button title={fullscreen ? 'Exit fullscreen (Esc)' : 'Fullscreen preview'} aria-label="Toggle fullscreen preview" onClick={() => setFullscreen((v) => !v)} style={tbBtn}>
// // //                 {fullscreen ? <Minimize2 size={14} /> : <Maximize2 size={14} />}
// // //             </button>
// // //         </div>
// // //     );

// // //     const iframeBox = (
// // //         <div ref={setBoxEl} style={{ flex: 1, display: 'flex', alignItems: 'center', justifyContent: 'center', background: device === 'fit' ? '#fff' : '#111', overflow: 'hidden', minHeight: 0, minWidth: 0, position: 'relative' }}>
// // //             {(src || srcDoc) ? (
// // //                 dims ? (
// // //                     <div style={{ width: dims.w * scale, height: dims.h * scale, flexShrink: 0, boxShadow: '0 0 0 1px #3c3c3c', overflow: 'hidden' }}>
// // //                         <div style={{ width: dims.w, height: dims.h, transform: `scale(${scale})`, transformOrigin: '0 0' }}>{iframeEl}</div>
// // //                     </div>
// // //                 ) : (<div style={{ width: '100%', height: '100%' }}>{iframeEl}</div>)
// // //             ) : (
// // //                 <div style={{ color: '#666', fontSize: 12, textAlign: 'center', padding: 16, margin: 'auto', background: VS.editorBg, width: '100%', height: '100%', display: 'flex', alignItems: 'center', justifyContent: 'center' }}>
// // //                     <span>Preview not ready — press <b>Run Code</b>.</span>
// // //                 </div>
// // //             )}
// // //         </div>
// // //     );

// // //     if (fullscreen) {
// // //         const dirs = ['n', 's', 'e', 'w', 'ne', 'nw', 'se', 'sw'];
// // //         return createPortal(
// // //             <div style={{ position: 'fixed', inset: 0, zIndex: MAX_LAYER, background: 'rgba(0,0,0,0.55)', display: 'flex', flexDirection: 'column' }}>
// // //                 {header && <div style={{ flexShrink: 0, background: VS.editorBg }}>{header}</div>}
// // //                 <div ref={areaRef} style={{ flex: 1, position: 'relative', minHeight: 0, overflow: 'hidden' }}>
// // //                     {rect && (
// // //                         <div style={{ position: 'absolute', left: rect.x, top: rect.y, width: rect.w, height: rect.h, background: VS.editorBg, display: 'flex', flexDirection: 'column', border: `1px solid ${VS.borderStrong}`, boxShadow: '0 24px 64px rgba(0,0,0,0.6)', boxSizing: 'border-box' }}>
// // //                             {toolbar}{iframeBox}
// // //                             {dirs.map((dir) => (
// // //                                 <div key={dir} onPointerDown={begin('resize', dir)} onPointerMove={onMove} onPointerUp={onEnd} onPointerCancel={onEnd} style={handleStyle(dir)} />
// // //                             ))}
// // //                         </div>
// // //                     )}
// // //                 </div>
// // //             </div>,
// // //             document.body
// // //         );
// // //     }
// // //     return (
// // //         <div style={{ display: 'flex', flexDirection: 'column', width: '100%', height: '100%', background: VS.editorBg, minHeight: 0, minWidth: 0, overflow: 'hidden' }}>
// // //             {toolbar}{iframeBox}
// // //         </div>
// // //     );
// // // };
// // // const tbBtn: React.CSSProperties = { background: 'transparent', border: 'none', color: VS.text, padding: 4, borderRadius: 3, cursor: 'pointer', display: 'flex', alignItems: 'center', flexShrink: 0 };
// // // function handleStyle(dir: string): React.CSSProperties {
// // //     const edge = 8; const corner = 16;
// // //     const isN = dir.includes('n'), isS = dir.includes('s'), isE = dir.includes('e'), isW = dir.includes('w');
// // //     const isCorner = dir.length === 2;
// // //     const cursor = ((isN && isW) || (isS && isE)) ? 'nwse-resize' : ((isN && isE) || (isS && isW)) ? 'nesw-resize' : (isN || isS) ? 'ns-resize' : 'ew-resize';
// // //     const s: React.CSSProperties = { position: 'absolute', background: 'transparent', cursor, zIndex: isCorner ? 12 : 11, touchAction: 'none' };
// // //     if (isCorner) {
// // //         s.width = corner; s.height = corner;
// // //         if (isN) s.top = -corner / 2; if (isS) s.bottom = -corner / 2;
// // //         if (isW) s.left = -corner / 2; if (isE) s.right = -corner / 2;
// // //     } else if (isN || isS) {
// // //         s.height = edge; s.left = corner / 2; s.right = corner / 2;
// // //         if (isN) s.top = -edge / 2; else s.bottom = -edge / 2;
// // //     } else {
// // //         s.width = edge; s.top = corner / 2; s.bottom = corner / 2;
// // //         if (isW) s.left = -edge / 2; else s.right = -edge / 2;
// // //     }
// // //     return s;
// // // }

// // // // ════════════════════════════════════════════════════════════════════════════
// // // // STATUS BAR
// // // // ════════════════════════════════════════════════════════════════════════════
// // // interface StatusBarProps {
// // //     engine: ExecutionEngine;
// // //     online: boolean;
// // //     bootComplete?: boolean;
// // //     loadingCloud?: boolean;
// // //     saving?: boolean;
// // //     saved?: boolean;
// // //     dirty?: boolean;
// // //     port?: number;
// // //     branch?: string;
// // //     files?: number;
// // //     isTerminalOpen?: boolean;
// // //     onToggleTerminal?: () => void;
// // // }
// // // const StatusBar: React.FC<StatusBarProps> = ({ engine, online, bootComplete = true, loadingCloud, saving, saved, dirty, port, branch = 'main', files, isTerminalOpen, onToggleTerminal }) => (
// // //     <div style={{ height: 22, background: VS.statusBg, color: '#ffffff', display: 'flex', alignItems: 'center', fontSize: 11.5, padding: '0 10px', gap: 14, flexShrink: 0, width: '100%', boxSizing: 'border-box', overflow: 'hidden', whiteSpace: 'nowrap' }}>
// // //         <span style={{ display: 'flex', alignItems: 'center', gap: 4, flexShrink: 0 }}><GitBranch size={12} /> {branch}</span>
// // //         <span style={{ display: 'flex', alignItems: 'center', gap: 4, opacity: 0.9, flexShrink: 0 }}>
// // //             {engine === 'daytona' ? <Cloud size={12} /> : <Cpu size={12} />}
// // //             {engine === 'daytona' ? 'Daytona Cloud' : engine === 'webcontainer' ? 'WebContainer' : 'Local Sandbox'}
// // //         </span>
// // //         {files != null && <span style={{ opacity: 0.9, flexShrink: 0 }}>{files} files</span>}
// // //         <div style={{ flex: 1, minWidth: 0 }} />
// // //         {!bootComplete && <span style={{ display: 'flex', alignItems: 'center', gap: 4, flexShrink: 0 }}><Loader2 size={11} className="mlab-spin" /> Loading project…</span>}
// // //         {bootComplete && loadingCloud && <span style={{ display: 'flex', alignItems: 'center', gap: 4, flexShrink: 0 }}><Loader2 size={11} className="mlab-spin" /> Loading saved files…</span>}
// // //         {bootComplete && !loadingCloud && saving && <span style={{ display: 'flex', alignItems: 'center', gap: 4, flexShrink: 0 }}><Loader2 size={11} className="mlab-spin" /> Saving…</span>}
// // //         {bootComplete && !loadingCloud && !saving && dirty && <span style={{ opacity: 0.9, flexShrink: 0 }}>Unsaved…</span>}
// // //         {bootComplete && !loadingCloud && !saving && !dirty && saved && <span style={{ display: 'flex', alignItems: 'center', gap: 4, flexShrink: 0 }}><CheckCircle2 size={11} /> Saved</span>}
// // //         <span style={{ display: 'flex', alignItems: 'center', gap: 4, flexShrink: 0 }}>{online ? <Wifi size={11} /> : <WifiOff size={11} />} {online ? 'Online' : 'Offline draft'}</span>
// // //         {port != null && <span style={{ flexShrink: 0 }}>Port {port}</span>}
// // //         <span style={{ flexShrink: 0 }}>UTF-8</span><span style={{ flexShrink: 0 }}>LF</span>
// // //         {onToggleTerminal && (
// // //             <button onClick={onToggleTerminal} style={{ background: 'rgba(255,255,255,0.14)', border: 'none', color: '#fff', cursor: 'pointer', display: 'flex', alignItems: 'center', gap: 4, flexShrink: 0, padding: '1px 7px', borderRadius: 3, fontWeight: 600 }} title="Toggle Terminal (Ctrl+`)">
// // //                 <SquareTerminal size={12} /> {isTerminalOpen ? 'Hide Terminal' : 'Show Terminal'}
// // //             </button>
// // //         )}
// // //     </div>
// // // );

// // // // ════════════════════════════════════════════════════════════════════════════
// // // // COMMAND PALETTE
// // // // ════════════════════════════════════════════════════════════════════════════
// // // interface PaletteCmd { id: string; label: string; category?: string; shortcut?: string; run: () => void; }
// // // const CommandPalette: React.FC<{ open: boolean; commands: PaletteCmd[]; onClose: () => void; }> = ({ open, commands, onClose }) => {
// // //     const [q, setQ] = useState(''); const [idx, setIdx] = useState(0);
// // //     const inputRef = useRef<HTMLInputElement>(null);
// // //     const listRef = useRef<HTMLDivElement>(null);
// // //     useEffect(() => { if (open) { setQ(''); setIdx(0); setTimeout(() => inputRef.current?.focus(), 20); } }, [open]);
// // //     const filtered = useMemo(() => { const n = q.toLowerCase().trim(); if (!n) return commands; return commands.filter(c => c.label.toLowerCase().includes(n) || (c.category || '').toLowerCase().includes(n)); }, [q, commands]);
// // //     useEffect(() => { (listRef.current?.children[idx] as HTMLElement | undefined)?.scrollIntoView?.({ block: 'nearest' }); }, [idx]);
// // //     if (!open) return null;
// // //     return createPortal(
// // //         <div onClick={onClose} style={{ position: 'fixed', inset: 0, zIndex: MAX_LAYER, background: 'rgba(0,0,0,0.35)', display: 'flex', justifyContent: 'center', alignItems: 'flex-start', paddingTop: '10vh' }}>
// // //             <div onClick={(e) => e.stopPropagation()} role="dialog" aria-label="Command palette" style={{ width: 'min(600px, 90vw)', background: VS.sidebarBg, border: '1px solid #454545', borderRadius: 4, boxShadow: '0 20px 60px rgba(0,0,0,0.6)', overflow: 'hidden' }}>
// // //                 <input ref={inputRef} value={q} onChange={(e) => { setQ(e.target.value); setIdx(0); }} placeholder="Type a command…"
// // //                     onKeyDown={(e) => {
// // //                         if (e.key === 'Escape') onClose();
// // //                         if (e.key === 'ArrowDown') { e.preventDefault(); setIdx(i => Math.min(filtered.length - 1, i + 1)); }
// // //                         if (e.key === 'ArrowUp') { e.preventDefault(); setIdx(i => Math.max(0, i - 1)); }
// // //                         if (e.key === 'Enter') { const c = filtered[idx]; if (c) { onClose(); c.run(); } }
// // //                     }}
// // //                     style={{ width: '100%', border: 'none', outline: 'none', background: VS.borderStrong, color: VS.textBright, fontSize: 14, padding: '10px 12px', boxSizing: 'border-box' }} />
// // //                 <div ref={listRef} style={{ maxHeight: 320, overflow: 'auto' }}>
// // //                     {filtered.length === 0 && <div style={{ padding: 16, color: '#858585', fontSize: 12 }}>No matching commands.</div>}
// // //                     {filtered.map((c, i) => (
// // //                         <div key={c.id} onMouseEnter={() => setIdx(i)} onClick={() => { onClose(); c.run(); }}
// // //                             style={{ padding: '8px 12px', cursor: 'pointer', background: i === idx ? VS.selection : 'transparent', color: i === idx ? VS.textBright : VS.text, display: 'flex', justifyContent: 'space-between', fontSize: 13 }}>
// // //                             <span>{c.category && <span style={{ color: '#858585', marginRight: 6 }}>{c.category}:</span>}{c.label}</span>
// // //                             {c.shortcut && <span style={{ color: '#858585', fontSize: 11 }}>{c.shortcut}</span>}
// // //                         </div>
// // //                     ))}
// // //                 </div>
// // //             </div>
// // //         </div>,
// // //         document.body
// // //     );
// // // };

// // // // ════════════════════════════════════════════════════════════════════════════
// // // // MENUBAR
// // // // ════════════════════════════════════════════════════════════════════════════
// // // interface MenuItem { label: string; shortcut?: string; onClick: () => void; disabled?: boolean; }
// // // interface MenuDef { label: string; items: MenuItem[]; }
// // // const Menubar: React.FC<{ menus: MenuDef[]; onCommandPalette: () => void; rightSlot?: React.ReactNode; }> = ({ menus, onCommandPalette, rightSlot }) => {
// // //     const [openIdx, setOpenIdx] = useState<number | null>(null);
// // //     useEffect(() => {
// // //         if (openIdx === null) return;
// // //         const close = () => setOpenIdx(null);
// // //         const esc = (e: KeyboardEvent) => { if (e.key === 'Escape') close(); };
// // //         window.addEventListener('click', close); window.addEventListener('keydown', esc);
// // //         return () => { window.removeEventListener('click', close); window.removeEventListener('keydown', esc); };
// // //     }, [openIdx]);
// // //     return (
// // //         // NOTE: overflow must stay visible here or the dropdown menus get clipped.
// // //         <div style={{ display: 'flex', alignItems: 'center', background: VS.menubarBg, color: VS.text, padding: '0 8px', height: 30, borderBottom: `1px solid ${VS.editorBg}`, flexShrink: 0, fontSize: 12.5, width: '100%', boxSizing: 'border-box', position: 'relative', zIndex: 50 }}>
// // //             <div style={{ display: 'flex', alignItems: 'center', gap: 2, position: 'relative', flexShrink: 0 }}>
// // //                 {menus.map((m, i) => (
// // //                     <div key={m.label} style={{ position: 'relative' }}>
// // //                         <button onClick={(e) => { e.stopPropagation(); setOpenIdx(openIdx === i ? null : i); }}
// // //                             onMouseEnter={() => { if (openIdx !== null) setOpenIdx(i); }}
// // //                             style={{ background: openIdx === i ? VS.selection : 'transparent', border: 'none', color: VS.text, padding: '4px 8px', cursor: 'pointer', fontSize: 12.5, borderRadius: 3 }}>
// // //                             {m.label}
// // //                         </button>
// // //                         {openIdx === i && (
// // //                             <div style={{ position: 'absolute', top: '100%', left: 0, marginTop: 2, background: VS.sidebarBg, border: `1px solid ${VS.borderStrong}`, borderRadius: 4, minWidth: 240, boxShadow: '0 6px 24px rgba(0,0,0,0.5)', zIndex: 100, padding: '4px 0' }}>
// // //                                 {m.items.map((it, j) => (
// // //                                     <div key={j} onClick={() => { if (!it.disabled) { setOpenIdx(null); it.onClick(); } }}
// // //                                         style={{ padding: '6px 16px', cursor: it.disabled ? 'not-allowed' : 'pointer', color: it.disabled ? '#5a5a5a' : VS.text, display: 'flex', justifyContent: 'space-between', gap: 24, whiteSpace: 'nowrap' }}
// // //                                         onMouseEnter={(e) => !it.disabled && (e.currentTarget.style.background = VS.selection)}
// // //                                         onMouseLeave={(e) => (e.currentTarget.style.background = 'transparent')}>
// // //                                         <span>{it.label}</span>{it.shortcut && <span style={{ color: '#858585', fontSize: 11 }}>{it.shortcut}</span>}
// // //                                     </div>
// // //                                 ))}
// // //                             </div>
// // //                         )}
// // //                     </div>
// // //                 ))}
// // //             </div>
// // //             <div style={{ flex: 1, display: 'flex', justifyContent: 'center', minWidth: 0, padding: '0 16px' }}>
// // //                 <button onClick={onCommandPalette}
// // //                     style={{ background: 'rgba(255,255,255,0.1)', border: '1px solid rgba(255,255,255,0.15)', color: VS.text, padding: '3px 12px', fontSize: 11.5, borderRadius: 12, cursor: 'pointer', display: 'flex', alignItems: 'center', gap: 6, width: '100%', maxWidth: 400, justifyContent: 'center', minWidth: 0 }}>
// // //                     <Search size={11} style={{ flexShrink: 0 }} />
// // //                     <span style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>Search commands (Ctrl+Shift+P)</span>
// // //                 </button>
// // //             </div>
// // //             <div style={{ display: 'flex', gap: 6, alignItems: 'center', flexShrink: 0 }}>
// // //                 {rightSlot}
// // //             </div>
// // //         </div>
// // //     );
// // // };

// // // // ════════════════════════════════════════════════════════════════════════════
// // // // KEYBOARD SHORTCUTS HOOK
// // // // Scoped to the IDE container (capture phase) so multiple players on one page
// // // // don't all react, and so handled keys never leak into CodeMirror / xterm.
// // // // ════════════════════════════════════════════════════════════════════════════
// // // interface ShortcutHandlers { onSave?: () => void; onRun?: () => void; onPush?: () => void; onPalette?: () => void; onToggleTerminal?: () => void; onToggleSidebar?: () => void; }
// // // function useKeyboardShortcuts(targetRef: React.RefObject<HTMLElement>, handlers: ShortcutHandlers) {
// // //     const h = useRef(handlers); h.current = handlers;
// // //     useEffect(() => {
// // //         const el = targetRef.current; if (!el) return;
// // //         const onKey = (e: KeyboardEvent) => {
// // //             const mod = e.ctrlKey || e.metaKey;
// // //             if (!mod) return;
// // //             const k = e.key.toLowerCase();
// // //             let fn: (() => void) | undefined;
// // //             if (k === 's' && !e.shiftKey) fn = h.current.onSave;
// // //             else if (e.key === 'Enter') fn = h.current.onRun;
// // //             else if (k === 'p' && e.shiftKey) fn = h.current.onPalette;
// // //             else if (k === 'g' && e.shiftKey) fn = h.current.onPush;
// // //             else if (e.key === '`') fn = h.current.onToggleTerminal;
// // //             else if (k === 'b' && !e.shiftKey) fn = h.current.onToggleSidebar;
// // //             if (fn) { e.preventDefault(); e.stopPropagation(); fn(); }
// // //         };
// // //         el.addEventListener('keydown', onKey, true);
// // //         return () => el.removeEventListener('keydown', onKey, true);
// // //     }, [targetRef]);
// // // }

// // // // ════════════════════════════════════════════════════════════════════════════
// // // // ACTIVE FILE & PACKAGE INSTALL BRIDGE
// // // // ════════════════════════════════════════════════════════════════════════════
// // // const ActiveFileSync: React.FC<{
// // //     path: string | null;
// // //     installPkgRef: React.MutableRefObject<((pkgName: string) => void) | null>;
// // // }> = ({ path, installPkgRef }) => {
// // //     const { sandpack } = useSandpack();
// // //     const spRef = useRef(sandpack); spRef.current = sandpack;

// // //     useEffect(() => {
// // //         const sp = spRef.current;
// // //         if (path && sp.files[path] && sp.activeFile !== path) sp.setActiveFile?.(path);
// // //     }, [path, sandpack.files, sandpack.activeFile]);

// // //     useEffect(() => {
// // //         installPkgRef.current = (rawPkg: string) => {
// // //             const sp = spRef.current;
// // //             const cleanPkg = rawPkg.trim().split(/\s+/)[0];
// // //             if (!cleanPkg) return;
// // //             const pkgPath = '/package.json';
// // //             const rawJson = sp.files[pkgPath]?.code || JSON.stringify({ name: 'mlab-workspace-project', type: 'module', dependencies: {} }, null, 2);
// // //             try {
// // //                 const parsed = JSON.parse(rawJson);
// // //                 parsed.dependencies = parsed.dependencies || {};
// // //                 const atIdx = cleanPkg.lastIndexOf('@');
// // //                 const pkgName = atIdx > 0 ? cleanPkg.slice(0, atIdx) : cleanPkg;
// // //                 const pkgVer = atIdx > 0 ? cleanPkg.slice(atIdx + 1) : '*';
// // //                 parsed.dependencies[pkgName] = pkgVer;
// // //                 const updated = JSON.stringify(parsed, null, 2);
// // //                 if (sp.addFile) sp.addFile(pkgPath, updated);
// // //                 else sp.updateFile(pkgPath, updated);
// // //             } catch {
// // //                 /* ignore malformed package.json */
// // //             }
// // //         };
// // //         return () => { installPkgRef.current = null; };
// // //     }, [installPkgRef]);

// // //     return null;
// // // };

// // // // ════════════════════════════════════════════════════════════════════════════
// // // // WEBCONTAINER SYNC BRIDGE
// // // // ════════════════════════════════════════════════════════════════════════════
// // // const WebContainerSyncBridge: React.FC<{ wcInstance: WebContainer | null; blockId: string; readOnly: boolean; canonicalKeysRef: React.MutableRefObject<Set<string>>; onSensitiveFileDetected?: (path: string, content: string) => void; }> = ({ wcInstance, blockId, readOnly, canonicalKeysRef, onSensitiveFileDetected }) => {
// // //     const { sandpack } = useSandpack();
// // //     const spRef = useRef(sandpack); spRef.current = sandpack;
// // //     const sensitiveRef = useRef(onSensitiveFileDetected); sensitiveRef.current = onSensitiveFileDetected;
// // //     const lastCodeRef = useRef<Record<string, string>>({});
// // //     const writingCount = useRef(0);
// // //     if (Object.keys(lastCodeRef.current).length === 0) Object.entries(sandpack.files).forEach(([p, f]) => { lastCodeRef.current[p] = f.code; });

// // //     // sandpack → WebContainer
// // //     useEffect(() => {
// // //         if (!wcInstance || readOnly) return;
// // //         const tid = setTimeout(() => {
// // //             const WORK_DIR = `/${blockId}`;
// // //             const beginWrite = () => { writingCount.current++; };
// // //             const endWrite = () => { writingCount.current = Math.max(0, writingCount.current - 1); };
// // //             Object.entries(sandpack.files).forEach(([path, fileObj]) => {
// // //                 const code = fileObj.code;
// // //                 if (code !== undefined && lastCodeRef.current[path] !== code) {
// // //                     lastCodeRef.current[path] = code;
// // //                     let outCode: string | Uint8Array = code;
// // //                     if (typeof code === 'string') {
// // //                         if (code.startsWith(BASE64_PREFIX)) outCode = decodeBase64ToBytes(code.substring(BASE64_PREFIX.length));
// // //                         else outCode = makeWellFormed(code);
// // //                     }
// // //                     const full = `${WORK_DIR}${path.startsWith('/') ? path : `/${path}`}`;
// // //                     const rel = path.split('/').filter(Boolean);
// // //                     beginWrite();
// // //                     if (rel.length > 1) {
// // //                         wcInstance.fs.mkdir(`${WORK_DIR}/` + rel.slice(0, -1).join('/'), { recursive: true })
// // //                             .then(() => wcInstance.fs.writeFile(full, outCode))
// // //                             .catch(() => wcInstance.fs.writeFile(full, outCode).catch(() => { }))
// // //                             .finally(endWrite);
// // //                     } else wcInstance.fs.writeFile(full, outCode).catch(() => { }).finally(endWrite);
// // //                 }
// // //             });
// // //             Object.keys(lastCodeRef.current).forEach((path) => {
// // //                 if (sandpack.files[path] === undefined) {
// // //                     delete lastCodeRef.current[path];
// // //                     const full = `${WORK_DIR}${path.startsWith('/') ? path : `/${path}`}`;
// // //                     wcInstance.fs.rm(full, { force: true }).catch(() => { });
// // //                 }
// // //             });
// // //         }, 500);
// // //         return () => clearTimeout(tid);
// // //     }, [sandpack.files, wcInstance, blockId, readOnly]);

// // //     // WebContainer → sandpack (npm install, generated files, etc.)
// // //     useEffect(() => {
// // //         if (!wcInstance || readOnly) return;
// // //         let mounted = true; let inFlight = false; let intervalId: any = null; let debounce: any = null; let watcher: any = null;
// // //         const walk = async (dir: string, rel: string, acc: Record<string, string>, seen: Set<string>) => {
// // //             let entries: any[]; try { entries = await wcInstance.fs.readdir(dir, { withFileTypes: true } as any); } catch { return; }
// // //             for (const e of entries) {
// // //                 const name = typeof e === 'string' ? e : e.name;
// // //                 const isDir = typeof e === 'string' ? false : e.isDirectory?.();
// // //                 const rp = `${rel}/${name}`;
// // //                 if (shouldIgnorePath(rp)) continue;
// // //                 seen.add(rp);
// // //                 if (isDir) await walk(`${dir}/${name}`, rp, acc, seen);
// // //                 else {
// // //                     const isBin = BINARY_EXTS.some(x => name.toLowerCase().endsWith(x));
// // //                     try {
// // //                         if (isBin) {
// // //                             const buf = await wcInstance.fs.readFile(`${dir}/${name}`);
// // //                             const cs = 0x8000; const chunks: string[] = [];
// // //                             for (let i = 0; i < buf.length; i += cs) chunks.push(String.fromCharCode.apply(null, Array.from(buf.subarray(i, i + cs))));
// // //                             acc[rp] = `${BASE64_PREFIX}${btoa(chunks.join(''))}`;
// // //                         } else acc[rp] = await wcInstance.fs.readFile(`${dir}/${name}`, 'utf-8');
// // //                     } catch { }
// // //                 }
// // //             }
// // //         };
// // //         const sync = async () => {
// // //             if (writingCount.current > 0 || inFlight || !mounted) return;
// // //             inFlight = true;
// // //             try {
// // //                 const sp = spRef.current;
// // //                 const disk: Record<string, string> = {}; const seen = new Set<string>();
// // //                 await walk(`/${blockId}`, '', disk, seen);
// // //                 for (const [rp, c] of Object.entries(disk)) {
// // //                     if (!mounted) break;
// // //                     const cur = sp.files[rp]?.code;
// // //                     if (c !== cur && c !== lastCodeRef.current[rp]) {
// // //                         lastCodeRef.current[rp] = c; canonicalKeysRef.current.add(rp);
// // //                         if (isSensitivePath(rp)) sensitiveRef.current?.(rp, c);
// // //                         if (sp.files[rp] !== undefined) sp.updateFile(rp, c);
// // //                         else sp.addFile?.(rp, c);
// // //                     }
// // //                 }
// // //                 for (const spPath of Object.keys(sp.files)) {
// // //                     const cp = spPath.startsWith('/') ? spPath : `/${spPath}`;
// // //                     if (!seen.has(cp) && !shouldIgnorePath(cp)) {
// // //                         delete lastCodeRef.current[cp]; canonicalKeysRef.current.delete(cp);
// // //                         sp.deleteFile?.(cp);
// // //                     }
// // //                 }
// // //             } catch { }
// // //             inFlight = false;
// // //         };
// // //         const setup = async () => {
// // //             try {
// // //                 const w = (wcInstance.fs as any).watch?.(`/${blockId}`, { recursive: true }, () => { if (debounce) clearTimeout(debounce); debounce = setTimeout(sync, 400); });
// // //                 if (w && typeof w.close === 'function') watcher = w;
// // //                 else throw new Error('no watch');
// // //             } catch { intervalId = setInterval(sync, 2500); }
// // //         };
// // //         setup();
// // //         return () => { mounted = false; if (intervalId) clearInterval(intervalId); if (debounce) clearTimeout(debounce); if (watcher?.close) try { watcher.close(); } catch { } };
// // //     }, [wcInstance, blockId, canonicalKeysRef, readOnly]);
// // //     return null;
// // // };

// // // // ════════════════════════════════════════════════════════════════════════════
// // // // STATE HARVESTER
// // // // Debounced sandpack → parent bridge. Ignores the mount-time file set (which
// // // // includes template-merged files) so it never counts as a user edit.
// // // // ════════════════════════════════════════════════════════════════════════════
// // // const StateHarvester: React.FC<{
// // //     readOnly: boolean;
// // //     onChange: (a: { snapshot: string; dependencies: Record<string, string>; immediate: boolean }) => void;
// // //     onLiveFiles?: (f: Record<string, string>) => void;
// // //     envConsentRef: React.MutableRefObject<Record<string, 'saved' | 'local'>>;
// // // }> = ({ readOnly, onChange, onLiveFiles, envConsentRef }) => {
// // //     const { sandpack } = useSandpack();
// // //     const spRef = useRef(sandpack); spRef.current = sandpack;
// // //     const onChangeRef = useRef(onChange); onChangeRef.current = onChange;
// // //     const onLiveRef = useRef(onLiveFiles); onLiveRef.current = onLiveFiles;
// // //     const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
// // //     const baselineRef = useRef<Record<string, string> | null>(null);
// // //     const touchedRef = useRef(false);

// // //     const collect = useCallback((): Record<string, string> => {
// // //         const cur: Record<string, string> = {};
// // //         for (const [p, f] of Object.entries(spRef.current.files)) {
// // //             const cp = p.startsWith('/') ? p : `/${p}`;
// // //             if (f && !f.hidden && typeof f.code === 'string') cur[cp] = f.code;
// // //         }
// // //         return cur;
// // //     }, []);

// // //     const harvest = useCallback(() => {
// // //         const cur = collect();
// // //         onLiveRef.current?.(cur);
// // //         let deps = {}; try { if (cur['/package.json']) deps = JSON.parse(cur['/package.json']).dependencies || {}; } catch { }
// // //         const snapshot = createSafeSnapshot(cur, envConsentRef.current);
// // //         onChangeRef.current({ snapshot, dependencies: deps, immediate: false });
// // //     }, [collect, envConsentRef]);

// // //     useEffect(() => {
// // //         if (readOnly) return;
// // //         const cur = collect();
// // //         if (baselineRef.current === null) { baselineRef.current = cur; return; }
// // //         if (!touchedRef.current) {
// // //             const base = baselineRef.current;
// // //             const keys = new Set([...Object.keys(base), ...Object.keys(cur)]);
// // //             let same = true;
// // //             for (const k of keys) { if (base[k] !== cur[k]) { same = false; break; } }
// // //             if (same) return;
// // //             touchedRef.current = true;
// // //         }
// // //         if (timer.current) clearTimeout(timer.current);
// // //         timer.current = setTimeout(harvest, 250);
// // //         return () => { if (timer.current) clearTimeout(timer.current); };
// // //     }, [sandpack.files, readOnly, collect, harvest]);

// // //     return null;
// // // };

// // // let globalNpmMutex: Promise<void> = Promise.resolve();

// // // // ════════════════════════════════════════════════════════════════════════════
// // // // MAIN COMPONENT
// // // // ════════════════════════════════════════════════════════════════════════════
// // // export const CodeSandboxPlayer: React.FC<CodeSandboxPlayerProps> = ({
// // //     block, learnerAns, onChange, readOnly = false, portalTarget, submissionId, height = 750,
// // // }) => {
// // //     const toast = useToast();
// // //     const [isMaximized, setIsMaximized] = useState(false);
// // //     const [previewFullscreen, setPreviewFullscreen] = useState(false);
// // //     const [pendingZipFile, setPendingZipFile] = useState<Blob | null>(null);
// // //     const onChangeRef = useRef(onChange);
// // //     const blockRef = useRef(block); blockRef.current = block;

// // //     const [showGithubModal, setShowGithubModal] = useState(false);
// // //     const [githubUrl, setGithubUrl] = useState('');
// // //     const [isFetchingGithub, setIsFetchingGithub] = useState(false);

// // //     const [isOnline, setIsOnline] = useState<boolean>(() => (typeof navigator !== 'undefined' ? navigator.onLine : true));
// // //     const [isPushingDaytona, setIsPushingDaytona] = useState(false);
// // //     const [queuedDaytonaPush, setQueuedDaytonaPush] = useState(false);
// // //     const [cloudPreview, setCloudPreview] = useState<{ url: string; token?: string } | null>(null);
// // //     const [localHtmlSrcDoc, setLocalHtmlSrcDoc] = useState<string>('');
// // //     const [forceDaytonaFallback, setForceDaytonaFallback] = useState(false);
// // //     const [loadingCloudSnapshot, setLoadingCloudSnapshot] = useState(false);

// // //     // Shell state
// // //     const [activeView, setActiveView] = useState<ActivityView>('explorer');
// // //     const [openTabs, setOpenTabs] = useState<string[]>([]);
// // //     const [activeTab, setActiveTab] = useState<string | null>(null);
// // //     const openTabsRef = useRef<string[]>([]); openTabsRef.current = openTabs;
// // //     const [cmdOpen, setCmdOpen] = useState(false);
// // //     const [saving, setSaving] = useState(false);
// // //     const [justSaved, setJustSaved] = useState(false);
// // //     const [dirty, setDirty] = useState(false);
// // //     const [isTerminalOpen, setIsTerminalOpen] = useState(true);

// // //     const [pendingEnvQueue, setPendingEnvQueue] = useState<Array<{ path: string; content: string }>>([]);
// // //     const envConsentRef = useRef<Record<string, 'saved' | 'local'>>({});
// // //     const installPkgRef = useRef<((pkgName: string) => void) | null>(null);
// // //     const hasLocalEditsRef = useRef<boolean>(false);
// // //     const hydratedStoragePathRef = useRef<string>('');
// // //     const previewUrlRef = useRef('');

// // //     useEffect(() => { onChangeRef.current = onChange; }, [onChange]);
// // //     const safeBlockId = useMemo(() => sanitizeBlockId(block?.id), [block?.id]);
// // //     const resolvedSubmissionId = useMemo(() => {
// // //         if (submissionId) return submissionId;
// // //         if (typeof window === 'undefined') return '';
// // //         return new URLSearchParams(window.location.search).get('submissionId') || '';
// // //     }, [submissionId]);

// // //     const assignedPort = useMemo(() => {
// // //         let h = 0; const s = safeBlockId;
// // //         for (let i = 0; i < s.length; i++) h = s.charCodeAt(i) + ((h << 5) - h);
// // //         return 5000 + (Math.abs(h) % 1000);
// // //     }, [safeBlockId]);

// // //     // Stable signature of the starter code so a new-but-equal object from the
// // //     // parent doesn't re-trigger hydration (and cancel in-flight fetches).
// // //     const starterKey = useMemo(() => {
// // //         const f = block?.initialFiles || {};
// // //         const keys = Object.keys(f);
// // //         const total = keys.reduce((n, k) => n + (f[k]?.length || 0), 0);
// // //         return `${keys.length}:${total}`;
// // //     }, [block?.initialFiles]);

// // //     const notify = useCallback((type: 'error' | 'info', message: string) => {
// // //         (toast as any)?.[type]?.(message);
// // //     }, [toast]);

// // //     const queueEnvConsent = useCallback((path: string, content: string) => {
// // //         const cp = path.startsWith('/') ? path : `/${path}`;
// // //         if (!isSensitivePath(cp)) return;
// // //         if (envConsentRef.current[cp]) return;
// // //         let stored: 'saved' | 'local' | null = null;
// // //         try { stored = localStorage.getItem(envConsentKey(safeBlockId, cp)) as 'saved' | 'local' | null; } catch { }
// // //         if (stored === 'saved' || stored === 'local') { envConsentRef.current[cp] = stored; return; }
// // //         setPendingEnvQueue(prev => prev.some(i => i.path === cp) ? prev : [...prev, { path: cp, content }]);
// // //     }, [safeBlockId]);

// // //     const resolveEnvConsent = useCallback((choice: 'saved' | 'local') => {
// // //         if (pendingEnvQueue.length === 0) return;
// // //         const { path, content } = pendingEnvQueue[0];
// // //         envConsentRef.current[path] = choice;
// // //         try {
// // //             localStorage.setItem(envConsentKey(safeBlockId, path), choice);
// // //             if (choice === 'local') localStorage.setItem(envContentKey(safeBlockId, path), content);
// // //             else localStorage.removeItem(envContentKey(safeBlockId, path));
// // //         } catch { }
// // //         setPendingEnvQueue(prev => prev.slice(1));
// // //         flushSaveRef.current(true);
// // //     }, [pendingEnvQueue, safeBlockId]);

// // //     const initialBootData = useMemo(() => {
// // //         const parsedFiles = parseAndRepairLearnerSnapshot(learnerAns?.snapshot || learnerAns, block?.template);
// // //         const hasInlineSnapshot = Boolean(parsedFiles && Object.keys(parsedFiles).length > 0 && !learnerAns?.storagePath);
// // //         const raw = hasInlineSnapshot ? parsedFiles! : { ...(block?.initialFiles || {}) };
// // //         const filesToLoad = sanitizeProjectFiles(raw);
// // //         const localEnv = loadLocalOnlyEnvFiles(safeBlockId);
// // //         Object.entries(localEnv).forEach(([p, c]) => { filesToLoad[p] = c; envConsentRef.current[p] = 'local'; });
// // //         const tpl = getEffectiveTemplate(filesToLoad, block?.template);
// // //         return {
// // //             files: processProjectData(filesToLoad, assignedPort, tpl, safeBlockId),
// // //             template: tpl,
// // //             hasSnapshot: hasInlineSnapshot,
// // //         };
// // //         // eslint-disable-next-line react-hooks/exhaustive-deps
// // //     }, [safeBlockId]);

// // //     const [lockedFiles, setLockedFiles] = useState(() => initialBootData.files);
// // //     const lockedFilesRef = useRef(lockedFiles);
// // //     useEffect(() => { lockedFilesRef.current = lockedFiles; }, [lockedFiles]);

// // //     // ══════════════════════════════════════════════════════════════════════════
// // //     // BOOT GATE — do not mount the interactive editor until the authoritative
// // //     // file set has landed, so users never type into starter code that would be
// // //     // discarded when the storage fetch completes.
// // //     // ══════════════════════════════════════════════════════════════════════════
// // //     const [bootComplete, setBootComplete] = useState<boolean>(() => {
// // //         if (learnerAns?.storagePath) return false;
// // //         const hasInlineStarter = Boolean(block?.initialFiles && Object.keys(block.initialFiles).length > 0);
// // //         if (block?.initialFilesStoragePath && !hasInlineStarter && !initialBootData.hasSnapshot) return false;
// // //         return true;
// // //     });

// // //     const [template, setTemplate] = useState<any>(() => initialBootData.template);
// // //     const latestFrontendFilesRef = useRef<Record<string, string>>(initialBootData.files);
// // //     const hadInitialSnapshotRef = useRef<boolean>(initialBootData.hasSnapshot);
// // //     const [runId, setRunId] = useState(Date.now().toString());

// // //     const executionEngine: ExecutionEngine = useMemo(() => {
// // //         const rawTpl = String(block?.template || template || '').toLowerCase();
// // //         if (forceDaytonaFallback) return 'daytona';
// // //         if (['node', 'python', 'sql'].includes(rawTpl)) return 'daytona';
// // //         const isReact = rawTpl.includes('react') || Object.keys(lockedFiles).some(p => /\.(jsx|tsx)$/i.test(p));
// // //         if (isReact) return (typeof window !== 'undefined' && Boolean((window as any).crossOriginIsolated)) ? 'webcontainer' : 'daytona';
// // //         return 'local-browser';
// // //     }, [block?.template, template, lockedFiles, forceDaytonaFallback]);

// // //     const canonicalKeysRef = useRef<Set<string>>(new Set(Object.keys(initialBootData.files).map(p => p.startsWith('/') ? p : '/' + p)));

// // //     const saveDebounceRef = useRef<ReturnType<typeof setTimeout> | null>(null);
// // //     const lastSavedSnapshotRef = useRef<string>(
// // //         initialBootData.hasSnapshot ? createSafeSnapshot(initialBootData.files, envConsentRef.current) : ''
// // //     );
// // //     const warnedDroppedFilesRef = useRef<Set<string>>(new Set());

// // //     // 1. Recover unflushed offline draft from IndexedDB once on mount
// // //     useEffect(() => {
// // //         let mounted = true;
// // //         loadOfflineDraft(`web_sandbox_${safeBlockId}`).then((cached) => {
// // //             if (!mounted || !cached || !cached.dirty || !cached.files || Object.keys(cached.files).length === 0) return;
// // //             const remoteMs = learnerAns?.lastSavedAt ? new Date(learnerAns.lastSavedAt).getTime() : 0;
// // //             const localMs = cached.updatedAt ? new Date(cached.updatedAt).getTime() : 0;
// // //             if (localMs > remoteMs && !hasLocalEditsRef.current) {
// // //                 const sanitized = sanitizeProjectFiles(cached.files);
// // //                 const tpl = getEffectiveTemplate(sanitized, block?.template);
// // //                 const processed = processProjectData(sanitized, assignedPort, tpl, safeBlockId);
// // //                 setLockedFiles(processed);
// // //                 setTemplate(resolveSandpackTemplate(tpl));
// // //                 latestFrontendFilesRef.current = processed;
// // //                 canonicalKeysRef.current = new Set(Object.keys(processed).map(p => p.startsWith('/') ? p : '/' + p));
// // //                 hadInitialSnapshotRef.current = true;
// // //                 hasLocalEditsRef.current = true;
// // //                 setOpenTabs([]);
// // //                 setActiveTab(null);
// // //                 setRunId(Date.now().toString());
// // //                 setBootComplete(true);
// // //                 setLoadingCloudSnapshot(false);
// // //                 setTimeout(() => flushSaveRef.current(true), 500);
// // //             }
// // //         });
// // //         return () => { mounted = false; };
// // //         // eslint-disable-next-line react-hooks/exhaustive-deps
// // //     }, [safeBlockId]);

// // //     // 2. Hydrate from learnerAns.storagePath / inline learnerAns.snapshot / starter code
// // //     useEffect(() => {
// // //         let cancelled = false;

// // //         const loadProject = async () => {
// // //             try {
// // //                 if (hasLocalEditsRef.current) return;

// // //                 const blk = blockRef.current;
// // //                 const learnerStoragePath = learnerAns?.storagePath || '';
// // //                 const needsStorageFetch = Boolean(learnerStoragePath && hydratedStoragePathRef.current !== learnerStoragePath);

// // //                 if (hadInitialSnapshotRef.current && !needsStorageFetch) return;

// // //                 setLoadingCloudSnapshot(true);

// // //                 let rawFilesToLoad: Record<string, string> = {};
// // //                 let isLearnerAnswer = false;

// // //                 // Priority 1: Offloaded learner snapshot in Firebase Storage
// // //                 if (needsStorageFetch) {
// // //                     try {
// // //                         const fetchedRaw = await measurePerformance(
// // //                             'learner_snapshot_storage_fetch',
// // //                             async () => {
// // //                                 const storage = getStorage();
// // //                                 const jsonRef = fbStorageRef(storage, learnerStoragePath);
// // //                                 const buffer = await getBytes(jsonRef);
// // //                                 return new TextDecoder().decode(buffer);
// // //                             },
// // //                             { storagePath: learnerStoragePath, blockId: safeBlockId }
// // //                         );
// // //                         const parsedOffloaded = parseAndRepairLearnerSnapshot(fetchedRaw, blk?.template);
// // //                         if (parsedOffloaded && Object.keys(parsedOffloaded).length > 0) {
// // //                             rawFilesToLoad = parsedOffloaded;
// // //                             isLearnerAnswer = true;
// // //                             hydratedStoragePathRef.current = learnerStoragePath;
// // //                         }
// // //                     } catch (err: any) {
// // //                         reportSandboxCrash('LearnerSnapshotFetchError', err.message || 'Failed to fetch learner snapshot from Storage', err.stack, { storagePath: learnerStoragePath });
// // //                     }
// // //                 }

// // //                 // Priority 2: Inline learner snapshot in Firestore
// // //                 if (!isLearnerAnswer) {
// // //                     const parsedInline = parseAndRepairLearnerSnapshot(learnerAns?.snapshot || learnerAns, blk?.template);
// // //                     if (parsedInline && Object.keys(parsedInline).length > 0) {
// // //                         rawFilesToLoad = parsedInline;
// // //                         isLearnerAnswer = true;
// // //                     }
// // //                 }

// // //                 // Priority 3: Starter files (inline or offloaded)
// // //                 if (!isLearnerAnswer) {
// // //                     rawFilesToLoad = { ...(blk?.initialFiles || {}) };
// // //                     if (Object.keys(rawFilesToLoad).length === 0 && blk?.initialFilesStoragePath) {
// // //                         try {
// // //                             rawFilesToLoad = await measurePerformance(
// // //                                 'starter_code_storage_fetch',
// // //                                 async () => {
// // //                                     const storage = getStorage();
// // //                                     const jsonRef = fbStorageRef(storage, blk.initialFilesStoragePath!);
// // //                                     const buffer = await getBytes(jsonRef);
// // //                                     const jsonStr = new TextDecoder().decode(buffer);
// // //                                     return JSON.parse(jsonStr);
// // //                                 },
// // //                                 { storagePath: blk.initialFilesStoragePath || '', blockId: safeBlockId }
// // //                             );
// // //                         } catch (err: any) {
// // //                             reportSandboxCrash('StarterCodeFetchError', err.message || 'Failed to fetch offloaded starter code', err.stack, { storagePath: blk.initialFilesStoragePath });
// // //                         }
// // //                     }
// // //                 }

// // //                 // The user's edits always win over a stale fetch.
// // //                 if (cancelled || hasLocalEditsRef.current) return;
// // //                 if (Object.keys(rawFilesToLoad).length === 0) return;

// // //                 const filesToLoad = sanitizeProjectFiles(rawFilesToLoad);
// // //                 const localEnvFiles = loadLocalOnlyEnvFiles(safeBlockId);
// // //                 Object.entries(localEnvFiles).forEach(([path, content]) => {
// // //                     filesToLoad[path] = content;
// // //                     envConsentRef.current[path] = 'local';
// // //                 });

// // //                 const tpl = getEffectiveTemplate(filesToLoad, blk?.template);
// // //                 const processed = processProjectData(filesToLoad, assignedPort, tpl, safeBlockId);
// // //                 const processedSerialized = createSafeSnapshot(processed, envConsentRef.current);

// // //                 if (processedSerialized === createSafeSnapshot(latestFrontendFilesRef.current, envConsentRef.current)) {
// // //                     if (isLearnerAnswer) {
// // //                         hadInitialSnapshotRef.current = true;
// // //                         lastSavedSnapshotRef.current = processedSerialized;
// // //                     }
// // //                     return;
// // //                 }

// // //                 setLockedFiles(processed);
// // //                 setTemplate(resolveSandpackTemplate(tpl));
// // //                 canonicalKeysRef.current = new Set(Object.keys(processed).map(p => p.startsWith('/') ? p : '/' + p));
// // //                 latestFrontendFilesRef.current = processed;
// // //                 if (isLearnerAnswer) {
// // //                     hadInitialSnapshotRef.current = true;
// // //                     lastSavedSnapshotRef.current = processedSerialized;
// // //                 }
// // //                 setOpenTabs([]);
// // //                 setActiveTab(null);
// // //                 setRunId(Date.now().toString());
// // //             } finally {
// // //                 if (!cancelled) {
// // //                     setLoadingCloudSnapshot(false);
// // //                     setBootComplete(true);
// // //                 }
// // //             }
// // //         };

// // //         loadProject();
// // //         return () => { cancelled = true; };
// // //         // `learnerAns?.snapshot` is intentionally NOT a dependency: a successful
// // //         // save writes back into it and would cancel the in-flight fetch.
// // //         // eslint-disable-next-line react-hooks/exhaustive-deps
// // //     }, [learnerAns?.storagePath, starterKey, block?.initialFilesStoragePath, block?.template, assignedPort, safeBlockId]);

// // //     useEffect(() => {
// // //         if (executionEngine === 'local-browser') {
// // //             setLocalHtmlSrcDoc(buildLocalHtmlBundle(latestFrontendFilesRef.current, safeBlockId));
// // //         }
// // //     }, [executionEngine, lockedFiles, safeBlockId]);

// // //     useEffect(() => {
// // //         if (openTabs.length > 0) return;
// // //         const files = Object.keys(latestFrontendFilesRef.current);
// // //         if (files.length === 0) return;
// // //         const preferred = ['/src/App.tsx', '/src/App.jsx', '/src/App.js', '/index.html', '/index.js', '/src/main.tsx', '/src/main.jsx'];
// // //         const first = preferred.find(p => files.includes(p)) || files[0];
// // //         setOpenTabs([first]); setActiveTab(first);
// // //     }, [lockedFiles, openTabs.length]);

// // //     const [previewUrl, setPreviewUrl] = useState<string>('');
// // //     useEffect(() => { previewUrlRef.current = previewUrl; }, [previewUrl]);
// // //     const [wcInstance, setWcInstance] = useState<WebContainer | null>(null);
// // //     const [statusText, setStatusText] = useState('Ready');
// // //     const [wcReady, setWcReady] = useState(false);
// // //     const [iframeKey, setIframeKey] = useState(0);
// // //     const [bootFailed, setBootFailed] = useState(false);
// // //     const previewOriginRef = useRef<string>('');
// // //     const wcInstanceRef = useRef<WebContainer | null>(null);

// // //     const [activeTerminalTab, setActiveTerminalTab] = useState<'logs' | 'shell'>('shell');
// // //     const debugTerminalRef = useRef<HTMLDivElement>(null);
// // //     const shellTerminalRef = useRef<HTMLDivElement>(null);
// // //     const debugXtermRef = useRef<Terminal | null>(null);
// // //     const shellXtermRef = useRef<Terminal | null>(null);
// // //     const debugFitRef = useRef<FitAddon | null>(null);
// // //     const shellFitRef = useRef<FitAddon | null>(null);
// // //     const devProcessRef = useRef<WebContainerProcess | null>(null);
// // //     const shellProcessRef = useRef<WebContainerProcess | null>(null);
// // //     const shellWriterRef = useRef<WritableStreamDefaultWriter<string> | null>(null);
// // //     const resizeObserverRef = useRef<ResizeObserver | null>(null);
// // //     const shellResizeObserverRef = useRef<ResizeObserver | null>(null);

// // //     const flushSave = useCallback((isImmediate = false) => {
// // //         // Never persist when we have neither user edits nor authoritative
// // //         // learner data — starter files must not wipe a good storage snapshot.
// // //         if (!hasLocalEditsRef.current && !hadInitialSnapshotRef.current) return;
// // //         if (loadingCloudSnapshot) return;

// // //         const filtered: Record<string, string> = {};
// // //         for (const [p, c] of Object.entries(latestFrontendFilesRef.current)) {
// // //             filtered[p] = c;
// // //             if (isSensitivePath(p) && envConsentRef.current[p] === 'local') try { localStorage.setItem(envContentKey(safeBlockId, p), c); } catch { }
// // //         }
// // //         if (Object.keys(filtered).length === 0) return;
// // //         if (!readOnly) {
// // //             saveOfflineDraft(`web_sandbox_${safeBlockId}`, { files: filtered, dirty: !navigator.onLine, updatedAt: new Date().toISOString() });
// // //         }
// // //         if (!onChangeRef.current || readOnly) return;

// // //         const serialized = createSafeSnapshot(filtered, envConsentRef.current, (path) => {
// // //             if (!warnedDroppedFilesRef.current.has(path)) {
// // //                 warnedDroppedFilesRef.current.add(path);
// // //                 toast?.error(`"${path}" is too large to save (max 500KB) and was left out of your saved project.`);
// // //             }
// // //         });
// // //         const unchanged = !isImmediate && serialized === lastSavedSnapshotRef.current;
// // //         if (unchanged) {
// // //             setDirty(false);
// // //             setSaving(false);
// // //             return;
// // //         }
// // //         let deps = {}; try { if (filtered['/package.json']) deps = JSON.parse(filtered['/package.json']).dependencies || {}; } catch { }
// // //         const pending = serialized;

// // //         measurePerformance('ide_autosave_commit', async () => {
// // //             const r = onChangeRef.current!({ snapshot: serialized, dependencies: deps, immediate: isImmediate });
// // //             if (r && typeof (r as any).then === 'function') await (r as Promise<void>);
// // //         }, { blockId: safeBlockId, fileCount: String(Object.keys(filtered).length) })
// // //             .then(() => {
// // //                 lastSavedSnapshotRef.current = pending;
// // //                 hadInitialSnapshotRef.current = true;
// // //                 setSaving(false);
// // //                 setDirty(false);
// // //                 setJustSaved(true);
// // //                 saveOfflineDraft(`web_sandbox_${safeBlockId}`, { files: filtered, dirty: false, updatedAt: new Date().toISOString() });
// // //             })
// // //             .catch((err: any) => {
// // //                 setSaving(false);
// // //                 reportSandboxCrash('AutoSaveError', err.message || 'Firestore auto-save rejected', err.stack, { blockId: block?.id });
// // //             });
// // //     }, [block?.id, safeBlockId, readOnly, toast, loadingCloudSnapshot]);
// // //     const flushSaveRef = useRef(flushSave);
// // //     useEffect(() => { flushSaveRef.current = flushSave; }, [flushSave]);

// // //     const scheduleSave = useCallback(() => {
// // //         if (saveDebounceRef.current) clearTimeout(saveDebounceRef.current);
// // //         saveDebounceRef.current = setTimeout(() => {
// // //             flushSaveRef.current(false);
// // //             saveDebounceRef.current = null;
// // //         }, 400);
// // //     }, []);

// // //     const handleLiveFilesUpdate = useCallback((liveFiles: Record<string, string>) => {
// // //         if (executionEngine === 'local-browser') setLocalHtmlSrcDoc(buildLocalHtmlBundle(liveFiles, safeBlockId));
// // //     }, [executionEngine, safeBlockId]);

// // //     const handleFilesChange = useCallback((answer: { snapshot: string }) => {
// // //         if (readOnly || loadingCloudSnapshot) return;
// // //         const files = safeParseSnapshot(answer.snapshot);
// // //         if (!files || Object.keys(files).length === 0) return;

// // //         const prevSerialized = createSafeSnapshot(latestFrontendFilesRef.current, envConsentRef.current);
// // //         latestFrontendFilesRef.current = files;

// // //         saveOfflineDraft(`web_sandbox_${safeBlockId}`, {
// // //             files,
// // //             dirty: true,
// // //             updatedAt: new Date().toISOString(),
// // //         });

// // //         const differsFromPrev = answer.snapshot !== prevSerialized;
// // //         const differsFromLastSaved = answer.snapshot !== lastSavedSnapshotRef.current;

// // //         if (differsFromPrev && differsFromLastSaved) {
// // //             hasLocalEditsRef.current = true;
// // //             setDirty(true);
// // //             setSaving(true);
// // //             scheduleSave();
// // //         }
// // //     }, [scheduleSave, readOnly, safeBlockId, loadingCloudSnapshot]);

// // //     const handleFileOpsNotify = useCallback((op: 'add' | 'remove' | 'rename', path: string, oldPath?: string) => {
// // //         hasLocalEditsRef.current = true;
// // //         setDirty(true);
// // //         if (op === 'add') canonicalKeysRef.current.add(path);
// // //         else if (op === 'remove') canonicalKeysRef.current.delete(path);
// // //         else if (op === 'rename' && oldPath) { canonicalKeysRef.current.delete(oldPath); canonicalKeysRef.current.add(path); }
// // //     }, []);

// // //     const pushToDaytona = useCallback(async () => {
// // //         if (!bootComplete || readOnly || isPushingDaytona) return;
// // //         if (!navigator.onLine) {
// // //             setQueuedDaytonaPush(true);
// // //             debugXtermRef.current?.writeln('\r\n\x1b[1;33m>> Offline: Push queued. Will retry when back online.\x1b[0m');
// // //             toast?.info('Offline: Push queued.');
// // //             return;
// // //         }
// // //         if (!resolvedSubmissionId) {
// // //             debugXtermRef.current?.writeln('\r\n\x1b[1;33m>> Preview Mode: Daytona needs an active submission.\x1b[0m');
// // //             toast?.info('Preview Mode: open as an enrolled learner to run on Daytona.');
// // //             return;
// // //         }
// // //         setIsPushingDaytona(true); setQueuedDaytonaPush(false);
// // //         setIsTerminalOpen(true);
// // //         setActiveTerminalTab('logs');
// // //         debugXtermRef.current?.writeln('\r\n\x1b[1;36m>> Syncing workspace to Daytona Cloud Sandbox...\x1b[0m');
// // //         const clean: Record<string, string> = {};
// // //         for (const [k, v] of Object.entries(latestFrontendFilesRef.current)) {
// // //             if (!shouldIgnorePath(k) && typeof v === 'string' && !v.startsWith(BASE64_PREFIX)) clean[k.startsWith('/') ? k : `/${k}`] = v;
// // //         }
// // //         try {
// // //             const fn = httpsCallable(getFunctions(), 'pushToDaytonaSandbox');
// // //             const res: any = await fn({ submissionId: resolvedSubmissionId, blockId: block.id, template: mapToDaytonaTemplate(block?.template || template), files: clean, commitMessage: `Web IDE push (${new Date().toLocaleTimeString()})` });
// // //             if (res.data?.output) debugXtermRef.current?.writeln(`\x1b[0;37m${res.data.output}\x1b[0m`);
// // //             debugXtermRef.current?.writeln('\x1b[1;32m>> Daytona build & commit completed.\x1b[0m');
// // //             if (res.data?.previewUrl) { setCloudPreview({ url: res.data.previewUrl, token: res.data.previewToken }); setIframeKey(k => k + 1); }
// // //             flushSaveRef.current(true);
// // //             toast?.success('Code pushed & executed on Daytona!');
// // //         } catch (err: any) {
// // //             debugXtermRef.current?.writeln(`\r\n\x1b[1;31m>> Daytona Error: ${err.message || 'Execution failed'}\x1b[0m`);
// // //             toast?.error(err.message || 'Failed to push code to Daytona.');
// // //         } finally { setIsPushingDaytona(false); }
// // //     }, [bootComplete, readOnly, isPushingDaytona, resolvedSubmissionId, block?.id, block?.template, template, toast]);
// // //     const pushToDaytonaRef = useRef(pushToDaytona);
// // //     useEffect(() => { pushToDaytonaRef.current = pushToDaytona; }, [pushToDaytona]);

// // //     const handleRunCode = useCallback(() => {
// // //         if (!bootComplete) return;
// // //         if (!readOnly) flushSaveRef.current(true);
// // //         setIsTerminalOpen(true);
// // //         setActiveTerminalTab('logs');
// // //         debugXtermRef.current?.writeln(`\r\n\x1b[1;32m>> Running code (${new Date().toLocaleTimeString()})...\x1b[0m`);
// // //         if (executionEngine === 'local-browser') {
// // //             setLocalHtmlSrcDoc(buildLocalHtmlBundle(latestFrontendFilesRef.current, safeBlockId));
// // //             setIframeKey(k => k + 1); return;
// // //         }
// // //         if (executionEngine === 'webcontainer') {
// // //             if (bootFailed) { setBootFailed(false); setRunId(Date.now().toString()); }
// // //             else setIframeKey(k => k + 1);
// // //             return;
// // //         }
// // //         pushToDaytonaRef.current();
// // //     }, [bootComplete, readOnly, executionEngine, safeBlockId, bootFailed]);

// // //     const handleRunCodeRef = useRef(handleRunCode);
// // //     useEffect(() => { handleRunCodeRef.current = handleRunCode; }, [handleRunCode]);

// // //     useEffect(() => {
// // //         const online = () => { setIsOnline(true); flushSaveRef.current(true); if (queuedDaytonaPush) pushToDaytonaRef.current(); };
// // //         const offline = () => setIsOnline(false);
// // //         window.addEventListener('online', online); window.addEventListener('offline', offline);
// // //         return () => { window.removeEventListener('online', online); window.removeEventListener('offline', offline); };
// // //     }, [queuedDaytonaPush]);

// // //     useEffect(() => {
// // //         const shouldFlush = () => hasLocalEditsRef.current || hadInitialSnapshotRef.current;
// // //         const before = () => { if (shouldFlush()) flushSaveRef.current(true); };
// // //         const vis = () => { if (document.visibilityState === 'hidden' && shouldFlush()) flushSaveRef.current(true); };
// // //         window.addEventListener('beforeunload', before); document.addEventListener('visibilitychange', vis);
// // //         return () => { window.removeEventListener('beforeunload', before); document.removeEventListener('visibilitychange', vis); };
// // //     }, []);

// // //     useEffect(() => () => {
// // //         if (saveDebounceRef.current) clearTimeout(saveDebounceRef.current);
// // //         if (hasLocalEditsRef.current || hadInitialSnapshotRef.current) {
// // //             flushSaveRef.current(true);
// // //         }
// // //     }, []);

// // //     useEffect(() => { const id = setInterval(() => flushSaveRef.current(false), 15000); return () => clearInterval(id); }, []);

// // //     useEffect(() => {
// // //         const onMsg = (e: MessageEvent) => {
// // //             // Parent-frame code request: only answer our actual parent, and
// // //             // reply to its origin — never broadcast learner code with '*'.
// // //             if (e.data && e.data.type === 'REQUEST_CODE') {
// // //                 if (e.source && e.source === window.parent && window.parent !== window && e.origin && e.origin !== 'null') {
// // //                     window.parent.postMessage({ type: 'RECEIVE_CODE', code: JSON.stringify(latestFrontendFilesRef.current || {}) }, e.origin);
// // //                 }
// // //                 return;
// // //             }
// // //             if (previewOriginRef.current && e.origin && e.origin !== 'null' && e.origin !== previewOriginRef.current) return;
// // //             if (e.data?.source === 'preview-console' && e.data?.blockId === safeBlockId && debugXtermRef.current) {
// // //                 let prefix = '\x1b[34m[LOG]\x1b[0m';
// // //                 if (e.data.m === 'warn') prefix = '\x1b[33m[WARN]\x1b[0m';
// // //                 if (e.data.m === 'error') prefix = '\x1b[31m[ERROR]\x1b[0m';
// // //                 if (e.data.m === 'info') prefix = '\x1b[36m[INFO]\x1b[0m';
// // //                 debugXtermRef.current.writeln(`${prefix} ${String(e.data.p).slice(0, 2000)}`);
// // //             }
// // //         };
// // //         window.addEventListener('message', onMsg);
// // //         return () => window.removeEventListener('message', onMsg);
// // //     }, [safeBlockId]);

// // //     const containerRef = useRef<HTMLDivElement>(null);
// // //     const [hasBeenVisible, setHasBeenVisible] = useState(false);
// // //     useEffect(() => {
// // //         if (hasBeenVisible || !containerRef.current) return;
// // //         const io = new IntersectionObserver((es) => { if (es[0]?.isIntersecting) { setHasBeenVisible(true); io.disconnect(); } }, { threshold: 0.1 });
// // //         io.observe(containerRef.current);
// // //         return () => io.disconnect();
// // //     }, [hasBeenVisible]);

// // //     // ── Panel splitters (pixel based) ────────────────────────────────────────
// // //     const sideSplit = useResizable({ axis: 'x', initial: 240, min: 170, max: 640, collapseAt: 110, reserve: 48 + 320, storageKey: 'mlab_ide_side_px_v2' });
// // //     const rightSplit = useResizable({ axis: 'x', initial: 460, min: 240, max: 1600, reverse: true, collapseAt: 140, reserve: 240 + 1, storageKey: 'mlab_ide_preview_px_v2' });
// // //     const bottomSplit = useResizable({ axis: 'y', initial: 220, min: 90, max: 900, reverse: true, collapseAt: 56, reserve: 140, storageKey: 'mlab_ide_term_px_v2' });
// // //     const anyDragging = sideSplit.dragging || rightSplit.dragging || bottomSplit.dragging;
// // //     const { setCollapsed: setTermCollapsed, toggleCollapsed: toggleTermCollapsed } = bottomSplit;
// // //     const { toggleCollapsed: toggleSideCollapsed, setCollapsed: setSideCollapsed } = sideSplit;
// // //     const sidebarOpen = !sideSplit.collapsed;
// // //     const termCollapsed = bottomSplit.collapsed;

// // //     useEffect(() => {
// // //         // Wait for BOTH: visibility (perf gate) AND boot completion (files authoritative).
// // //         if (!hasBeenVisible || !bootComplete) return;
// // //         let mounted = true;
// // //         const abort = new AbortController();
// // //         setPreviewUrl('');
// // //         const debugTerm = new Terminal({ theme: { background: '#0f172a', foreground: '#38bdf8' }, fontFamily: 'monospace', fontSize: 12, convertEol: true });
// // //         const debugFit = new FitAddon(); debugTerm.loadAddon(debugFit);
// // //         debugXtermRef.current = debugTerm; debugFitRef.current = debugFit;
// // //         const shellTerm = new Terminal({ theme: { background: '#0f172a', foreground: '#e2e8f0' }, fontFamily: 'monospace', fontSize: 12, convertEol: true, cursorBlink: true });
// // //         const shellFit = new FitAddon(); shellTerm.loadAddon(shellFit);
// // //         shellXtermRef.current = shellTerm; shellFitRef.current = shellFit;
// // //         if (debugTerminalRef.current) { try { debugTerm.open(debugTerminalRef.current); } catch { } resizeObserverRef.current = new ResizeObserver(() => { if (mounted && debugTerminalRef.current?.clientWidth) try { debugFit.fit(); } catch { } }); resizeObserverRef.current.observe(debugTerminalRef.current); }
// // //         if (shellTerminalRef.current) { try { shellTerm.open(shellTerminalRef.current); } catch { } shellResizeObserverRef.current = new ResizeObserver(() => { if (mounted && shellTerminalRef.current?.clientWidth) try { shellFit.fit(); shellProcessRef.current?.resize({ cols: shellTerm.cols, rows: shellTerm.rows }); } catch { } }); shellResizeObserverRef.current.observe(shellTerminalRef.current); }
// // //         let shellInputListener: { dispose: () => void } | null = null;
// // //         let serverReadyUnsub: (() => void) | null = null;

// // //         if (executionEngine !== 'webcontainer') {
// // //             setWcReady(false); setWcInstance(null);
// // //             if (executionEngine === 'local-browser') {
// // //                 setStatusText('Local Sandbox Ready ($0)');
// // //                 debugTerm.writeln('\x1b[1;32m>> LOCAL BROWSER SANDBOX ONLINE (Instant Live Preview • $0 Cloud Cost)\x1b[0m');
// // //                 debugTerm.writeln('\x1b[0;37m>> Click "Run" (Ctrl+Enter) anytime to re-execute, or switch to the Shell tab to run commands.\x1b[0m\n');
// // //             } else {
// // //                 setStatusText('Daytona Cloud Ready (On-Demand)');
// // //                 debugTerm.writeln('\x1b[1;36m>> DAYTONA HYBRID MODE READY (Linux MicroVM • On-Demand)\x1b[0m');
// // //                 debugTerm.writeln('\x1b[0;37m>> Click "Run" (Ctrl+Enter) to execute in Daytona, or use the Shell tab.\x1b[0m\n');
// // //             }

// // //             printShellWelcomeGuide(shellTerm, 'hybrid');
// // //             let buf = '';
// // //             const prompt = () => shellTerm.write('\x1b[1;32m$\x1b[0m ');
// // //             prompt();
// // //             shellInputListener = shellTerm.onData((ch) => {
// // //                 if (!mounted) return;
// // //                 if (ch.startsWith('\x1b')) return; // ignore arrow keys / escape sequences
// // //                 if (ch === '\r') {
// // //                     shellTerm.writeln('');
// // //                     const cmd = buf.trim(); buf = '';
// // //                     if (cmd === 'help') {
// // //                         printShellWelcomeGuide(shellTerm, 'hybrid');
// // //                     } else if (cmd === 'ls') {
// // //                         Object.keys(latestFrontendFilesRef.current).forEach(p => shellTerm.writeln(`  ${p}`));
// // //                     } else if (cmd.startsWith('cat ')) {
// // //                         const target = '/' + cmd.slice(4).trim().replace(/^\/+/, '');
// // //                         const content = latestFrontendFilesRef.current[target];
// // //                         if (content !== undefined) shellTerm.writeln(content.startsWith(BASE64_PREFIX) ? '(binary file)' : content);
// // //                         else shellTerm.writeln(`\x1b[1;31mcat: ${target}: No such file\x1b[0m`);
// // //                     } else if (cmd.startsWith('npm install') || cmd.startsWith('npm i ')) {
// // //                         const pkgArg = cmd.replace(/^npm\s+(install|i)\s*/, '').trim();
// // //                         if (!pkgArg) {
// // //                             shellTerm.writeln('\x1b[1;33mUsage: npm install <package-name> (e.g. npm install axios)\x1b[0m');
// // //                         } else {
// // //                             shellTerm.writeln(`\x1b[1;36m>> Adding "${pkgArg}" to /package.json and syncing with Daytona...\x1b[0m`);
// // //                             installPkgRef.current?.(pkgArg);
// // //                             setTimeout(() => pushToDaytonaRef.current(), 250);
// // //                         }
// // //                     } else if (cmd === 'npm run dev' || cmd === 'npm start' || cmd === 'run') {
// // //                         shellTerm.writeln('\x1b[1;32m>> Starting project...\x1b[0m');
// // //                         handleRunCodeRef.current();
// // //                     } else if (cmd === 'push' || cmd === 'git push') {
// // //                         pushToDaytonaRef.current();
// // //                     } else if (cmd === 'clear') {
// // //                         shellTerm.clear();
// // //                     } else if (cmd.length > 0) {
// // //                         shellTerm.writeln(`\x1b[1;36m>> Executing "${cmd}" via Daytona Cloud...\x1b[0m`);
// // //                         pushToDaytonaRef.current();
// // //                     }
// // //                     prompt();
// // //                 } else if (ch === '\u007F') {
// // //                     if (buf.length > 0) { buf = buf.slice(0, -1); shellTerm.write('\b \b'); }
// // //                 } else if (ch === '\u0003') {
// // //                     buf = '';
// // //                     shellTerm.writeln('^C');
// // //                     prompt();
// // //                 } else {
// // //                     const printable = ch.replace(/[\r\n\x00-\x1f]/g, '');
// // //                     if (printable) { buf += printable; shellTerm.write(printable); }
// // //                 }
// // //             });
// // //             return () => {
// // //                 mounted = false;
// // //                 if (resizeObserverRef.current) resizeObserverRef.current.disconnect();
// // //                 if (shellResizeObserverRef.current) shellResizeObserverRef.current.disconnect();
// // //                 if (shellInputListener) shellInputListener.dispose();
// // //                 debugTerm.dispose(); shellTerm.dispose();
// // //             };
// // //         }

// // //         setStatusText('Booting WebContainer...');
// // //         const boot = async () => {
// // //             const WORK_DIR = `/${safeBlockId}`;
// // //             try {
// // //                 const wc = await measurePerformance('webcontainer_boot_time', async () => {
// // //                     const inst = await getWebContainer();
// // //                     if (devProcessRef.current) try { devProcessRef.current.kill(); } catch { } devProcessRef.current = null;
// // //                     if (shellProcessRef.current) try { shellProcessRef.current.kill(); } catch { } shellProcessRef.current = null;
// // //                     try { await inst.fs.rm(WORK_DIR, { recursive: true, force: true }); } catch { }
// // //                     const tree = convertToTree(processProjectData(lockedFilesRef.current, assignedPort, template, safeBlockId));
// // //                     await inst.mount({ [safeBlockId]: { directory: tree } });
// // //                     return inst;
// // //                 }, { blockId: safeBlockId, template: template || 'vanilla' });
// // //                 if (!mounted) return;
// // //                 setWcInstance(wc); wcInstanceRef.current = wc; setWcReady(true);
// // //                 debugTerm.writeln('\x1b[1;32m>> SYSTEM ONLINE - MOUNTING FILESYSTEM\x1b[0m');
// // //                 await wc.fs.mkdir(`${WORK_DIR}/.bin`, { recursive: true });
// // //                 await wc.fs.writeFile(`${WORK_DIR}/.bin/git`, GIT_SHIM_SCRIPT);
// // //                 debugTerm.writeln('\x1b[1;33m>> Queuing npm install...\x1b[0m');
// // //                 await measurePerformance('npm_install_time', async () => {
// // //                     await new Promise<void>(resolve => {
// // //                         globalNpmMutex = globalNpmMutex.then(async () => {
// // //                             if (!mounted) return resolve();
// // //                             let inst: any = null;
// // //                             try {
// // //                                 debugTerm.writeln('\x1b[1;33m>> Running npm install...\x1b[0m');
// // //                                 inst = await wc.spawn('npm', ['install', '--no-package-lock', '--legacy-peer-deps', '--force'], { cwd: WORK_DIR });
// // //                                 inst.output.pipeTo(new WritableStream({ write: d => { if (mounted) debugTerm.write(d); } }), { signal: abort.signal }).catch(() => { });
// // //                                 const code = await Promise.race([inst.exit, new Promise<number>((_, rej) => setTimeout(() => rej(new Error('npm install timed out')), 300000))]);
// // //                                 if (code !== 0) debugTerm.writeln(`\r\n\x1b[1;33m>> Warning: npm install exited with code ${code}.\x1b[0m`);
// // //                             } catch (err: any) {
// // //                                 if (mounted) debugTerm.writeln(`\x1b[1;31m>> NPM Error: ${err.message || err}\x1b[0m`);
// // //                                 reportSandboxCrash('NpmInstallError', err.message || 'npm install failed', err.stack, { blockId: safeBlockId });
// // //                                 try { inst?.kill(); } catch { }
// // //                             }
// // //                             resolve();
// // //                         });
// // //                     });
// // //                 }, { blockId: safeBlockId });
// // //                 if (!mounted) return;
// // //                 debugTerm.writeln('\n\x1b[1;36m>> Booting local runtime server...\x1b[0m');
// // //                 const dev = await wc.spawn('npm', ['run', 'dev'], { cwd: WORK_DIR });
// // //                 devProcessRef.current = dev;
// // //                 dev.output.pipeTo(new WritableStream({ write: d => { if (mounted) debugTerm.write(d); } }), { signal: abort.signal }).catch(() => { });
// // //                 dev.exit.then((code) => { if (mounted && code !== 0 && !previewUrlRef.current) { setStatusText('Server Error'); debugTerm.writeln(`\r\n\x1b[1;31m>> Dev server exited with code ${code}.\x1b[0m`); } });
// // //                 const shell = await wc.spawn('jsh', { terminal: { cols: shellTerm.cols || 80, rows: shellTerm.rows || 15 }, cwd: WORK_DIR });
// // //                 shellProcessRef.current = shell;
// // //                 shell.output.pipeTo(new WritableStream({ write: d => { if (mounted) shellTerm.write(d); } }), { signal: abort.signal }).catch(() => { });
// // //                 const iw = shell.input.getWriter();
// // //                 shellWriterRef.current = iw;
// // //                 await iw.write('chmod +x .bin/git && export PATH="$PWD/.bin:$PATH"\nclear\n').catch(() => { });
// // //                 printShellWelcomeGuide(shellTerm, 'webcontainer');
// // //                 shellInputListener = shellTerm.onData(d => { if (mounted) iw.write(d).catch(() => { }); });
// // //                 serverReadyUnsub = wc.on('server-ready', (port, url) => {
// // //                     if (!mounted) return;
// // //                     try { previewOriginRef.current = new URL(url).origin; } catch { }
// // //                     setPreviewUrl(url); setStatusText('Online'); setIframeKey(k => k + 1);
// // //                     debugTerm.writeln(`\n\x1b[1;32m>> Preview running on port ${port}\x1b[0m\n`);
// // //                 });
// // //             } catch (err: any) {
// // //                 if (mounted) {
// // //                     debugTerm.writeln(`\r\n\x1b[1;33m>> WebContainer unavailable (${err.message}). Switching to Daytona Cloud...\x1b[0m`);
// // //                     reportSandboxCrash('WebContainerBootError', err.message || 'WebContainer boot failed', err.stack, { blockId: safeBlockId });
// // //                     setForceDaytonaFallback(true);
// // //                 }
// // //             }
// // //         };
// // //         setBootFailed(false); boot();
// // //         const unload = () => { abort.abort(); if (devProcessRef.current) try { devProcessRef.current.kill(); } catch { } if (shellProcessRef.current) try { shellProcessRef.current.kill(); } catch { } };
// // //         window.addEventListener('beforeunload', unload);
// // //         return () => {
// // //             mounted = false; abort.abort(); window.removeEventListener('beforeunload', unload);
// // //             if (resizeObserverRef.current) resizeObserverRef.current.disconnect();
// // //             if (shellResizeObserverRef.current) shellResizeObserverRef.current.disconnect();
// // //             if (shellInputListener) shellInputListener.dispose();
// // //             if (serverReadyUnsub) serverReadyUnsub();
// // //             shellWriterRef.current = null;
// // //             debugTerm.dispose(); shellTerm.dispose();
// // //             if (devProcessRef.current) try { devProcessRef.current.kill(); } catch { }
// // //             if (shellProcessRef.current) try { shellProcessRef.current.kill(); } catch { }
// // //             setWcInstance(null);
// // //         };
// // //     }, [runId, template, assignedPort, safeBlockId, hasBeenVisible, bootComplete, executionEngine]);

// // //     // Re-fit terminals whenever the layout around them changes.
// // //     useEffect(() => {
// // //         if (!isTerminalOpen) return;
// // //         const fitBoth = () => {
// // //             try {
// // //                 if (debugXtermRef.current?.element && debugTerminalRef.current?.clientWidth && debugFitRef.current) debugFitRef.current.fit();
// // //                 if (shellXtermRef.current?.element && shellTerminalRef.current?.clientWidth && shellFitRef.current) {
// // //                     shellFitRef.current.fit();
// // //                     shellProcessRef.current?.resize({ cols: shellXtermRef.current.cols, rows: shellXtermRef.current.rows });
// // //                 }
// // //             } catch { }
// // //         };
// // //         const t1 = setTimeout(fitBoth, 40);
// // //         const t2 = setTimeout(() => {
// // //             fitBoth();
// // //             if (activeTerminalTab === 'shell' && !termCollapsed) shellXtermRef.current?.focus();
// // //         }, 220);
// // //         return () => { clearTimeout(t1); clearTimeout(t2); };
// // //     }, [isMaximized, activeTerminalTab, sidebarOpen, previewFullscreen, isTerminalOpen, termCollapsed]);

// // //     // Maximize / fullscreen: lock page scroll and neutralise ancestors that
// // //     // would break `position: fixed` (transform/filter/contain...) or trap
// // //     // z-index below app headers. Original inline styles are saved and restored.
// // //     useEffect(() => {
// // //         if (!isMaximized && !previewFullscreen) return;
// // //         const prevHtml = document.documentElement.style.overflow;
// // //         const prevBody = document.body.style.overflow;
// // //         document.documentElement.style.overflow = 'hidden';
// // //         document.body.style.overflow = 'hidden';
// // //         const PROPS = ['overflow', 'transform', 'filter', 'perspective', 'contain', 'will-change', 'animation', 'z-index'];
// // //         const VALUES = ['hidden', 'none', 'none', 'none', 'none', 'auto', 'none', String(MAX_LAYER)];
// // //         const saved: Array<{ node: HTMLElement; prev: Array<[string, string, string]> }> = [];
// // //         let el = containerRef.current?.parentElement;
// // //         while (el && el !== document.body) {
// // //             const node: HTMLElement = el;
// // //             const isStatic = window.getComputedStyle(node).position === 'static';
// // //             const prevEntries: Array<[string, string, string]> = PROPS.map((p) => [p, node.style.getPropertyValue(p), node.style.getPropertyPriority(p)]);
// // //             if (isStatic) {
// // //                 prevEntries.push(['position', node.style.getPropertyValue('position'), node.style.getPropertyPriority('position')]);
// // //             }
// // //             saved.push({ node, prev: prevEntries });
// // //             PROPS.forEach((p, i) => node.style.setProperty(p, VALUES[i], 'important'));
// // //             if (isStatic) {
// // //                 node.style.setProperty('position', 'relative', 'important');
// // //             }
// // //             el = el.parentElement;
// // //         }
// // //         return () => {
// // //             document.documentElement.style.overflow = prevHtml;
// // //             document.body.style.overflow = prevBody;
// // //             saved.forEach(({ node, prev }) => prev.forEach(([p, v, pr]) => { if (v) node.style.setProperty(p, v, pr); else node.style.removeProperty(p); }));
// // //         };
// // //     }, [isMaximized, previewFullscreen]);

// // //     const handleSave = useCallback(() => flushSaveRef.current(true), []);

// // //     const handleOpenTerminal = useCallback(() => {
// // //         setIsTerminalOpen(true);
// // //         setActiveTerminalTab('shell');
// // //         setTermCollapsed(false);
// // //     }, [setTermCollapsed]);

// // //     const handleCloseTerminal = useCallback(() => setIsTerminalOpen(false), []);

// // //     const toggleTerminal = useCallback(() => {
// // //         if (isTerminalOpen) handleCloseTerminal(); else handleOpenTerminal();
// // //     }, [isTerminalOpen, handleCloseTerminal, handleOpenTerminal]);

// // //     const sendQuickTerminalCommand = useCallback((cmd: string, execute = false) => {
// // //         setIsTerminalOpen(true);
// // //         setActiveTerminalTab('shell');
// // //         setTermCollapsed(false);
// // //         setTimeout(() => {
// // //             shellXtermRef.current?.focus();
// // //             if (executionEngine === 'webcontainer' && shellWriterRef.current) {
// // //                 shellWriterRef.current.write(execute ? `${cmd}\n` : cmd).catch(() => { });
// // //             } else if (shellXtermRef.current) {
// // //                 if (cmd === 'help') {
// // //                     shellXtermRef.current.writeln('');
// // //                     printShellWelcomeGuide(shellXtermRef.current, 'hybrid');
// // //                     shellXtermRef.current.write('\x1b[1;32m$\x1b[0m ');
// // //                 } else if (cmd === 'npm run dev') {
// // //                     shellXtermRef.current.writeln('npm run dev');
// // //                     handleRunCodeRef.current();
// // //                     shellXtermRef.current.write('\x1b[1;32m$\x1b[0m ');
// // //                 } else {
// // //                     shellXtermRef.current.writeln('\r\n\x1b[1;36mType: npm install <package-name>  (e.g. npm install axios)\x1b[0m');
// // //                     shellXtermRef.current.write('\x1b[1;32m$\x1b[0m ');
// // //                 }
// // //             }
// // //         }, 80);
// // //     }, [setTermCollapsed, executionEngine]);

// // //     useKeyboardShortcuts(containerRef, {
// // //         onSave: handleSave,
// // //         onRun: handleRunCode,
// // //         onPush: pushToDaytona,
// // //         onPalette: () => setCmdOpen(true),
// // //         onToggleTerminal: toggleTerminal,
// // //         onToggleSidebar: toggleSideCollapsed,
// // //     });

// // //     const handleOpenFile = useCallback((p: string) => {
// // //         setOpenTabs(tabs => tabs.includes(p) ? tabs : [...tabs, p]);
// // //         setActiveTab(p);
// // //     }, []);
// // //     const handleAddTab = useCallback((p: string) => setOpenTabs(t => t.includes(p) ? t : [...t, p]), []);
// // //     const handleRemoveTab = useCallback((p: string) => {
// // //         const tabs = openTabsRef.current;
// // //         const idx = tabs.indexOf(p);
// // //         const remaining = tabs.filter(x => x !== p);
// // //         setOpenTabs(remaining);
// // //         // Like VS Code: closing the active tab activates its neighbour.
// // //         setActiveTab(prev => prev === p ? (remaining[Math.min(idx, remaining.length - 1)] ?? null) : prev);
// // //     }, []);
// // //     const handleRenameTab = useCallback((from: string, to: string) => {
// // //         setOpenTabs(t => t.map(x => x === from ? to : x));
// // //         setActiveTab(a => a === from ? to : a);
// // //     }, []);

// // //     useEffect(() => {
// // //         if (!activeTab && openTabs.length > 0) setActiveTab(openTabs[openTabs.length - 1]);
// // //     }, [openTabs, activeTab]);

// // //     const handleZipImportClick = () => document.getElementById('mlab-zip-import')?.click();
// // //     const handleFileSelect = (e: React.ChangeEvent<HTMLInputElement>) => {
// // //         const f = e.target.files?.[0]; if (!f) return;
// // //         setPendingZipFile(f); e.target.value = '';
// // //     };

// // //     const processZipBlob = async (blob: Blob) => {
// // //         try {
// // //             await measurePerformance('zip_import_time', async () => {
// // //                 const zip = new JSZip(); const contents = await zip.loadAsync(blob);
// // //                 const paths = Object.keys(contents.files).filter(p => {
// // //                     const fn = p.split('/').pop() || '';
// // //                     if (contents.files[p].dir) return false;
// // //                     if (p.includes('__MACOSX') || p.includes('node_modules/') || p.includes('.git/')) return false;
// // //                     if (fn.startsWith('._') || fn === '.DS_Store' || fn === 'Thumbs.db') return false;
// // //                     return true;
// // //                 });
// // //                 if (paths.length === 0) throw new Error('The ZIP file contains no importable files.');
// // //                 if (paths.length > 3000) throw new Error('This ZIP has too many files (max 3000).');
// // //                 const isBin = (p: string) => ['.png', '.jpg', '.jpeg', '.gif', '.ico', '.webp', '.woff', '.woff2', '.ttf', '.otf', '.eot', '.mp3', '.mp4', '.pdf', '.zip', '.rar', '.tar', '.gz', '.7z'].some(x => p.toLowerCase().endsWith(x));
// // //                 const extracted: Record<string, string> = {};
// // //                 const sensitive: Array<[string, string]> = [];
// // //                 for (const p of paths) {
// // //                     const cp = '/' + p.replace(/^\/+/, '').replace(/\/+/g, '/');
// // //                     if (isBin(cp)) extracted[cp] = `${BASE64_PREFIX}${await contents.files[p].async('base64')}`;
// // //                     else { const txt = await contents.files[p].async('string'); extracted[cp] = txt; if (isSensitivePath(cp)) sensitive.push([cp, txt]); }
// // //                 }
// // //                 // Everything extracted OK — only now replace the live project.
// // //                 const newFiles = sanitizeProjectFiles(extracted);
// // //                 const tpl = getEffectiveTemplate(newFiles, block?.template);
// // //                 const clean = processProjectData(newFiles, assignedPort, tpl, safeBlockId);
// // //                 lastSavedSnapshotRef.current = '';
// // //                 hasLocalEditsRef.current = true;
// // //                 setTemplate(resolveSandpackTemplate(tpl)); setLockedFiles(clean);
// // //                 canonicalKeysRef.current = new Set(Object.keys(clean).map(p => '/' + p.replace(/^\/+/, '')));
// // //                 latestFrontendFilesRef.current = clean;
// // //                 sensitive.forEach(([p, c]) => queueEnvConsent(p, c));
// // //                 setOpenTabs([]); setActiveTab(null);
// // //                 setRunId(Date.now().toString());
// // //                 flushSaveRef.current(true);
// // //                 toast?.success('Project Imported Successfully!');
// // //             }, { blockId: safeBlockId });
// // //         } catch (err: any) {
// // //             reportSandboxCrash('ZipImportError', err.message || 'Failed to extract', err.stack);
// // //             toast?.error(err?.message && /ZIP/.test(err.message) ? err.message : 'Failed to process ZIP file.');
// // //         }
// // //     };
// // //     const confirmZipImport = async () => { if (pendingZipFile) { const f = pendingZipFile; setPendingZipFile(null); await processZipBlob(f); } };

// // //     const handleGithubImport = async () => {
// // //         if (!githubUrl.trim()) return;
// // //         try {
// // //             setIsFetchingGithub(true);
// // //             await measurePerformance('github_import_time', async () => {
// // //                 const m = githubUrl.trim().match(/github\.com\/([^\/\s?#]+)\/([^\/\s?#]+)(?:\/tree\/([^\s?#]+))?/);
// // //                 if (!m) throw new Error('Invalid GitHub URL.');
// // //                 const user = m[1]; const repo = m[2].replace(/\.git$/, ''); const branch = m[3];
// // //                 const r = await fetch(`https://api.github.com/repos/${user}/${repo}/zipball${branch ? `/${branch}` : ''}`);
// // //                 if (r.status === 403 || r.status === 429) throw new Error('GitHub rate limit reached. Try again in a few minutes.');
// // //                 if (!r.ok) throw new Error('Could not fetch repo. Ensure it is public.');
// // //                 const blob = await r.blob();
// // //                 setShowGithubModal(false); setGithubUrl(''); setPendingZipFile(blob);
// // //             }, { githubUrl, blockId: safeBlockId });
// // //         } catch (err: any) {
// // //             reportSandboxCrash('GithubImportError', err.message || 'Failed to pull GitHub repo', err.stack, { githubUrl });
// // //             toast?.error(err.message || 'Failed to import from GitHub.');
// // //         } finally { setIsFetchingGithub(false); }
// // //     };

// // //     const handleDownloadZip = async () => {
// // //         try {
// // //             await measurePerformance('zip_export_time', async () => {
// // //                 const zip = new JSZip();
// // //                 const files = Object.keys(latestFrontendFilesRef.current).length > 0 ? latestFrontendFilesRef.current : lockedFiles;
// // //                 Object.entries(files).forEach(([p, c]) => {
// // //                     if (isSensitivePath(p) && envConsentRef.current[p] === 'local') return;
// // //                     if (canonicalKeysRef.current.has(p)) {
// // //                         const cp = p.startsWith('/') ? p.substring(1) : p;
// // //                         if (typeof c === 'string' && c.startsWith(BASE64_PREFIX)) zip.file(cp, c.substring(BASE64_PREFIX.length), { base64: true });
// // //                         else zip.file(cp, c as string);
// // //                     }
// // //                 });
// // //                 const url = URL.createObjectURL(await zip.generateAsync({ type: 'blob' }));
// // //                 const a = document.createElement('a'); a.href = url; a.download = `codetribe_project_${safeBlockId}.zip`;
// // //                 document.body.appendChild(a); a.click(); document.body.removeChild(a);
// // //                 setTimeout(() => URL.revokeObjectURL(url), 10000);
// // //                 toast?.success('Project Downloaded Successfully!');
// // //             }, { blockId: safeBlockId });
// // //         } catch (err: any) {
// // //             reportSandboxCrash('ZipExportError', err.message || 'Failed to package ZIP', err.stack, { blockId: block.id });
// // //             toast?.error('Failed to generate ZIP download.');
// // //         }
// // //     };

// // //     // The inline IDE only needs its own stacking context; the maximized IDE
// // //     // and every portal (modals, palette, fullscreen preview) use the max layer.
// // //     const containerStyle: React.CSSProperties = useMemo(() => isMaximized ? {
// // //         position: 'fixed', top: 0, left: 0, right: 0, bottom: 0, width: '100vw', height: '100dvh',
// // //         zIndex: MAX_LAYER,
// // //         overflow: 'hidden', background: VS.editorBg, display: 'flex', flexDirection: 'column', margin: 0, padding: 0, boxSizing: 'border-box',
// // //     } : {
// // //         position: 'relative', width: '100%', height, marginTop: '1rem', border: `1px solid ${VS.borderStrong}`, borderRadius: 8,
// // //         overflow: 'hidden', background: VS.editorBg, display: 'flex', flexDirection: 'column', minWidth: 0,
// // //         isolation: 'isolate', boxSizing: 'border-box',
// // //     }, [isMaximized, height]);

// // //     const paletteCommands: PaletteCmd[] = useMemo(() => [
// // //         { id: 'run', label: 'Run Code', category: 'IDE', shortcut: 'Ctrl+Enter', run: handleRunCode },
// // //         { id: 'push', label: 'Push to Daytona', category: 'IDE', shortcut: 'Ctrl+Shift+G', run: pushToDaytona },
// // //         { id: 'save', label: 'Save Now', category: 'File', shortcut: 'Ctrl+S', run: handleSave },
// // //         { id: 'importzip', label: 'Import ZIP…', category: 'File', run: handleZipImportClick },
// // //         { id: 'importgh', label: 'Import from GitHub…', category: 'File', run: () => setShowGithubModal(true) },
// // //         { id: 'exportzip', label: 'Export Project ZIP', category: 'File', run: handleDownloadZip },
// // //         { id: 'toggleterm', label: 'Toggle Terminal', category: 'View', shortcut: 'Ctrl+`', run: toggleTerminal },
// // //         { id: 'toggleside', label: 'Toggle Sidebar', category: 'View', shortcut: 'Ctrl+B', run: toggleSideCollapsed },
// // //         { id: 'resetlayout', label: 'Reset Panel Sizes', category: 'View', run: () => { sideSplit.reset(); rightSplit.reset(); bottomSplit.reset(); } },
// // //         { id: 'fullscreen', label: isMaximized ? 'Exit Fullscreen' : 'Enter Fullscreen', category: 'View', run: () => setIsMaximized(v => !v) },
// // //         // eslint-disable-next-line react-hooks/exhaustive-deps
// // //     ], [handleRunCode, pushToDaytona, handleSave, handleDownloadZip, toggleTerminal, toggleSideCollapsed, isMaximized, sideSplit.reset, rightSplit.reset, bottomSplit.reset]);

// // //     const menus: MenuDef[] = [
// // //         {
// // //             label: 'File', items: [
// // //                 { label: 'Save', shortcut: 'Ctrl+S', onClick: handleSave },
// // //                 { label: 'Import ZIP…', onClick: handleZipImportClick, disabled: readOnly },
// // //                 { label: 'Import from GitHub…', onClick: () => setShowGithubModal(true), disabled: readOnly },
// // //                 { label: 'Export Project ZIP', onClick: handleDownloadZip },
// // //             ],
// // //         },
// // //         {
// // //             label: 'View', items: [
// // //                 { label: 'Toggle Sidebar', shortcut: 'Ctrl+B', onClick: toggleSideCollapsed },
// // //                 { label: 'Toggle Terminal', shortcut: 'Ctrl+`', onClick: toggleTerminal },
// // //                 { label: 'Reset Panel Sizes', onClick: () => { sideSplit.reset(); rightSplit.reset(); bottomSplit.reset(); } },
// // //                 { label: isMaximized ? 'Exit Fullscreen' : 'Fullscreen IDE', onClick: () => setIsMaximized(v => !v) },
// // //             ],
// // //         },
// // //         {
// // //             label: 'Run', items: [
// // //                 { label: 'Run Code', shortcut: 'Ctrl+Enter', onClick: handleRunCode },
// // //                 { label: 'Show Terminal', shortcut: 'Ctrl+`', onClick: handleOpenTerminal },
// // //                 { label: 'Push to Daytona', shortcut: 'Ctrl+Shift+G', onClick: pushToDaytona, disabled: readOnly },
// // //             ]
// // //         },
// // //         { label: 'Help', items: [{ label: 'Command Palette', shortcut: 'Ctrl+Shift+P', onClick: () => setCmdOpen(true) }] },
// // //     ];

// // //     const previewSrc = executionEngine !== 'local-browser' ? (previewUrl || cloudPreview?.url || null) : null;
// // //     const previewSrcDoc = executionEngine === 'local-browser' ? localHtmlSrcDoc : undefined;

// // //     const terminalPanelStyle: React.CSSProperties = !isTerminalOpen ? { display: 'none' } : previewFullscreen ? {
// // //         position: 'fixed', bottom: 12, left: '50%', transform: 'translateX(-50%)',
// // //         width: 'min(1100px, 94vw)', height: 240, zIndex: MAX_LAYER,
// // //         background: VS.sidebarBg, border: `1px solid ${VS.borderStrong}`, borderRadius: 6,
// // //         boxShadow: '0 8px 24px rgba(0,0,0,0.6)', overflow: 'hidden',
// // //         display: 'flex', flexDirection: 'column',
// // //     } : {
// // //         display: 'flex', flexDirection: 'column', flexShrink: 0, background: VS.sidebarBg, overflow: 'hidden', minWidth: 0,
// // //         height: termCollapsed ? 28 : bottomSplit.size,
// // //         maxHeight: termCollapsed ? 28 : 'calc(100% - 140px)',
// // //     };

// // //     const headerNode = (
// // //         <>
// // //             <Menubar menus={menus} onCommandPalette={() => setCmdOpen(true)} rightSlot={
// // //                 <>
// // //                     <button onClick={handleRunCode} disabled={!bootComplete || (executionEngine === 'daytona' && isPushingDaytona)}
// // //                         title="Run Code (Ctrl+Enter)"
// // //                         style={{ background: '#94c73d', border: 'none', color: '#073f4e', cursor: (!bootComplete || (executionEngine === 'daytona' && isPushingDaytona)) ? 'wait' : 'pointer', padding: '3px 10px', borderRadius: 3, fontSize: 11.5, fontWeight: 800, display: 'flex', alignItems: 'center', gap: 5, flexShrink: 0, opacity: bootComplete ? 1 : 0.6 }}>
// // //                         {executionEngine === 'daytona' && isPushingDaytona ? <Loader2 size={12} className="mlab-spin" /> : <Play size={12} fill="#073f4e" />}
// // //                         <span className="ap-hide-mobile">{executionEngine === 'daytona' && isPushingDaytona ? 'Running…' : 'Run'}</span>
// // //                     </button>
// // //                     {!readOnly && (
// // //                         <button onClick={pushToDaytona} disabled={!bootComplete || isPushingDaytona} title="Push to Daytona (Ctrl+Shift+G)"
// // //                             style={{ background: VS.borderStrong, border: `1px solid ${VS.border}`, color: VS.text, cursor: (!bootComplete || isPushingDaytona) ? 'wait' : 'pointer', padding: '3px 10px', borderRadius: 3, fontSize: 11.5, fontWeight: 600, display: 'flex', alignItems: 'center', gap: 5, flexShrink: 0, opacity: bootComplete ? 1 : 0.6 }}>
// // //                             {isPushingDaytona ? <Loader2 size={12} className="mlab-spin" /> : <CloudUpload size={12} color="#94c73d" />}
// // //                             <span className="ap-hide-mobile">{isPushingDaytona ? 'Pushing…' : queuedDaytonaPush ? 'Queued' : 'Push'}</span>
// // //                         </button>
// // //                     )}
// // //                     <button onClick={() => setIsMaximized(v => !v)} title={isMaximized ? 'Exit fullscreen' : 'Fullscreen'} aria-label="Toggle fullscreen IDE"
// // //                         style={{ background: 'transparent', border: 'none', color: VS.text, cursor: 'pointer', padding: 4, display: 'flex', alignItems: 'center', flexShrink: 0 }}>
// // //                         {isMaximized ? <Minimize size={14} /> : <Maximize size={14} />}
// // //                     </button>
// // //                 </>
// // //             } />
// // //             {!isOnline && (
// // //                 <div style={{ background: '#fef3c7', color: '#92400e', padding: '3px 12px', fontSize: 11, fontWeight: 600, display: 'flex', alignItems: 'center', gap: 6, flexShrink: 0 }}>
// // //                     <WifiOff size={11} /> You are offline — drafts are saving locally and will sync when you reconnect.
// // //                 </div>
// // //             )}
// // //             {readOnly && (
// // //                 <div style={{ background: '#ef4444', color: '#fff', padding: '3px 12px', fontSize: 11, fontWeight: 600, flexShrink: 0 }}>
// // //                     GRADING MODE — editor is locked for review only.
// // //                 </div>
// // //             )}
// // //         </>
// // //     );

// // //     const bootHeaderNode = (
// // //         <div style={{ background: VS.menubarBg, color: VS.text, padding: '0 16px', height: 30, display: 'flex', alignItems: 'center', gap: 8, fontSize: 12.5, borderBottom: `1px solid ${VS.editorBg}`, flexShrink: 0 }}>
// // //             <Loader2 size={14} className="mlab-spin" />
// // //             <span>Loading project…</span>
// // //         </div>
// // //     );

// // //     const bootSpinnerNode = (
// // //         <div style={{ flex: 1, display: 'flex', flexDirection: 'column', alignItems: 'center', justifyContent: 'center', gap: 16, background: VS.editorBg, minHeight: 200 }}>
// // //             <Loader2 size={42} className="mlab-spin" style={{ color: VS.accent }} />
// // //             <div style={{ color: VS.textBright, fontSize: 15, fontWeight: 600 }}>Loading your project…</div>
// // //             <div style={{ color: VS.textDim, fontSize: 12.5, textAlign: 'center', maxWidth: 360, lineHeight: 1.5 }}>
// // //                 Fetching your most recent code from the cloud. The editor will open as soon as it arrives.
// // //             </div>
// // //         </div>
// // //     );

// // //     const sidebarWidthCss = sideSplit.collapsed ? 0 : sideSplit.size;

// // //     return (
// // //         <div ref={containerRef} className={anyDragging ? 'mlab-dragging' : undefined} style={containerStyle}>
// // //             <style>{`
// // //                 @keyframes spin { to { transform: rotate(360deg); } }
// // //                 .mlab-spin { animation: spin 1s linear infinite; }

// // //                 /* ── Sashes: 1px visible line, 9px invisible hit area, VS Code style hover ── */
// // //                 .mlab-sash { position: relative; flex: 0 0 auto; z-index: 30; touch-action: none; outline: none; background: transparent; }
// // //                 .mlab-sash-x { width: 1px; cursor: col-resize; }
// // //                 .mlab-sash-y { height: 1px; cursor: row-resize; }
// // //                 .mlab-sash::after { content: ''; position: absolute; }
// // //                 .mlab-sash-x::after { top: 0; bottom: 0; left: -4px; width: 9px; }
// // //                 .mlab-sash-y::after { left: 0; right: 0; top: -4px; height: 9px; }
// // //                 .mlab-sash::before { content: ''; position: absolute; background: ${VS.borderStrong}; transition: background 100ms linear; }
// // //                 .mlab-sash-x::before { top: 0; bottom: 0; left: 0; width: 1px; }
// // //                 .mlab-sash-y::before { left: 0; right: 0; top: 0; height: 1px; }
// // //                 .mlab-sash:hover::before { background: ${VS.accent}; transition-delay: 150ms; }
// // //                 .mlab-sash-x:hover::before, .mlab-sash-x.active::before, .mlab-sash-x:focus-visible::before { left: -1px; width: 3px; }
// // //                 .mlab-sash-y:hover::before, .mlab-sash-y.active::before, .mlab-sash-y:focus-visible::before { top: -1px; height: 3px; }
// // //                 .mlab-sash.active::before, .mlab-sash:focus-visible::before { background: ${VS.accent}; transition-delay: 0s; }

// // //                 /* While dragging, iframes must not swallow pointer events. */
// // //                 .mlab-dragging iframe { pointer-events: none !important; }
// // //                 .mlab-dragging { user-select: none; }

// // //                 .mlab-tab:hover .mlab-tab-close { opacity: 1 !important; }
// // //                 .mlab-tab-close:hover { background: rgba(255,255,255,0.12) !important; border-radius: 3px; }

// // //                 .sp-wrapper {
// // //                     display: flex !important; flex-direction: column !important; flex: 1 1 0% !important;
// // //                     height: 100% !important; max-height: 100% !important; min-height: 0 !important;
// // //                     width: 100% !important; max-width: 100% !important; min-width: 0 !important; overflow: hidden !important;
// // //                 }
// // //                 .sp-layout, .sp-stack {
// // //                     height: 100% !important; max-height: 100% !important; min-height: 0 !important;
// // //                     width: 100% !important; max-width: 100% !important; min-width: 0 !important; overflow: hidden !important;
// // //                 }
// // //                 .sp-editor, .sp-code-editor { height: 100% !important; width: 100% !important; max-width: 100% !important; min-width: 0 !important; }
// // //                 .sp-tabs { display: none !important; }
// // //             `}</style>

// // //             <input id="mlab-zip-import" type="file" accept=".zip" hidden onChange={handleFileSelect} />

// // //             {bootComplete ? headerNode : bootHeaderNode}

// // //             {bootComplete ? (
// // //                 <SandpackProvider key={runId} template={resolveSandpackTemplate(template)} files={lockedFiles} theme="dark">
// // //                     {/* Vertical stack: [main row] / sash / [terminal] */}
// // //                     <div ref={bottomSplit.containerRef} style={{ flex: 1, display: 'flex', flexDirection: 'column', minHeight: 0, minWidth: 0 }}>

// // //                         {/* MAIN ROW: activity bar | sidebar | sash | (editor | sash | preview) */}
// // //                         <div ref={sideSplit.containerRef} style={{ flex: '1 1 0', display: 'flex', minHeight: 120, minWidth: 0, overflow: 'hidden' }}>
// // //                             <ActivityBar
// // //                                 active={activeView}
// // //                                 panelOpen={sidebarOpen}
// // //                                 onChange={(v) => {
// // //                                     if (v === activeView && sidebarOpen) setSideCollapsed(true);
// // //                                     else { setActiveView(v); setSideCollapsed(false); }
// // //                                 }}
// // //                             />

// // //                             <div style={{ width: sidebarWidthCss, maxWidth: 'calc(100% - 48px - 280px)', flex: '0 0 auto', minWidth: 0, display: sidebarOpen ? 'flex' : 'none', flexDirection: 'column', overflow: 'hidden', background: VS.sidebarBg }}>
// // //                                 {activeView === 'explorer' && (
// // //                                     <Explorer readOnly={readOnly} activeFile={activeTab} onOpen={handleOpenFile} onAddTab={handleAddTab} onRemoveTab={handleRemoveTab} onRenameTab={handleRenameTab} onFileOpsNotify={handleFileOpsNotify} onSensitiveFileDetected={queueEnvConsent} notify={notify} />
// // //                                 )}
// // //                                 {activeView === 'search' && <SearchView onOpen={handleOpenFile} />}
// // //                                 {activeView === 'scm' && <SCMView onPush={pushToDaytona} isPushing={isPushingDaytona} />}
// // //                                 {activeView === 'run' && <RunView onRun={handleRunCode} onShowTerminal={handleOpenTerminal} />}
// // //                             </div>
// // //                             <Sash axis="x" dragging={sideSplit.dragging} handleProps={sideSplit.handleProps} label="Resize sidebar" />

// // //                             <div style={{ flex: 1, minWidth: 0, display: 'flex', flexDirection: 'column', overflow: 'hidden' }}>
// // //                                 <div ref={rightSplit.containerRef} style={{ flex: 1, display: 'flex', minHeight: 0, minWidth: 0, overflow: 'hidden' }}>

// // //                                     {/* EDITOR COLUMN */}
// // //                                     <div style={{ flex: '1 1 0', minWidth: 0, display: 'flex', flexDirection: 'column', overflow: 'hidden' }}>
// // //                                         <EditorTabs open={openTabs} active={activeTab} onSelect={setActiveTab} onClose={handleRemoveTab} />
// // //                                         <Breadcrumbs path={activeTab} />
// // //                                         <div style={{ flex: 1, minHeight: 0, minWidth: 0, position: 'relative', background: VS.editorBg, overflow: 'hidden', width: '100%' }}>
// // //                                             {activeTab ? (
// // //                                                 <div style={{ position: 'absolute', inset: 0 }}>
// // //                                                     <SandpackCodeEditor showTabs={false} style={{ height: '100%', width: '100%', minWidth: 0 }} readOnly={readOnly} />
// // //                                                 </div>
// // //                                             ) : (
// // //                                                 <div style={{ position: 'absolute', inset: 0, display: 'flex', alignItems: 'center', justifyContent: 'center', flexDirection: 'column', gap: 8, color: VS.textDim, fontSize: 13 }}>
// // //                                                     <FilePlus size={32} opacity={0.3} />
// // //                                                     <div>Open a file from the Explorer to start editing</div>
// // //                                                 </div>
// // //                                             )}
// // //                                         </div>
// // //                                     </div>

// // //                                     <Sash axis="x" dragging={rightSplit.dragging} handleProps={rightSplit.handleProps} label="Resize preview" />

// // //                                     {/* PREVIEW COLUMN */}
// // //                                     <div style={{ width: rightSplit.collapsed ? 0 : rightSplit.size, minWidth: 0, maxWidth: 'calc(100% - 241px)', flex: '0 1 auto', display: 'flex', flexDirection: 'column', overflow: 'hidden', visibility: rightSplit.collapsed ? 'hidden' : 'visible' }}>
// // //                                         <PreviewPanel
// // //                                             src={previewSrc}
// // //                                             srcDoc={previewSrcDoc}
// // //                                             reloadKey={iframeKey}
// // //                                             onRefresh={() => { setIframeKey(k => k + 1); if (executionEngine === 'local-browser') setLocalHtmlSrcDoc(buildLocalHtmlBundle(latestFrontendFilesRef.current, safeBlockId)); }}
// // //                                             onRun={handleRunCode}
// // //                                             isRunning={executionEngine === 'daytona' && isPushingDaytona}
// // //                                             onFullscreenChange={setPreviewFullscreen}
// // //                                             header={headerNode}
// // //                                         />
// // //                                     </div>
// // //                                 </div>
// // //                             </div>
// // //                         </div>

// // //                         {/* TERMINAL */}
// // //                         {isTerminalOpen && !previewFullscreen && (
// // //                             <Sash axis="y" dragging={bottomSplit.dragging} handleProps={bottomSplit.handleProps} label="Resize terminal panel" />
// // //                         )}
// // //                         <div style={terminalPanelStyle}>
// // //                             <div style={{ padding: '0 8px', background: VS.editorBg, display: 'flex', alignItems: 'center', gap: 6, flexShrink: 0, height: 28, width: '100%', boxSizing: 'border-box', overflow: 'hidden' }}>
// // //                                 <button onClick={() => { setActiveTerminalTab('logs'); setTermCollapsed(false); }}
// // //                                     style={{ background: activeTerminalTab === 'logs' ? VS.borderStrong : 'transparent', border: 'none', color: activeTerminalTab === 'logs' ? VS.textBright : VS.textDim, cursor: 'pointer', display: 'flex', alignItems: 'center', gap: 5, padding: '3px 10px', borderRadius: 3, fontSize: 11.5, fontWeight: 600, flexShrink: 0 }}>
// // //                                     <ScrollText size={12} /> Logs
// // //                                 </button>
// // //                                 <button onClick={() => { setActiveTerminalTab('shell'); setTermCollapsed(false); setTimeout(() => shellXtermRef.current?.focus(), 40); }}
// // //                                     style={{ background: activeTerminalTab === 'shell' ? VS.borderStrong : 'transparent', border: 'none', color: activeTerminalTab === 'shell' ? VS.textBright : VS.textDim, cursor: 'pointer', display: 'flex', alignItems: 'center', gap: 5, padding: '3px 10px', borderRadius: 3, fontSize: 11.5, fontWeight: 600, flexShrink: 0 }}>
// // //                                     <SquareTerminal size={12} /> Shell
// // //                                 </button>

// // //                                 <div style={{ width: 1, height: 14, background: VS.borderStrong, margin: '0 2px', flexShrink: 0 }} />

// // //                                 {!readOnly && (
// // //                                     <>
// // //                                         <button
// // //                                             onClick={() => sendQuickTerminalCommand('npm install ', false)}
// // //                                             title="Install an npm package in Shell"
// // //                                             style={{ background: 'transparent', border: `1px solid ${VS.borderStrong}`, color: '#38bdf8', cursor: 'pointer', display: 'flex', alignItems: 'center', gap: 4, padding: '2px 7px', borderRadius: 3, fontSize: 11, flexShrink: 0, whiteSpace: 'nowrap' }}
// // //                                         >
// // //                                             <PackagePlus size={11} /> npm install
// // //                                         </button>
// // //                                         <button
// // //                                             onClick={() => sendQuickTerminalCommand('npm run dev', true)}
// // //                                             title="Start dev server / run project"
// // //                                             style={{ background: 'transparent', border: `1px solid ${VS.borderStrong}`, color: '#94c73d', cursor: 'pointer', display: 'flex', alignItems: 'center', gap: 4, padding: '2px 7px', borderRadius: 3, fontSize: 11, flexShrink: 0, whiteSpace: 'nowrap' }}
// // //                                         >
// // //                                             <Play size={10} /> npm run dev
// // //                                         </button>
// // //                                     </>
// // //                                 )}
// // //                                 <button
// // //                                     onClick={() => sendQuickTerminalCommand('help', true)}
// // //                                     title="Show terminal commands & instructions"
// // //                                     style={{ background: 'transparent', border: 'none', color: VS.textDim, cursor: 'pointer', display: 'flex', alignItems: 'center', gap: 4, padding: '2px 6px', borderRadius: 3, fontSize: 11, flexShrink: 0 }}
// // //                                 >
// // //                                     <HelpCircle size={12} /> Help
// // //                                 </button>

// // //                                 <div style={{ flex: 1 }} />
// // //                                 <button
// // //                                     onClick={() => {
// // //                                         if (activeTerminalTab === 'logs') debugXtermRef.current?.clear();
// // //                                         else shellXtermRef.current?.clear();
// // //                                     }}
// // //                                     title="Clear active terminal" aria-label="Clear active terminal"
// // //                                     style={{ background: 'transparent', border: 'none', color: VS.textDim, cursor: 'pointer', display: 'flex', padding: 3 }}
// // //                                 >
// // //                                     <Trash2 size={12} />
// // //                                 </button>
// // //                                 <button onClick={toggleTermCollapsed} title={termCollapsed ? 'Expand' : 'Collapse'} aria-label={termCollapsed ? 'Expand terminal' : 'Collapse terminal'} style={{ background: 'transparent', border: 'none', color: VS.textDim, cursor: 'pointer', display: 'flex', padding: 3 }}>
// // //                                     {termCollapsed ? <ChevronUp size={14} /> : <ChevronDown size={14} />}
// // //                                 </button>
// // //                                 <button onClick={() => setIsTerminalOpen(false)} title="Close Panel" aria-label="Close terminal panel" style={{ background: 'transparent', border: 'none', color: VS.textDim, cursor: 'pointer', display: 'flex', padding: 3 }}>
// // //                                     <X size={14} />
// // //                                 </button>
// // //                             </div>
// // //                             <div
// // //                                 onClick={() => activeTerminalTab === 'shell' && shellXtermRef.current?.focus()}
// // //                                 style={{ flex: 1, position: 'relative', overflow: 'hidden', minHeight: 0, display: termCollapsed ? 'none' : 'block', width: '100%' }}
// // //                             >
// // //                                 <div style={{ position: 'absolute', inset: 0, padding: 8, background: '#0f172a', visibility: activeTerminalTab === 'logs' ? 'visible' : 'hidden', pointerEvents: activeTerminalTab === 'logs' ? 'auto' : 'none' }}>
// // //                                     <div ref={debugTerminalRef} style={{ width: '100%', height: '100%', minHeight: 10, display: 'block' }} />
// // //                                 </div>
// // //                                 <div style={{ position: 'absolute', inset: 0, padding: 8, background: '#0f172a', visibility: activeTerminalTab === 'shell' ? 'visible' : 'hidden', pointerEvents: activeTerminalTab === 'shell' ? 'auto' : 'none' }}>
// // //                                     <div ref={shellTerminalRef} style={{ width: '100%', height: '100%', minHeight: 10, display: 'block' }} />
// // //                                 </div>
// // //                             </div>
// // //                         </div>
// // //                     </div>

// // //                     <ActiveFileSync path={activeTab} installPkgRef={installPkgRef} />
// // //                     {!readOnly && wcReady && <WebContainerSyncBridge wcInstance={wcInstance} blockId={safeBlockId} canonicalKeysRef={canonicalKeysRef} onSensitiveFileDetected={queueEnvConsent} readOnly={readOnly} />}
// // //                     <StateHarvester
// // //                         readOnly={readOnly}
// // //                         onChange={handleFilesChange}
// // //                         onLiveFiles={handleLiveFilesUpdate}
// // //                         envConsentRef={envConsentRef}
// // //                     />
// // //                 </SandpackProvider>
// // //             ) : bootSpinnerNode}

// // //             <StatusBar
// // //                 engine={executionEngine}
// // //                 online={isOnline}
// // //                 bootComplete={bootComplete}
// // //                 loadingCloud={loadingCloudSnapshot}
// // //                 saving={saving}
// // //                 saved={justSaved}
// // //                 dirty={dirty}
// // //                 port={assignedPort}
// // //                 files={Object.keys(latestFrontendFilesRef.current).length}
// // //                 isTerminalOpen={isTerminalOpen}
// // //                 onToggleTerminal={toggleTerminal}
// // //             />

// // //             <CommandPalette open={cmdOpen} commands={paletteCommands} onClose={() => setCmdOpen(false)} />

// // //             {/* ENV CONSENT MODAL */}
// // //             {pendingEnvQueue.length > 0 && createPortal(
// // //                 <div style={{ position: 'fixed', inset: 0, zIndex: MAX_LAYER, background: 'rgba(15, 23, 42, 0.85)', display: 'flex', alignItems: 'center', justifyContent: 'center' }}>
// // //                     <div role="dialog" aria-modal="true" style={{ background: VS.sidebarBg, border: `1px solid ${VS.borderStrong}`, borderRadius: 8, width: '100%', maxWidth: 480, padding: 24, boxShadow: '0 25px 50px rgba(0,0,0,0.5)' }}>
// // //                         <div style={{ display: 'flex', alignItems: 'center', gap: 10, marginBottom: 12 }}>
// // //                             <div style={{ background: '#fef3c7', padding: 8, borderRadius: 6 }}><ShieldAlert size={22} color="#d97706" /></div>
// // //                             <h3 style={{ margin: 0, color: '#f8fafc', fontSize: 18, textTransform: 'uppercase' }}>Sensitive File Detected</h3>
// // //                         </div>
// // //                         <p style={{ color: '#cbd5e1', fontSize: 14, lineHeight: 1.5, marginBottom: 16 }}>
// // //                             You created or imported <strong style={{ color: '#38bdf8' }}>"{pendingEnvQueue[0].path}"</strong>, which may contain secrets.
// // //                         </p>
// // //                         <div style={{ background: '#0f172a', padding: 12, border: `1px solid ${VS.borderStrong}`, borderRadius: 6, marginBottom: 20, fontSize: 12.5, color: '#94a3b8', lineHeight: 1.5 }}>
// // //                             <div style={{ color: '#f8fafc', fontWeight: 'bold', marginBottom: 4 }}>How should this file be saved?</div>
// // //                             <ul style={{ margin: '4px 0 0 16px', padding: 0 }}>
// // //                                 <li><strong style={{ color: '#38bdf8' }}>Save to Database:</strong> Store in Firestore (visible to assessors).</li>
// // //                                 <li><strong style={{ color: '#e2e8f0' }}>Keep Local Only:</strong> Saved in this browser only.</li>
// // //                             </ul>
// // //                         </div>
// // //                         <div style={{ display: 'flex', gap: 10, justifyContent: 'flex-end' }}>
// // //                             <button onClick={() => resolveEnvConsent('local')} style={{ padding: '8px 16px', background: 'transparent', color: '#94a3b8', border: `1px solid ${VS.borderStrong}`, cursor: 'pointer', fontWeight: 'bold', fontSize: 13, borderRadius: 4 }}>Keep Local Only</button>
// // //                             <button onClick={() => resolveEnvConsent('saved')} style={{ padding: '8px 16px', background: '#38bdf8', color: '#0f172a', border: 'none', cursor: 'pointer', fontWeight: 'bold', fontSize: 13, borderRadius: 4 }}>Save to Database</button>
// // //                         </div>
// // //                     </div>
// // //                 </div>,
// // //                 portalTarget || document.body
// // //             )}

// // //             {/* GITHUB MODAL */}
// // //             {showGithubModal && createPortal(
// // //                 <div style={{ position: 'fixed', inset: 0, zIndex: MAX_LAYER, background: 'rgba(15, 23, 42, 0.8)', display: 'flex', alignItems: 'center', justifyContent: 'center' }}
// // //                     onKeyDown={(e) => { if (e.key === 'Escape' && !isFetchingGithub) setShowGithubModal(false); if (e.key === 'Enter' && githubUrl && !isFetchingGithub) handleGithubImport(); }}>
// // //                     <div role="dialog" aria-modal="true" style={{ background: VS.sidebarBg, padding: 24, borderRadius: 8, width: '100%', maxWidth: 420, border: `1px solid ${VS.borderStrong}`, boxShadow: '0 25px 50px rgba(0,0,0,0.5)' }}>
// // //                         <h3 style={{ color: '#fff', margin: '0 0 10px 0', display: 'flex', alignItems: 'center', gap: 8 }}><Github size={20} /> Import from GitHub</h3>
// // //                         <p style={{ color: '#94a3b8', fontSize: 13, marginBottom: 15 }}>Enter a public GitHub repo URL. This will overwrite your current project.</p>
// // //                         <input autoFocus type="text" placeholder="https://github.com/user/repo" value={githubUrl} onChange={(e) => setGithubUrl(e.target.value)}
// // //                             style={{ width: '100%', boxSizing: 'border-box', padding: 10, background: VS.editorBg, border: `1px solid ${VS.borderStrong}`, color: '#fff', borderRadius: 4, marginBottom: 20, fontSize: 14, outline: 'none' }} />
// // //                         <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 10 }}>
// // //                             <button onClick={() => setShowGithubModal(false)} disabled={isFetchingGithub} style={{ padding: '8px 16px', background: 'transparent', color: '#cbd5e1', border: 'none', cursor: 'pointer', fontWeight: 'bold' }}>Cancel</button>
// // //                             <button onClick={handleGithubImport} disabled={isFetchingGithub || !githubUrl} style={{ padding: '8px 16px', background: '#3b82f6', color: '#fff', border: 'none', borderRadius: 4, cursor: 'pointer', fontWeight: 'bold', display: 'flex', alignItems: 'center', gap: 6, opacity: (isFetchingGithub || !githubUrl) ? 0.5 : 1 }}>
// // //                                 {isFetchingGithub ? <Loader2 size={14} className="mlab-spin" /> : <Download size={14} />}
// // //                                 {isFetchingGithub ? 'Pulling...' : 'Import Repo'}
// // //                             </button>
// // //                         </div>
// // //                     </div>
// // //                 </div>,
// // //                 portalTarget || document.body
// // //             )}

// // //             {/* ZIP OVERWRITE CONFIRMATION */}
// // //             {pendingZipFile && createPortal(
// // //                 <div style={{ position: 'fixed', inset: 0, zIndex: MAX_LAYER, background: 'rgba(15, 23, 42, 0.8)', display: 'flex', alignItems: 'center', justifyContent: 'center' }}
// // //                     onKeyDown={(e) => { if (e.key === 'Escape') setPendingZipFile(null); }}>
// // //                     <div role="alertdialog" aria-modal="true" style={{ background: 'white', borderRadius: 8, width: '100%', maxWidth: 420, borderTop: '5px solid #d97706', boxShadow: '0 25px 50px rgba(0,0,0,0.5)', overflow: 'hidden' }}>
// // //                         <div style={{ padding: '24px 24px 16px', textAlign: 'center', background: '#fffbeb', borderBottom: '1px solid #fde68a' }}>
// // //                             <div style={{ display: 'inline-flex', padding: 12, background: 'white', border: '1px solid #d97706', borderRadius: 4, marginBottom: 12 }}><AlertTriangle size={28} color="#d97706" /></div>
// // //                             <div style={{ fontSize: 12, fontWeight: 'bold', color: '#d97706', letterSpacing: '0.1em', textTransform: 'uppercase' }}>WARNING</div>
// // //                         </div>
// // //                         <div style={{ padding: 24, textAlign: 'center' }}>
// // //                             <h3 style={{ margin: '0 0 12px 0', color: '#0f172a', fontSize: 18, textTransform: 'uppercase' }}>Overwrite Existing Code?</h3>
// // //                             <p style={{ margin: '0 0 24px 0', fontSize: 14, color: '#475569', lineHeight: 1.5 }}>Importing this ZIP will completely replace your current project files. This action cannot be undone.</p>
// // //                             <div style={{ display: 'flex', gap: 12, justifyContent: 'center' }}>
// // //                                 <button autoFocus onClick={() => setPendingZipFile(null)} style={{ flex: 1, padding: '10px 16px', background: 'white', color: '#64748b', border: '1px solid #cbd5e1', cursor: 'pointer', fontWeight: 'bold', borderRadius: 4, textTransform: 'uppercase' }}>Cancel</button>
// // //                                 <button onClick={confirmZipImport} style={{ flex: 1, padding: '10px 16px', background: '#d97706', color: 'white', border: 'none', borderRadius: 4, cursor: 'pointer', fontWeight: 'bold', textTransform: 'uppercase' }}>Yes, Import</button>
// // //                             </div>
// // //                         </div>
// // //                     </div>
// // //                 </div>,
// // //                 portalTarget || document.body
// // //             )}
// // //         </div>
// // //     );
// // // };

// // // export default CodeSandboxPlayer;


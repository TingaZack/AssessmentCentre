// src/components/views/ViewPortfolio/CommunityHub.tsx

import React, {
    useState, useEffect, useLayoutEffect, useRef, useMemo, useCallback, memo, lazy, Suspense
} from 'react';
import { createPortal } from 'react-dom';
import {
    collection, query, where, orderBy, limit, startAfter, onSnapshot, addDoc, serverTimestamp,
    doc, updateDoc, arrayUnion, arrayRemove, getDocs, getDoc, setDoc, documentId, deleteDoc,
    type QueryDocumentSnapshot
} from 'firebase/firestore';
import { ref, uploadBytesResumable, getDownloadURL } from 'firebase/storage';
import { getFunctions, httpsCallable } from 'firebase/functions';
import {
    Hash, Send, MessageSquare, Loader2, Bot, ShieldCheck, Plus, Lock, X,
    Paperclip, Bold, Italic, Strikethrough, List, ListOrdered, Quote, Link2, Smile, RemoveFormatting,
    Code, Terminal, Check, Users, Search,
    UserPlus, UserMinus, ChevronUp, ChevronDown, FileText, Image as ImageIcon,
    Download, AtSign, CornerUpLeft, Share2, Maximize2, Minimize2, RefreshCw, WifiOff,
    User as UserIcon, Layers, Mail, AlertCircle, SmilePlus, Trash2, ArrowDown
} from 'lucide-react';
import ReactMarkdown from 'react-markdown';
import { db, storage } from '../../lib/firebase';
import '../../components/admin/LearnerFormModal/LearnerFormModal.css';
import './CommunityHub.css';

/* ============================================================
   TYPES
   ============================================================ */

export interface CommunityHubProps {
    cohortId: string;
    user: { uid: string; fullName: string; role: string };
    cohorts?: Array<{ id: string; name: string }>;
    onCohortChange?: (cohortId: string) => void;
}

export interface AttachmentItem {
    name: string;
    url: string;
    size: number;
    type: string;
}

export interface LinkPreviewData {
    url: string;
    title: string;
    description?: string;
    image?: string;
    siteName?: string;
    favicon?: string;
}

interface ChatMessage {
    id: string;
    text: string;
    senderId: string;
    channelId: string;
    senderName: string;
    senderRole: string;
    createdAt: any;
    attachments?: AttachmentItem[];
    mentions?: string[];
    reactions?: Record<string, string[]>;
    replyTo?: { id: string; senderName: string; text: string } | null;
    forwardedFrom?: { channelName: string; originalSender: string };
}

interface UnreadStub {
    channelId: string;
    senderId: string;
    ms: number;
}

interface Channel {
    id: string;
    name: string;
    isPrivate: boolean;
    isDirect?: boolean;
    members: string[];
    createdBy: string;
}

interface Person {
    uid: string;
    fullName: string;
    role: string;
    photoURL?: string;
    bio?: string;
    email?: string;
    cohortName?: string;
}

type LoadStatus = 'loading' | 'ready' | 'error' | 'timeout';

/* ============================================================
   CONSTANTS
   ============================================================ */

const MAX_ATTACHMENT_SIZE_BYTES = 10 * 1024 * 1024;
const MAX_MESSAGE_LENGTH = 4000;
const MIN_SEND_INTERVAL_MS = 600;
const LOAD_TIMEOUT_MS = 15000;
const ROSTER_TTL_MS = 5 * 60 * 1000;
const PROFILE_TTL_MS = 10 * 60 * 1000;
const PRESENCE_HEARTBEAT_MS = 3 * 60 * 1000;
const PRESENCE_STALE_MS = 8 * 60 * 1000;
const PRESENCE_POLL_MS = 45 * 1000;
const DM_PAGE_SIZE = 100;
const PICKER_EMOJIS = ['👍', '❤️', '😂', '🎉', '🙌', '🔥', '👏', '✅', '💡', '🚀', '👀', '🤔', '💯', '🙏', '⚡', '📌'];
const STAFF_ROLES = ['admin', 'assistant_admin', 'facilitator', 'assistant_facilitator', 'assessor', 'moderator', 'mentor', 'staff', 'super_admin'];
const BLOCKED_EXTENSIONS = new Set(['exe', 'bat', 'cmd', 'msi', 'scr', 'com', 'vbs', 'ps1', 'jar', 'apk', 'dmg']);
const SNIPPET_LANGUAGES = ['html', 'css', 'javascript', 'typescript', 'tsx', 'jsx', 'json', 'python', 'java', 'kotlin', 'dart', 'sql', 'bash', 'text'];

const DEBUG = (() => {
    try { return typeof window !== 'undefined' && window.localStorage.getItem('mlab_debug') === '1'; }
    catch { return false; }
})();
const dlog = (...args: unknown[]) => { if (DEBUG) console.log('[CommunityHub]', ...args); };

/* ============================================================
   PRIVACY HELPERS
   ============================================================ */

const looksSensitive = (value?: string | null): boolean =>
    !!value && /\d{9,}/.test(String(value).replace(/[\s\-()]/g, ''));

const looksLikeGovId = (value?: string | null): boolean =>
    !!value && /^\d{10,}$/.test(String(value).replace(/[\s\-()+]/g, ''));

const pseudonymFor = (uid: string): string => {
    let h = 5381;
    for (let i = 0; i < uid.length; i++) h = ((h << 5) + h) ^ uid.charCodeAt(i);
    return `Learner ${(h >>> 0).toString(36).toUpperCase().padStart(4, '0').slice(-4)}`;
};

const safeName = (name: string | undefined | null, uid: string): string => {
    const clean = (name || '').trim();
    if (!clean || looksSensitive(clean)) return pseudonymFor(uid || 'unknown');
    return clean;
};

const redactDigits = (text: string): string => (text || '').replace(/\d{9,}/g, '•••');

const isSafeHttpUrl = (u?: string): boolean => !!u && /^https?:\/\//i.test(u);

/* ============================================================
   DATA LAYER (POPIA-compliant real-time & cached lookups)
   ============================================================ */

const collator = new Intl.Collator(undefined, { sensitivity: 'base' });

const withTimeout = <T,>(p: Promise<T>, ms: number): Promise<T> =>
    new Promise((resolve, reject) => {
        const t = setTimeout(() => reject(new Error('TIMEOUT')), ms);
        p.then(v => { clearTimeout(t); resolve(v); }, e => { clearTimeout(t); reject(e); });
    });

const profileName = (p: any): string =>
    p ? (p.displayName || p.fullName || p.name || (p.firstName ? `${p.firstName} ${p.lastName || ''}`.trim() : '')) : '';

interface CachedProfile {
    name: string;
    role: string;
    photoURL?: string;
    bio?: string;
    email?: string;
    at: number;
}
const profileCache = new Map<string, CachedProfile>();
const rosterCache = new Map<string, { members: Person[]; at: number }>();
const staffCache = new Map<string, { staff: Person[]; at: number }>();

const chunk = <T,>(arr: T[], size: number): T[][] => {
    const out: T[][] = [];
    for (let i = 0; i < arr.length; i += size) out.push(arr.slice(i, i + size));
    return out;
};

const getProfiles = async (ids: string[]): Promise<Map<string, CachedProfile>> => {
    const out = new Map<string, CachedProfile>();
    const missing: string[] = [];
    const now = Date.now();
    ids.forEach(id => {
        const c = profileCache.get(id);
        if (c && now - c.at < PROFILE_TTL_MS) out.set(id, c);
        else missing.push(id);
    });
    if (missing.length > 0) {
        const pubSnaps = await Promise.all(
            chunk(missing, 30).map(c =>
                getDocs(query(collection(db, 'publicProfiles'), where(documentId(), 'in', c))).catch(() => null)
            )
        );
        const stillMissing = new Set(missing);
        pubSnaps.forEach(s => s?.docs.forEach(d => {
            const data = d.data();
            const rawPhoto = data.photoURL || data.avatarUrl || data.avatar || data.profileImage || '';
            const rawBio = data.bio || data.about || data.headline || '';
            const p: CachedProfile = {
                name: profileName(data),
                role: String(data.role || ''),
                photoURL: isSafeHttpUrl(rawPhoto) ? rawPhoto : undefined,
                bio: rawBio ? redactDigits(String(rawBio).trim()).slice(0, 280) : undefined,
                at: now,
            };
            profileCache.set(d.id, p);
            out.set(d.id, p);
            stillMissing.delete(d.id);
        }));

        if (stillMissing.size > 0) {
            const userSnaps = await Promise.all(
                chunk(Array.from(stillMissing), 30).map(c =>
                    getDocs(query(collection(db, 'users'), where(documentId(), 'in', c))).catch(() => null)
                )
            );
            userSnaps.forEach(s => s?.docs.forEach(d => {
                const data = d.data();
                const rawPhoto = data.photoURL || data.avatarUrl || data.avatar || data.profileImage || '';
                const rawBio = data.bio || data.about || data.headline || '';
                const p: CachedProfile = {
                    name: profileName(data),
                    role: String(data.role || ''),
                    photoURL: isSafeHttpUrl(rawPhoto) ? rawPhoto : undefined,
                    bio: rawBio ? redactDigits(String(rawBio).trim()).slice(0, 280) : undefined,
                    email: data.email ? String(data.email).trim() : undefined,
                    at: now,
                };
                profileCache.set(d.id, p);
                out.set(d.id, p);
            }));
        }
    }
    return out;
};

const timed = async <T,>(label: string, p: Promise<T>, ms: number): Promise<T> => {
    const t0 = performance.now();
    try {
        const v = await withTimeout(p, ms);
        dlog(`${label}: ${Math.round(performance.now() - t0)}ms`);
        return v;
    } catch (e: any) {
        console.warn(
            `[CommunityHub] ${label} ${e?.message === 'TIMEOUT' ? 'TIMED OUT' : 'FAILED'} after ${Math.round(performance.now() - t0)}ms`,
            e?.code || e?.message || ''
        );
        throw e;
    }
};

const loadStaff = async (cohortId: string): Promise<Person[]> => {
    const snap = await getDoc(doc(db, 'cohorts', cohortId));
    if (!snap.exists()) return [];
    const c = snap.data();
    const ids = Array.from(new Set([
        c.facilitatorId,
        c.supportFacilitatorId,
        c.assessorId,
        c.moderatorId,
    ].filter(Boolean))) as string[];
    if (ids.length === 0) return [];
    const profiles = await getProfiles(ids);
    const roleFor = (id: string) =>
        (id === c.facilitatorId || id === c.supportFacilitatorId)
            ? 'facilitator'
            : id === c.assessorId
                ? 'assessor'
                : 'moderator';
    return ids.map(id => {
        const p = profiles.get(id);
        return {
            uid: id,
            fullName: safeName(p?.name || 'Staff Member', id),
            role: p?.role || roleFor(id),
            photoURL: p?.photoURL,
            bio: p?.bio,
            email: p?.email,
        };
    });
};

/* ============================================================
   GENERAL HELPERS
   ============================================================ */

const formatBytes = (bytes: number): string => {
    if (!bytes) return '0 Bytes';
    const k = 1024;
    const sizes = ['Bytes', 'KB', 'MB', 'GB'];
    const i = Math.floor(Math.log(bytes) / Math.log(k));
    return parseFloat((bytes / Math.pow(k, i)).toFixed(1)) + ' ' + sizes[i];
};

const timeFmt = new Intl.DateTimeFormat(undefined, { hour: '2-digit', minute: '2-digit' });
const formatTime = (ms: number): string => timeFmt.format(new Date(ms));

const dayFmt = new Intl.DateTimeFormat(undefined, { weekday: 'long', day: 'numeric', month: 'long' });
const formatDayLabel = (ms: number): string => {
    const d = new Date(ms);
    const today = new Date();
    const yesterday = new Date();
    yesterday.setDate(today.getDate() - 1);
    if (d.toDateString() === today.toDateString()) return 'Today';
    if (d.toDateString() === yesterday.toDateString()) return 'Yesterday';
    return dayFmt.format(d);
};

const GROUP_WINDOW_MS = 5 * 60 * 1000;
const QUICK_REACTIONS = ['👍', '❤️', '😂'];

const joinNames = (names: string[]): string => {
    if (names.length <= 1) return names[0] || '';
    if (names.length <= 3) return `${names.slice(0, -1).join(', ')} and ${names[names.length - 1]}`;
    const rest = names.length - 3;
    return `${names.slice(0, 3).join(', ')} and ${rest} other${rest > 1 ? 's' : ''}`;
};

const extractUrls = (text: string): string[] => {
    if (!text || !text.includes('http')) return [];
    const stripped = text.replace(/```[\s\S]*?```/g, '').replace(/`[^`]*?`/g, '');
    const matches = stripped.match(/(https?:\/\/[^\s]+)/g);
    if (!matches) return [];
    return Array.from(new Set(matches.map(url => url.replace(/[.,;:!?)]+$/, ''))));
};

const isLinkOnlyMessage = (text: string, urls: string[]): boolean => {
    if (!text || urls.length === 0) return false;
    let remainder = text.trim();
    urls.forEach(u => {
        remainder = remainder.split(u).join('');
    });
    return remainder.replace(/[\s,;|]+/g, '').length === 0;
};

const formatShortUrlLabel = (rawUrl: string, maxLen = 46): string => {
    if (rawUrl.length <= maxLen) return rawUrl;
    try {
        const u = new URL(rawUrl);
        const clean = `${u.hostname.replace(/^www\./, '')}${u.pathname === '/' ? '' : u.pathname}`;
        return clean.length > maxLen ? `${clean.slice(0, maxLen - 1)}…` : `${clean}…`;
    } catch {
        return `${rawUrl.slice(0, maxLen - 1)}…`;
    }
};

const linkPreviewCache = new Map<string, LinkPreviewData | null>();
const linkPreviewInflight = new Map<string, Promise<LinkPreviewData | null>>();

const buildFallbackPreview = (rawUrl: string): LinkPreviewData | null => {
    if (!isSafeHttpUrl(rawUrl)) return null;
    try {
        const u = new URL(rawUrl);
        const host = u.hostname.replace(/^www\./, '');
        const favicon = `https://www.google.com/s2/favicons?domain=${encodeURIComponent(host)}&sz=128`;

        const ytMatch =
            u.hostname.includes('youtube.com')
                ? u.searchParams.get('v')
                : u.hostname === 'youtu.be'
                    ? u.pathname.slice(1).split('/')[0]
                    : null;
        if (ytMatch) {
            return {
                url: rawUrl,
                title: 'YouTube Video',
                description: rawUrl,
                image: `https://img.youtube.com/vi/${ytMatch}/hqdefault.jpg`,
                siteName: 'YouTube',
                favicon,
            };
        }

        const pathLabel = u.pathname && u.pathname !== '/' ? decodeURIComponent(u.pathname) : '';
        return {
            url: rawUrl,
            title: pathLabel ? `${host}${pathLabel}` : host,
            siteName: host,
            favicon,
        };
    } catch {
        return null;
    }
};

const fetchLinkPreview = async (rawUrl: string): Promise<LinkPreviewData | null> => {
    if (!isSafeHttpUrl(rawUrl)) return null;
    if (linkPreviewCache.has(rawUrl)) return linkPreviewCache.get(rawUrl) ?? null;
    if (linkPreviewInflight.has(rawUrl)) return linkPreviewInflight.get(rawUrl)!;

    const task = (async (): Promise<LinkPreviewData | null> => {
        const fallback = buildFallbackPreview(rawUrl);
        try {
            const res = await withTimeout(
                fetch(`https://api.microlink.io/?url=${encodeURIComponent(rawUrl)}`),
                6500
            );
            if (!res.ok) {
                linkPreviewCache.set(rawUrl, fallback);
                return fallback;
            }
            const json = await res.json();
            const d = json?.data;
            if (!d || (!d.title && !d.description && !d.image?.url)) {
                linkPreviewCache.set(rawUrl, fallback);
                return fallback;
            }
            const imgUrl = isSafeHttpUrl(d.image?.url) ? d.image.url : fallback?.image;
            const logoUrl = isSafeHttpUrl(d.logo?.url) ? d.logo.url : fallback?.favicon;
            const preview: LinkPreviewData = {
                url: rawUrl,
                title: String(d.title || fallback?.title || rawUrl).slice(0, 140),
                description: d.description ? String(d.description).slice(0, 220) : undefined,
                image: imgUrl,
                siteName: String(d.publisher || fallback?.siteName || '').slice(0, 60),
                favicon: logoUrl,
            };
            linkPreviewCache.set(rawUrl, preview);
            return preview;
        } catch {
            linkPreviewCache.set(rawUrl, fallback);
            return fallback;
        } finally {
            linkPreviewInflight.delete(rawUrl);
        }
    })();

    linkPreviewInflight.set(rawUrl, task);
    return task;
};

const toMs = (createdAt: any): number => {
    if (!createdAt) return Date.now();
    if (typeof createdAt.toMillis === 'function') return createdAt.toMillis();
    if (createdAt.seconds) return createdAt.seconds * 1000;
    const parsed = new Date(createdAt).getTime();
    return isNaN(parsed) ? 0 : parsed;
};
const getMsgTimeMs = (msg: ChatMessage): number => toMs(msg.createdAt);

const formatChatText = (text: string, knownNames: string[] = []): string => {
    if (!text) return '';
    const parts = text.split(/(```[\s\S]*?```)/g);
    return parts.map(part => {
        if (part.startsWith('```')) return part;
        let formatted = part.replace(/\n/g, '  \n');
        knownNames.forEach(name => {
            const n = name.trim();
            if (!n) return;
            const escaped = n.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
            formatted = formatted.replace(new RegExp(`@${escaped}(?![\\w])`, 'g'), `[@${n}](#mention)`);
        });
        return formatted;
    }).join('');
};

const initials = (name: string): string =>
    name.split(/\s+/).filter(Boolean).slice(0, 2).map(s => s[0]?.toUpperCase() || '').join('') || '?';

const sanitizeFileName = (name: string): string => name.replace(/[^\w.\-]+/g, '_').slice(-120);

const sameSet = (a: Set<string>, b: Set<string>): boolean => {
    if (a.size !== b.size) return false;
    for (const v of a) if (!b.has(v)) return false;
    return true;
};

const serializePre = (el: HTMLElement): string => {
    let out = '';
    el.childNodes.forEach(n => {
        if (n.nodeType === Node.TEXT_NODE) {
            out += (n.textContent || '').replace(/\u00A0/g, ' ');
        } else if (n.nodeType === Node.ELEMENT_NODE) {
            const c = n as HTMLElement;
            if (c.tagName === 'BR') out += '\n';
            else if (c.tagName === 'DIV' || c.tagName === 'P') out += serializePre(c) + '\n';
            else out += (c.textContent || '').replace(/\u00A0/g, ' ');
        }
    });
    return out.replace(/\n+$/, '');
};

const htmlToMarkdown = (root: HTMLElement): string => {
    const walk = (node: Node): string => {
        if (node.nodeType === Node.TEXT_NODE) return (node.textContent || '').replace(/\u00A0/g, ' ');
        if (node.nodeType !== Node.ELEMENT_NODE) return '';
        const el = node as HTMLElement;
        const tag = el.tagName.toLowerCase();

        if (tag === 'ul') {
            const items = Array.from(el.children)
                .filter(c => c.tagName.toLowerCase() === 'li')
                .map(li => `- ${Array.from(li.childNodes).map(walk).join('').trim()}`);
            return '\n' + items.join('\n') + '\n';
        }
        if (tag === 'ol') {
            const items = Array.from(el.children)
                .filter(c => c.tagName.toLowerCase() === 'li')
                .map((li, idx) => `${idx + 1}. ${Array.from(li.childNodes).map(walk).join('').trim()}`);
            return '\n' + items.join('\n') + '\n';
        }
        if (tag === 'blockquote') {
            const lines = Array.from(el.childNodes).map(walk).join('').trim().split('\n');
            return '\n' + lines.map(l => `> ${l}`).join('\n') + '\n';
        }
        if (tag === 'a') {
            const href = el.getAttribute('href') || '';
            const label = Array.from(el.childNodes).map(walk).join('').trim() || href;
            return isSafeHttpUrl(href) ? `[${label}](${href})` : label;
        }

        const inner = Array.from(el.childNodes).map(walk).join('');
        if (tag === 'br') return '\n';
        if (tag === 'strong' || tag === 'b') return inner.trim() ? `**${inner}**` : inner;
        if (tag === 'em' || tag === 'i') return inner.trim() ? `*${inner}*` : inner;
        if (tag === 's' || tag === 'strike' || tag === 'del') return inner.trim() ? `~~${inner}~~` : inner;
        if (tag === 'code') return inner.trim() ? `\`${inner}\`` : inner;
        if (tag === 'pre') return '\n```\n' + serializePre(el) + '\n```\n';
        if (tag === 'div' || tag === 'p') return inner + '\n';
        return inner;
    };
    return Array.from(root.childNodes).map(walk).join('').replace(/\n{3,}/g, '\n\n').trim();
};

/* ============================================================
   URL STATE
   ============================================================ */

interface HubUrlState { cohort: string; channel: string; dm: string; q: string }

const readHubUrlState = (): HubUrlState => {
    const empty: HubUrlState = { cohort: '', channel: '', dm: '', q: '' };
    if (typeof window === 'undefined') return empty;
    try {
        const sp = new URLSearchParams(window.location.search);
        return {
            cohort: sp.get('cohort')?.trim() || '',
            channel: sp.get('channel')?.trim() || '',
            dm: sp.get('dm')?.trim() || '',
            q: sp.get('q')?.trim().slice(0, 60) || '',
        };
    } catch { return empty; }
};

const writeHubUrlParams = (patch: Partial<HubUrlState>): void => {
    if (typeof window === 'undefined') return;
    try {
        const url = new URL(window.location.href);
        (Object.keys(patch) as Array<keyof HubUrlState>).forEach(key => {
            const value = (patch[key] || '').trim();
            if (value) url.searchParams.set(key, value);
            else url.searchParams.delete(key);
        });
        window.history.replaceState(null, '', url.toString());
    } catch { /* ignore */ }
};

/* ============================================================
   SKELETONS + LOAD GATE
   ============================================================ */

const SkeletonBlock: React.FC<{
    width: string | number; height: string | number; style?: React.CSSProperties;
}> = ({ width, height, style }) => (
    <div className="mlab-skeleton" style={{ width, height, flexShrink: 0, ...style }} />
);

const MessageSkeletonRow: React.FC<{ isOwn?: boolean; widthVariance?: number }> = ({ isOwn = false, widthVariance = 1 }) => (
    <div className={`hub-msg-row ${isOwn ? 'hub-msg-row--own' : ''}`} style={{ minHeight: 90 }}>
        <SkeletonBlock width="34px" height="34px" />
        <div className="hub-msg-col">
            <div className="hub-msg-head">
                <SkeletonBlock width="110px" height="12px" />
                <SkeletonBlock width="40px" height="10px" />
            </div>
            <SkeletonBlock width={`${Math.round((isOwn ? 220 : 280) * widthVariance)}px`} height="52px" />
        </div>
    </div>
);

const ChannelSkeletonItem: React.FC = () => (
    <div style={{ display: 'flex', alignItems: 'center', gap: 8, padding: '10px 12px', marginBottom: 4 }}>
        <SkeletonBlock width="16px" height="16px" />
        <SkeletonBlock width="120px" height="11px" />
    </div>
);

const DmSkeletonItem: React.FC = () => (
    <div style={{ display: 'flex', alignItems: 'center', gap: 8, padding: '8px 10px', marginBottom: 2 }}>
        <SkeletonBlock width="24px" height="24px" />
        <SkeletonBlock width="130px" height="10px" />
    </div>
);

const MemberRowSkeleton: React.FC = () => (
    <div className="hub-member-row">
        <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
            <SkeletonBlock width="32px" height="32px" />
            <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
                <SkeletonBlock width="120px" height="10px" />
                <SkeletonBlock width="70px" height="8px" />
            </div>
        </div>
        <SkeletonBlock width="82px" height="28px" />
    </div>
);

const KpiSkeleton: React.FC<{ width: string }> = ({ width }) => (
    <SkeletonBlock width={width} height="14px" />
);

const LoadGate: React.FC<{
    status: LoadStatus;
    onRetry: () => void;
    skeleton: React.ReactNode;
    errorLabel: string;
    children: React.ReactNode;
}> = ({ status, onRetry, skeleton, errorLabel, children }) => {
    if (status === 'loading') return <>{skeleton}</>;
    if (status === 'timeout' || status === 'error') {
        return (
            <div role="alert" style={{ padding: '1rem' }}>
                <div className="lfm-error-banner">
                    <WifiOff size={16} />
                    <span>
                        {status === 'timeout'
                            ? 'This is taking longer than expected. Check your connection and try again.'
                            : `We couldn’t load ${errorLabel}.`}
                    </span>
                </div>
                <button type="button" className="lfm-btn lfm-btn--ghost lfm-btn--sm" onClick={onRetry} style={{ marginTop: '0.75rem' }}>
                    <RefreshCw size={12} /> Retry
                </button>
            </div>
        );
    }
    return <>{children}</>;
};

/* ============================================================
   CODE BLOCK
   ============================================================ */

interface HighlighterProps { code: string; language: string; showLineNumbers?: boolean; padding?: number }

const LazyHighlighter = lazy<React.ComponentType<HighlighterProps>>(async () => {
    const [{ Prism }, styleMod] = await Promise.all([
        import('react-syntax-highlighter'),
        // @ts-ignore
        import('react-syntax-highlighter/dist/esm/styles/prism/vsc-dark-plus'),
    ]);
    const style = (styleMod as any).default;
    const Highlighter: React.FC<HighlighterProps> = ({ code, language, showLineNumbers, padding = 12 }) => (
        <Prism
            style={style}
            language={language}
            PreTag="div"
            showLineNumbers={showLineNumbers}
            customStyle={{ margin: 0, padding, background: '#0d1117', fontSize: '0.85rem', lineHeight: '1.4', fontFamily: 'Consolas, Monaco, "Courier New", monospace' }}
        >
            {code}
        </Prism>
    );
    return { default: Highlighter };
});

const CodeFallback: React.FC<{ code: string; padding?: number }> = ({ code, padding = 12 }) => (
    <pre style={{ margin: 0, padding, background: '#0d1117', color: '#c9d1d9', fontSize: '0.85rem', lineHeight: '1.4', fontFamily: 'Consolas, Monaco, "Courier New", monospace', whiteSpace: 'pre', overflowX: 'auto' }}>{code}</pre>
);

const HighlightedCode: React.FC<HighlighterProps> = props => (
    <Suspense fallback={<CodeFallback code={props.code} padding={props.padding} />}>
        <LazyHighlighter {...props} />
    </Suspense>
);

interface ChatCodeBlockProps {
    language: string;
    codeString: string;
    onOpenModal: (code: string, language: string, lineCount: number) => void;
}

const ChatCodeBlock: React.FC<ChatCodeBlockProps> = memo(({ language, codeString, onOpenModal }) => {
    const [isExpanded, setIsExpanded] = useState(false);
    const [isCopied, setIsCopied] = useState(false);
    const lineCount = codeString.split('\n').length;
    const isMedium = lineCount > 12 && lineCount <= 26;
    const isClipped = lineCount > 12 && !isExpanded;

    useEffect(() => {
        if (!isCopied) return;
        const t = setTimeout(() => setIsCopied(false), 2000);
        return () => clearTimeout(t);
    }, [isCopied]);

    const copy = () => {
        navigator.clipboard.writeText(codeString).then(() => setIsCopied(true)).catch(() => { });
    };

    return (
        <div className="mlab-codeblock">
            <div className="mlab-cb-bar mlab-cb-bar--top">
                <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                    <span style={{ fontWeight: 700 }}>{language}</span>
                    <span style={{ opacity: 0.7 }}>({lineCount} lines)</span>
                </div>
                <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                    {lineCount > 12 && (
                        <button type="button" className="hub-code-btn" onClick={() => onOpenModal(codeString, language, lineCount)} title="Expand in modal">
                            <Maximize2 size={11} /> Expand
                        </button>
                    )}
                    <button type="button" className={`hub-code-btn ${isCopied ? 'ok' : ''}`} onClick={copy}>
                        {isCopied && <Check size={12} />}
                        {isCopied ? 'Copied' : 'Copy'}
                    </button>
                </div>
            </div>

            <div style={{ position: 'relative', maxHeight: isClipped ? 240 : 'none', overflow: isClipped ? 'hidden' : 'visible' }}>
                <div style={{ overflowX: 'auto' }}>
                    <HighlightedCode code={codeString} language={language} />
                </div>
                {isClipped && (
                    <div style={{ position: 'absolute', bottom: 0, left: 0, right: 0, height: 65, background: 'linear-gradient(to bottom, transparent, #0d1117)', pointerEvents: 'none' }} />
                )}
            </div>

            {lineCount > 12 && (
                <div className="mlab-cb-bar mlab-cb-bar--bottom">
                    {isMedium ? (
                        <button type="button" className="hub-code-link" onClick={() => setIsExpanded(p => !p)}>
                            {isExpanded ? <><ChevronUp size={13} /> Collapse</> : <><ChevronDown size={13} /> Show more ({lineCount - 12} more lines)</>}
                        </button>
                    ) : (
                        <button type="button" className="hub-code-link" onClick={() => onOpenModal(codeString, language, lineCount)}>
                            <Maximize2 size={12} /> View all {lineCount} lines in modal
                        </button>
                    )}
                </div>
            )}
        </div>
    );
});

/* ============================================================
   SHARED MODAL SHELL
   ============================================================ */

const ModalShell: React.FC<{
    title: React.ReactNode;
    onClose: () => void;
    width?: number;
    height?: number | string;
    footer?: React.ReactNode;
    children: React.ReactNode;
}> = ({ title, onClose, width = 520, height, footer, children }) => {
    useEffect(() => {
        const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') onClose(); };
        window.addEventListener('keydown', onKey);
        return () => window.removeEventListener('keydown', onKey);
    }, [onClose]);

    return createPortal(
        <div className="lfm-overlay hub-modal-scope" onClick={onClose} style={{ zIndex: 9999 }}>
            <div
                role="dialog"
                aria-modal="true"
                className="lfm-modal"
                onClick={e => e.stopPropagation()}
                style={{ maxWidth: width, height }}
            >
                <div className="lfm-header">
                    <h2 className="lfm-header__title">{title}</h2>
                    <button type="button" className="lfm-close-btn" onClick={onClose} aria-label="Close"><X size={20} /></button>
                </div>
                <div className="lfm-body" style={{ minHeight: 0 }}>{children}</div>
                {footer && <div className="lfm-footer">{footer}</div>}
            </div>
        </div>,
        document.body
    );
};

type PenRoleKey = 'facilitator' | 'assessor' | 'moderator' | 'learner';

const getPenRoleKey = (role?: string): PenRoleKey => {
    const r = (role || '').toLowerCase();
    if (r === 'facilitator' || r === 'assistant_facilitator') return 'facilitator';
    if (r === 'assessor') return 'assessor';
    if (r === 'moderator') return 'moderator';
    return 'learner';
};

const getRoleBadge = (role: string) => {
    const r = (role || '').toLowerCase();
    if (r === 'facilitator' || r === 'assistant_facilitator') return <span className="hub-tag hub-tag--facilitator"><ShieldCheck size={10} /> Facilitator</span>;
    if (r === 'assessor') return <span className="hub-tag hub-tag--assessor"><Bot size={10} /> Assessor</span>;
    if (r === 'moderator') return <span className="hub-tag hub-tag--moderator"><ShieldCheck size={10} /> Moderator</span>;
    if (r === 'admin' || r === 'super_admin' || r === 'assistant_admin') return <span className="hub-tag hub-tag--admin">Admin</span>;
    return <span className="hub-tag">Learner</span>;
};

/* ============================================================
   LIVE LINK UNFURLED PREVIEW CARD
   ============================================================ */

const LinkPreviewCard: React.FC<{
    url: string;
    compact?: boolean;
    showRawUrlToggle?: boolean;
    rawUrlVisible?: boolean;
    onToggleRawUrl?: () => void;
    onResolved?: (hasPreview: boolean) => void;
    onDismiss?: () => void;
}> = memo(({
    url,
    compact = false,
    showRawUrlToggle = false,
    rawUrlVisible = false,
    onToggleRawUrl,
    onResolved,
    onDismiss,
}) => {
    const [data, setData] = useState<LinkPreviewData | null>(() =>
        linkPreviewCache.has(url) ? (linkPreviewCache.get(url) ?? null) : buildFallbackPreview(url)
    );
    const [loading, setLoading] = useState<boolean>(() => !linkPreviewCache.has(url));
    const [imgFailed, setImgFailed] = useState(false);
    const [logoFailed, setLogoFailed] = useState(false);

    useEffect(() => {
        let cancelled = false;
        setImgFailed(false);
        setLogoFailed(false);
        if (linkPreviewCache.has(url)) {
            const cached = linkPreviewCache.get(url) ?? null;
            setData(cached);
            setLoading(false);
            onResolved?.(!!cached);
            return;
        }
        setLoading(true);
        fetchLinkPreview(url).then(res => {
            if (cancelled) return;
            setData(res);
            setLoading(false);
            onResolved?.(!!res);
        });
        return () => { cancelled = true; };
    }, [url, onResolved]);

    if (!data) return null;

    const hasBanner = Boolean(data.image && !imgFailed);
    const hasLogo = Boolean(data.favicon && !logoFailed);

    return (
        <div className="hub-unfurl">
            <div className="hub-unfurl-body">
                <div className="hub-unfurl-site">
                    {hasLogo && (
                        <img
                            src={data.favicon}
                            alt=""
                            width={16}
                            height={16}
                            style={{ flexShrink: 0, objectFit: 'contain' }}
                            onError={() => setLogoFailed(true)}
                        />
                    )}
                    <span>{data.siteName || url}</span>
                    {loading && <Loader2 size={11} className="lfm-spin" style={{ marginLeft: 4 }} />}
                    {showRawUrlToggle && onToggleRawUrl && (
                        <button
                            type="button"
                            onClick={onToggleRawUrl}
                            className="hub-unfurl-dismiss"
                            style={{ marginLeft: onDismiss ? 4 : 'auto', fontSize: '0.62rem', fontFamily: 'var(--font-heading)', letterSpacing: '0.06em', textTransform: 'uppercase', padding: '1px 6px' }}
                        >
                            {rawUrlVisible ? 'Hide URL' : 'Show URL'}
                        </button>
                    )}
                    {onDismiss && (
                        <button
                            type="button"
                            onClick={onDismiss}
                            aria-label="Dismiss link preview"
                            title="Remove link preview"
                            className="hub-unfurl-dismiss"
                        >
                            <X size={13} />
                        </button>
                    )}
                </div>

                <a
                    href={url}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="hub-unfurl-title"
                >
                    {data.title}
                </a>

                {!compact && data.description && (
                    <p className="hub-unfurl-desc">{data.description}</p>
                )}

                {!compact && hasBanner && (
                    <a href={url} target="_blank" rel="noopener noreferrer" className="hub-unfurl-media">
                        <img
                            src={data.image}
                            alt={data.title}
                            loading="lazy"
                            onError={() => setImgFailed(true)}
                        />
                    </a>
                )}
            </div>

            {compact && hasBanner ? (
                <a href={url} target="_blank" rel="noopener noreferrer" className="hub-unfurl-thumb">
                    <img
                        src={data.image}
                        alt={data.title}
                        loading="lazy"
                        onError={() => setImgFailed(true)}
                    />
                </a>
            ) : !hasBanner && hasLogo ? (
                <a
                    href={url}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="hub-unfurl-logo"
                    title={data.siteName || data.title}
                >
                    <img
                        src={data.favicon}
                        alt={`${data.siteName || 'Website'} logo`}
                        loading="lazy"
                        onError={() => setLogoFailed(true)}
                    />
                </a>
            ) : null}
        </div>
    );
});

/* ============================================================
   MEMOISED ROWS
   ============================================================ */

interface MessageRowProps {
    msg: ChatMessage;
    isOwn: boolean;
    grouped: boolean;
    showNewDivider: boolean;
    canDelete: boolean;
    myUid: string;
    myName: string;
    nameByUid: Map<string, string>;
    photoByUid: Map<string, string>;
    registerEl: (id: string, el: HTMLDivElement | null) => void;
    onToggleReaction: (messageId: string, emoji: string, hasReacted: boolean) => void;
    onReply: (msg: ChatMessage) => void;
    onForward: (msg: ChatMessage) => void;
    onDelete: (messageId: string) => void;
    onPreview: (att: AttachmentItem) => void;
    onOpenCode: (code: string, language: string, lineCount: number) => void;
    onInspectProfile: (uid: string, fallbackName: string, fallbackRole: string) => void;
}

const NEEDS_MARKDOWN = /[`*_#>[\]~|]|^\s*([-+]|\d+\.)\s/m;

const ReactionChip: React.FC<{
    emoji: string;
    uids: string[];
    mine: boolean;
    myUid: string;
    nameByUid: Map<string, string>;
    onClick: () => void;
}> = ({ emoji, uids, mine, myUid, nameByUid, onClick }) => {
    const [open, setOpen] = useState(false);
    const safeUids = Array.isArray(uids) ? uids : [];
    const names = useMemo(() => {
        const list = safeUids.filter(u => u !== myUid).map(u => nameByUid.get(u) || pseudonymFor(u));
        return safeUids.includes(myUid) ? ['You', ...list] : list;
    }, [safeUids, myUid, nameByUid]);

    return (
        <span className="hub-react-wrap"
            onMouseEnter={() => setOpen(true)} onMouseLeave={() => setOpen(false)}
            onFocus={() => setOpen(true)} onBlur={() => setOpen(false)}>
            <button type="button" className={`hub-reaction ${mine ? 'mine' : ''}`} onClick={onClick}
                aria-label={`${emoji} reacted by ${joinNames(names)}. ${mine ? 'Click to remove your reaction' : 'Click to add yours'}`}>
                <span className="hub-react-emoji">{emoji}</span>
                <span key={uids.length} className="hub-react-count">{uids.length}</span>
            </button>
            {open && (
                <span role="tooltip" className="hub-react-tip">
                    <span className="hub-react-tip-emoji">{emoji}</span>
                    <span className="hub-react-tip-names">{joinNames(names)}</span>
                    <span className="hub-react-tip-sub">reacted with {emoji}</span>
                </span>
            )}
        </span>
    );
};

const MessageRowInner: React.FC<MessageRowProps> = ({
    msg, isOwn, grouped, showNewDivider, canDelete, myUid, myName, nameByUid, photoByUid,
    registerEl, onToggleReaction, onReply, onForward, onDelete, onPreview, onOpenCode, onInspectProfile
}) => {
    const [hovered, setHovered] = useState(false);
    const [pickerOpen, setPickerOpen] = useState(false);
    const [confirmDelete, setConfirmDelete] = useState(false);
    const [previewReady, setPreviewReady] = useState(true);
    const [showRawUrl, setShowRawUrl] = useState(false);
    const name = safeName(msg.senderName, msg.senderId);
    const avatarUrl = photoByUid.get(msg.senderId);
    const penRole = getPenRoleKey(msg.senderRole);
    const safeText = typeof msg.text === 'string' ? msg.text : '';
    const urls = useMemo(() => extractUrls(safeText), [safeText]);
    const linkOnly = useMemo(() => isLinkOnlyMessage(safeText, urls), [safeText, urls]);
    const hideRawLinkText = linkOnly && previewReady && !showRawUrl;

    const displayText = useMemo(() => {
        if (!safeText || hideRawLinkText) return '';
        if (!previewReady || showRawUrl || urls.length === 0) return safeText;
        const previewSet = new Set(urls.slice(0, 2));
        return safeText
            .split('\n')
            .filter(line => !previewSet.has(line.trim()))
            .join('\n')
            .trim();
    }, [safeText, hideRawLinkText, previewReady, showRawUrl, urls]);
    const reactions = Object.entries(msg.reactions || {}).filter(
        ([, uids]) => Array.isArray(uids) && uids.length > 0
    );
    const timeLabel = msg.createdAt ? formatTime(getMsgTimeMs(msg)) : 'sending…';

    useEffect(() => {
        if (!hovered) { setPickerOpen(false); setConfirmDelete(false); }
    }, [hovered]);
    useEffect(() => {
        if (!confirmDelete) return;
        const t = setTimeout(() => setConfirmDelete(false), 3000);
        return () => clearTimeout(t);
    }, [confirmDelete]);

    const mentionNames = useMemo(() => {
        const out: string[] = [];
        const list = Array.isArray(msg.mentions) ? msg.mentions : [];
        list.forEach(uid => {
            if (uid === myUid) out.push(myName);
            else { const n = nameByUid.get(uid); if (n) out.push(n); }
        });
        return out;
    }, [msg.mentions, nameByUid, myUid, myName]);

    const markdownComponents = useMemo(() => ({
        a: ({ href, children }: any) => {
            if (href === '#mention') return <span className="hub-mention">{children}</span>;
            const childStr = Array.isArray(children) ? children.join('') : String(children ?? '');
            const displayLabel = href && childStr === href ? formatShortUrlLabel(href) : children;
            return (
                <a href={href} title={href} target="_blank" rel="noopener noreferrer">
                    {displayLabel}
                </a>
            );
        },
        code: ({ inline, className, children }: any) => {
            const codeString = String(children).replace(/\n$/, '');
            const match = /language-(\w+)/.exec(className || '');
            const isBlock = inline === false || !!match || codeString.includes('\n');
            if (!isBlock) {
                return <code style={{ fontFamily: 'Consolas, monospace', fontSize: '0.85em' }}>{children}</code>;
            }
            return <ChatCodeBlock language={match ? match[1] : 'text'} codeString={codeString} onOpenModal={onOpenCode} />;
        },
        pre: ({ children }: any) => <>{children}</>,
        p: ({ children }: any) => <p style={{ margin: '0 0 4px' }}>{children}</p>
    }), [onOpenCode]);

    const body = useMemo(() => {
        if (!displayText) return null;
        if (mentionNames.length === 0 && !NEEDS_MARKDOWN.test(displayText) && urls.length === 0) {
            return <div className="mlab-md" style={{ whiteSpace: 'pre-wrap' }}>{displayText}</div>;
        }
        return (
            <div className="mlab-md">
                <ReactMarkdown components={markdownComponents as any}>
                    {formatChatText(displayText, mentionNames)}
                </ReactMarkdown>
            </div>
        );
    }, [displayText, urls.length, mentionNames, markdownComponents]);

    return (
        <>
            {showNewDivider && <div className="hub-divider-new">NEW MESSAGES</div>}
            <div
                className={`hub-msg-row mlab-fade-in ${isOwn ? 'hub-msg-row--own' : ''} ${grouped ? 'hub-msg-row--grouped' : ''} ${!msg.createdAt ? 'hub-pending' : ''}`}
                data-msg-id={msg.id}
                ref={el => registerEl(msg.id, el)}
                onMouseEnter={() => setHovered(true)}
                onMouseLeave={() => setHovered(false)}
                onTouchStart={() => setHovered(true)}
            >
                {grouped ? (
                    <div className="hub-avatar-spacer" aria-hidden><span className="hub-ghost-time">{timeLabel}</span></div>
                ) : (
                    <button
                        type="button"
                        className={`hub-avatar ${isOwn ? 'hub-avatar--own' : ''} ${penRole !== 'learner' ? `hub-avatar--${penRole}` : ''}`}
                        onClick={() => onInspectProfile(msg.senderId, name, msg.senderRole)}
                        title={`View ${name}'s profile`}
                        style={{ width: 34, height: 34, fontSize: '0.72rem', cursor: 'pointer' }}
                    >
                        {avatarUrl ? <img src={avatarUrl} alt={name} /> : initials(name)}
                    </button>
                )}

                <div className="hub-msg-col">
                    {!grouped && (
                        <div className="hub-msg-head">
                            <button type="button" className="hub-name-btn" onClick={() => onInspectProfile(msg.senderId, name, msg.senderRole)}>
                                {isOwn ? 'You' : name}
                            </button>
                            {msg.senderRole?.toLowerCase() !== 'learner' && getRoleBadge(msg.senderRole)}
                            <span className="hub-time">{timeLabel}</span>
                        </div>
                    )}

                    <div className={`hub-bubble ${isOwn ? 'hub-bubble--own' : ''} ${grouped ? 'hub-bubble--grouped' : ''} ${!isOwn && penRole !== 'learner' ? `hub-bubble--${penRole}` : ''}`}>
                        {msg.forwardedFrom && (
                            <div className="hub-meta">
                                <Share2 size={11} /> Forwarded from {safeName(msg.forwardedFrom.originalSender, '')} in {msg.forwardedFrom.channelName}
                            </div>
                        )}
                        {msg.replyTo && (
                            <div className="hub-quote">
                                <strong>{safeName(msg.replyTo.senderName, '')}</strong>
                                <div style={{ whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis', maxWidth: 320 }}>{redactDigits(msg.replyTo.text)}</div>
                            </div>
                        )}

                        {body}

                        {urls.length > 0 && (
                            <div style={{ display: 'flex', flexDirection: 'column', gap: 4, marginTop: hideRawLinkText ? 0 : 4 }}>
                                {urls.slice(0, 2).map((u, idx) => (
                                    <LinkPreviewCard
                                        key={u}
                                        url={u}
                                        showRawUrlToggle={idx === 0 && displayText !== safeText}
                                        rawUrlVisible={showRawUrl}
                                        onToggleRawUrl={() => setShowRawUrl(v => !v)}
                                        onResolved={idx === 0 ? setPreviewReady : undefined}
                                    />
                                ))}
                            </div>
                        )}

                        {(msg.attachments || []).filter(a => isSafeHttpUrl(a.url)).map(att => {
                            const isImage = att.type?.startsWith('image/');
                            return (
                                <div key={att.url} style={{ marginTop: 6 }}>
                                    {isImage && (
                                        <img src={att.url} alt={att.name} loading="lazy" decoding="async" onClick={() => onPreview(att)}
                                            style={{ maxWidth: 260, maxHeight: 200, cursor: 'zoom-in', display: 'block', marginBottom: 4, border: '1px solid var(--mlab-border)' }} />
                                    )}
                                    <div className="hub-file">
                                        {isImage ? <ImageIcon size={14} /> : <FileText size={14} />}
                                        <button type="button" onClick={() => onPreview(att)}>{att.name}</button>
                                        <span className="hub-file-size">{formatBytes(att.size)}</span>
                                        <a href={att.url} target="_blank" rel="noopener noreferrer" download aria-label={`Download ${att.name}`}><Download size={13} /></a>
                                    </div>
                                </div>
                            );
                        })}

                        {hovered && (
                            <div className="hub-hover-bar" style={{ [isOwn ? 'left' : 'right']: 8 }}>
                                {QUICK_REACTIONS.map(emo => {
                                    const raw = msg.reactions?.[emo];
                                    const has = Array.isArray(raw) && raw.includes(myUid);
                                    return (
                                        <button key={emo} type="button" className={has ? 'on' : ''} aria-label={`React ${emo}`}
                                            onClick={() => onToggleReaction(msg.id, emo, has)}>{emo}</button>
                                    );
                                })}
                                <button type="button" title="Add reaction" aria-label="Add reaction" onClick={() => setPickerOpen(p => !p)}><SmilePlus size={15} /></button>
                                <span className="hub-hover-sep" />
                                <button type="button" title="Reply" aria-label="Reply" onClick={() => onReply(msg)}><CornerUpLeft size={14} /></button>
                                <button type="button" title="Forward" aria-label="Forward" onClick={() => onForward(msg)}><Share2 size={14} /></button>
                                {canDelete && (confirmDelete ? (
                                    <button type="button" className="danger" onClick={() => onDelete(msg.id)}>Delete?</button>
                                ) : (
                                    <button type="button" title="Delete message" aria-label="Delete message" onClick={() => setConfirmDelete(true)}><Trash2 size={14} /></button>
                                ))}
                                {pickerOpen && (
                                    <div className="hub-react-picker">
                                        {PICKER_EMOJIS.map(emo => {
                                            const raw = msg.reactions?.[emo];
                                            const has = Array.isArray(raw) && raw.includes(myUid);
                                            return (
                                                <button key={emo} type="button" onClick={() => {
                                                    onToggleReaction(msg.id, emo, has);
                                                    setPickerOpen(false);
                                                }}>{emo}</button>
                                            );
                                        })}
                                    </div>
                                )}
                            </div>
                        )}
                    </div>

                    {reactions.length > 0 && (
                        <div className="hub-reactions">
                            {reactions.map(([emoji, uids]) => (
                                <ReactionChip key={emoji} emoji={emoji} uids={uids} mine={uids.includes(myUid)} myUid={myUid}
                                    nameByUid={nameByUid} onClick={() => onToggleReaction(msg.id, emoji, uids.includes(myUid))} />
                            ))}
                            <button type="button" className="hub-reaction hub-reaction--add" aria-label="Add reaction"
                                onClick={() => { setHovered(true); setPickerOpen(true); }}>
                                <SmilePlus size={13} />
                            </button>
                        </div>
                    )}
                </div>
            </div>
        </>
    );
};

const MessageRow = memo(MessageRowInner, (p, n) =>
    p.msg.id === n.msg.id &&
    p.msg.text === n.msg.text &&
    (p.msg.createdAt == null) === (n.msg.createdAt == null) &&
    JSON.stringify(p.msg.reactions || {}) === JSON.stringify(n.msg.reactions || {}) &&
    (p.msg.attachments?.length || 0) === (n.msg.attachments?.length || 0) &&
    p.isOwn === n.isOwn &&
    p.grouped === n.grouped &&
    p.canDelete === n.canDelete &&
    p.showNewDivider === n.showNewDivider &&
    p.nameByUid === n.nameByUid &&
    p.photoByUid === n.photoByUid &&
    p.myName === n.myName &&
    p.onToggleReaction === n.onToggleReaction &&
    p.onDelete === n.onDelete &&
    p.onOpenCode === n.onOpenCode &&
    p.onInspectProfile === n.onInspectProfile
);

interface DmRowProps {
    person: Person;
    dmId: string;
    active: boolean;
    online: boolean;
    unread: number;
    onOpen: (p: Person) => void;
    onInspect: (p: Person) => void;
}

const DmRow = memo<DmRowProps>(({ person, active, online, unread, onOpen, onInspect }) => {
    const penRole = getPenRoleKey(person.role);
    const shortRoleLabel =
        penRole === 'facilitator' ? 'Fac' :
            penRole === 'assessor' ? 'Assessor' :
                penRole === 'moderator' ? 'Mod' : '';

    return (
        <div className={`hub-nav-item hub-dm-row ${penRole !== 'learner' ? `hub-dm-row--${penRole}` : ''} ${active ? 'active' : ''} ${unread ? 'unread' : ''}`}>
            <button type="button" className="hub-dm-main" onClick={() => onOpen(person)}>
                <span className={`hub-avatar ${penRole !== 'learner' ? `hub-avatar--${penRole}` : ''}`} style={{ width: 24, height: 24, fontSize: '0.62rem' }}>
                    {person.photoURL ? <img src={person.photoURL} alt={person.fullName} /> : initials(person.fullName)}
                    <span className={`hub-presence ${online ? 'on' : ''}`} aria-label={online ? 'Online' : 'Offline'} />
                </span>
                <span className="hub-nav-label">{person.fullName}</span>
                {shortRoleLabel && (
                    <span className={`hub-role-pill hub-role-pill--${penRole}`}>{shortRoleLabel}</span>
                )}
                {unread > 0 && !active && <span className="hub-badge">{unread > 99 ? '99+' : unread}</span>}
            </button>
            <button type="button" className="hub-dm-info" onClick={() => onInspect(person)}
                title={`View ${person.fullName}'s profile`} aria-label={`View ${person.fullName}'s profile`}>
                <UserIcon size={13} />
            </button>
        </div>
    );
});

/* ============================================================
   PROFILE INSPECTOR DRAWER
   ============================================================ */

interface ProfileInspectorProps {
    person: Person;
    isOnline: boolean;
    cohortName: string;
    isSelf: boolean;
    canSeeEmail: boolean;
    onClose: () => void;
    onMessageUser: (p: Person) => void;
}

const ProfileInspectorDrawer: React.FC<ProfileInspectorProps> = memo(({
    person, isOnline, cohortName, isSelf, canSeeEmail, onClose, onMessageUser
}) => (
    <aside aria-label="Member profile" className="hub-drawer">
        <div className="lfm-header hub-bar">
            <h2 className="lfm-header__title"><UserIcon size={14} /> Profile</h2>
            <button type="button" className="lfm-close-btn" onClick={onClose} aria-label="Close profile panel"><X size={18} /></button>
        </div>

        <div className="hub-drawer-body">
            <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'center', textAlign: 'center', paddingBottom: '1rem', borderBottom: '1px solid var(--mlab-border)' }}>
                <div className="hub-avatar hub-avatar--own" style={{ width: 88, height: 88, fontSize: '1.6rem', borderWidth: 2, marginBottom: '0.75rem' }}>
                    {person.photoURL ? <img src={person.photoURL} alt={person.fullName} /> : initials(person.fullName)}
                </div>

                <div style={{ fontFamily: 'var(--font-heading)', fontSize: '1.05rem', fontWeight: 700, letterSpacing: '0.05em', textTransform: 'uppercase', color: 'var(--mlab-blue)' }}>
                    {person.fullName} {isSelf && '(You)'}
                </div>

                <div style={{ display: 'flex', alignItems: 'center', gap: 8, marginTop: 6 }}>
                    {getRoleBadge(person.role)}
                    <span style={{ display: 'inline-flex', alignItems: 'center', gap: 5, fontFamily: 'var(--font-heading)', fontSize: '0.68rem', fontWeight: 700, letterSpacing: '0.08em', textTransform: 'uppercase', color: isOnline ? 'var(--mlab-green-dark)' : 'var(--mlab-grey)' }}>
                        <span style={{ width: 8, height: 8, borderRadius: '50%', background: isOnline ? 'var(--mlab-green)' : 'var(--mlab-grey-lt)', display: 'inline-block' }} />
                        {isOnline ? 'Active now' : 'Offline'}
                    </span>
                </div>
            </div>

            {!isSelf && (
                <button type="button" className="lfm-btn lfm-btn--primary lfm-btn--block" onClick={() => onMessageUser(person)}>
                    <MessageSquare size={14} color="var(--mlab-green)" /> Direct Message
                </button>
            )}

            <div>
                <div className="lfm-section-hdr"><FileText size={13} /> About / Bio</div>
                <div className="lfm-flags-panel" style={{ fontSize: '0.84rem', lineHeight: 1.5, color: person.bio ? 'var(--mlab-blue)' : 'var(--mlab-grey)', fontStyle: person.bio ? 'normal' : 'italic' }}>
                    {person.bio || 'No bio added yet.'}
                </div>
            </div>

            <div>
                <div className="lfm-section-hdr"><Layers size={13} /> Cohort &amp; Info</div>
                <div style={{ display: 'flex', flexDirection: 'column', gap: '0.65rem' }}>
                    <div className="lfm-flags-panel" style={{ gap: '0.2rem' }}>
                        <span className="hub-drawer-label">Assigned Cohort</span>
                        <span style={{ fontWeight: 700, color: 'var(--mlab-blue)', fontSize: '0.88rem' }}>
                            {person.cohortName || cohortName || 'Active Cohort'}
                        </span>
                    </div>

                    {canSeeEmail && person.email && (
                        <div className="lfm-flags-panel" style={{ flexDirection: 'row', alignItems: 'center', gap: 8 }}>
                            <Mail size={13} color="var(--mlab-blue)" style={{ flexShrink: 0 }} />
                            <span style={{ color: 'var(--mlab-blue)', fontSize: '0.82rem', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{person.email}</span>
                        </div>
                    )}
                </div>
            </div>
        </div>
    </aside>
));

/* ============================================================
   SMALL SHARED UI
   ============================================================ */

const CohortSelect: React.FC<{
    cohorts: Array<{ id: string; name: string }>;
    value: string;
    onChange: (id: string) => void;
}> = ({ cohorts, value, onChange }) => (
    <label className="hub-cohort">
        <span>Cohort:</span>
        <select aria-label="Select cohort" className="lfm-select mlab-hub-input" value={value} onChange={e => onChange(e.target.value)}>
            {cohorts.map(c => <option key={c.id} value={c.id}>{c.name}</option>)}
        </select>
    </label>
);

/* ============================================================
   ERROR BOUNDARY
   ============================================================ */

class HubErrorBoundary extends React.Component<{ children: React.ReactNode }, { hasError: boolean }> {
    state = { hasError: false };
    static getDerivedStateFromError() { return { hasError: true }; }
    componentDidCatch(err: unknown) { console.error('[CommunityHub] render crash:', err); }
    render() {
        if (this.state.hasError) {
            return (
                <div role="alert" style={{ padding: '2rem' }}>
                    <div className="lfm-error-banner">
                        <AlertCircle size={16} />
                        <span>Something went wrong loading the Community Hub.</span>
                    </div>
                    <button type="button" className="lfm-btn lfm-btn--primary" onClick={() => this.setState({ hasError: false })} style={{ marginTop: '1rem' }}>
                        <RefreshCw size={13} /> Try again
                    </button>
                </div>
            );
        }
        return this.props.children;
    }
}

/* ============================================================
   MAIN COMPONENT
   ============================================================ */

const CommunityHubInner: React.FC<CommunityHubProps> = ({ cohortId, user, cohorts = [], onCohortChange }) => {
    const [initialUrl] = useState<HubUrlState>(readHubUrlState);
    const [localCohortId, setLocalCohortId] = useState<string>(initialUrl.cohort || cohortId || '');
    const effectiveCohortId = localCohortId || cohortId || '';
    const urlChannelRef = useRef(initialUrl.channel);
    const urlDmRef = useRef(initialUrl.dm);

    const urlCohortRef = useRef(initialUrl.cohort);
    const urlCohortTriesRef = useRef(0);
    useEffect(() => {
        const want = urlCohortRef.current;
        if (want) {
            if (cohortId === want) {
                urlCohortRef.current = '';
            } else if (cohorts.length > 0 && !cohorts.some(c => c.id === want)) {
                urlCohortRef.current = '';
            } else if (urlCohortTriesRef.current < 6) {
                urlCohortTriesRef.current += 1;
                try { onCohortChange?.(want); } catch (err) { console.error('[CommunityHub] onCohortChange threw:', err); }
                return;
            } else {
                urlCohortRef.current = '';
            }
        }
        if (cohortId && cohortId !== localCohortId) setLocalCohortId(cohortId);
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [cohortId, cohorts]);

    useEffect(() => {
        if (cohorts.length === 0) return;
        const ids = cohorts.map(c => c.id);
        if (ids.includes(effectiveCohortId)) return;
        const target = ids.includes(cohortId) ? cohortId : ids[0];
        dlog('cohort not in list, correcting →', target);
        urlChannelRef.current = '';
        urlDmRef.current = '';
        urlCohortRef.current = '';
        setLocalCohortId(target);
        if (target !== cohortId) { try { onCohortChange?.(target); } catch { /* ignore */ } }
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [cohorts, effectiveCohortId, cohortId]);

    const myName = safeName(user.fullName, user.uid);
    const isStaff = STAFF_ROLES.includes(user.role?.toLowerCase());

    /* ── Core data state ── */
    const [channels, setChannels] = useState<Channel[]>([]);
    const [channelsStatus, setChannelsStatus] = useState<LoadStatus>('loading');
    const [channelsRetryNonce, setChannelsRetryNonce] = useState(0);
    const channelsRef = useRef<Channel[]>([]);
    useEffect(() => { channelsRef.current = channels; }, [channels]);

    const [activeChannel, setActiveChannel] = useState<string>('');
    const [activeDmUser, setActiveDmUser] = useState<Person | null>(null);

    const PAGE_SIZE = 35;
    const [liveMessages, setLiveMessages] = useState<ChatMessage[]>([]);
    const [olderMessages, setOlderMessages] = useState<ChatMessage[]>([]);
    const [isLoadingOlder, setIsLoadingOlder] = useState(false);
    const [hasMoreHistory, setHasMoreHistory] = useState(false);
    const oldestCursorRef = useRef<QueryDocumentSnapshot | null>(null);
    const loadingOlderLockRef = useRef(false);
    const scrollRestoreRef = useRef<{ prevHeight: number; prevTop: number } | null>(null);

    const messages = useMemo(() => {
        if (olderMessages.length === 0) return liveMessages;
        const liveIds = new Set(liveMessages.map(m => m.id));
        const filteredOlder = olderMessages.filter(m => !liveIds.has(m.id));
        return [...filteredOlder, ...liveMessages];
    }, [olderMessages, liveMessages]);

    const [feedStatus, setFeedStatus] = useState<LoadStatus>('loading');
    const [feedRetryNonce, setFeedRetryNonce] = useState(0);

    const [rosterStatus, setRosterStatus] = useState<LoadStatus>('loading');
    const [rosterRetryNonce, setRosterRetryNonce] = useState(0);
    const [cohortUsers, setCohortUsers] = useState<Person[]>([]);
    const [cohortStaff, setCohortStaff] = useState<Person[]>([]);
    const [staffLoaded, setStaffLoaded] = useState(false);
    const rosterLoadedAtRef = useRef(0);
    const [rosterPartial, setRosterPartial] = useState(false);

    const [unreadStubs, setUnreadStubs] = useState<UnreadStub[]>([]);
    const [bgEnabled, setBgEnabled] = useState(false);
    const [readTick, setReadTick] = useState(0);
    const [onlineUserIds, setOnlineUserIds] = useState<Set<string>>(new Set());

    /* ── Composer state ── */
    const [hasDraft, setHasDraft] = useState(false);
    const [draftPreviewUrl, setDraftPreviewUrl] = useState<string | null>(null);
    const [dismissedPreviewUrls, setDismissedPreviewUrls] = useState<Set<string>>(new Set());
    const [isSending, setIsSending] = useState(false);
    const [replyingTo, setReplyingTo] = useState<ChatMessage | null>(null);
    const [stagedAttachment, setStagedAttachment] = useState<File | null>(null);
    const [isUploadingAttachment, setIsUploadingAttachment] = useState(false);
    const [uploadProgress, setUploadProgress] = useState(0);
    const [attachmentError, setAttachmentError] = useState<string | null>(null);
    const [mentionSearch, setMentionSearch] = useState<string | null>(null);
    const [showEmojiPopover, setShowEmojiPopover] = useState(false);
    const [activeFormats, setActiveFormats] = useState({
        bold: false, italic: false, strike: false, ul: false, ol: false, quote: false, code: false, codeBlock: false,
    });
    const [mentionSelectedIdx, setMentionSelectedIdx] = useState(0);

    /* ── UI & Profile Drawer state ── */
    const [isChatFullscreen, setIsChatFullscreen] = useState(false);
    const [inspectedPerson, setInspectedPerson] = useState<Person | null>(null);
    const [dmSearch, setDmSearch] = useState(initialUrl.q);
    const [showJump, setShowJump] = useState(false);
    const [channelsCollapsed, setChannelsCollapsed] = useState(false);
    const [dmsCollapsed, setDmsCollapsed] = useState(false);
    const [dmVisibleCount, setDmVisibleCount] = useState(DM_PAGE_SIZE);

    const [showCreateModal, setShowCreateModal] = useState(false);
    const [newChannelName, setNewChannelName] = useState('');
    const [isNewChannelPrivate, setIsNewChannelPrivate] = useState(false);
    const [isCreatingChannel, setIsCreatingChannel] = useState(false);
    const [selectedMembers, setSelectedMembers] = useState<string[]>([]);

    const [showManageMembersModal, setShowManageMembersModal] = useState(false);
    const [memberSearchQuery, setMemberSearchQuery] = useState('');
    const [memberFilterTab, setMemberFilterTab] = useState<'all' | 'in_channel' | 'available'>('all');
    const [updatingMemberId, setUpdatingMemberId] = useState<string | null>(null);

    const [forwardingMsg, setForwardingMsg] = useState<ChatMessage | null>(null);
    const [previewFile, setPreviewFile] = useState<AttachmentItem | null>(null);
    const [activeCodeModal, setActiveCodeModal] = useState<{ code: string; language: string; lineCount: number } | null>(null);

    const [showSnippetModal, setShowSnippetModal] = useState(false);
    const [snippetLanguage, setSnippetLanguage] = useState('html');
    const [snippetCode, setSnippetCode] = useState('');
    const [snippetComment, setSnippetComment] = useState('');

    useEffect(() => {
        if (!isChatFullscreen) return;
        const prevOverflow = document.body.style.overflow;
        document.body.style.overflow = 'hidden';

        const onKeyDown = (e: KeyboardEvent) => {
            if (
                e.key === 'Escape' &&
                !showCreateModal && !showManageMembersModal && !forwardingMsg &&
                !showSnippetModal && !activeCodeModal && !previewFile
            ) {
                setIsChatFullscreen(false);
            }
        };
        window.addEventListener('keydown', onKeyDown);
        return () => {
            document.body.style.overflow = prevOverflow;
            window.removeEventListener('keydown', onKeyDown);
        };
    }, [isChatFullscreen, showCreateModal, showManageMembersModal, forwardingMsg, showSnippetModal, activeCodeModal, previewFile]);

    /* ── Unread state ── */
    const [unreadIds, setUnreadIds] = useState<Set<string>>(new Set());
    const [initialUnreadId, setInitialUnreadId] = useState<string | null>(null);
    const [unreadAboveCount, setUnreadAboveCount] = useState(0);
    const [unreadBelowCount, setUnreadBelowCount] = useState(0);

    /* ── Refs ── */
    const fileInputRef = useRef<HTMLInputElement>(null);
    const feedContainerRef = useRef<HTMLDivElement>(null);
    const editorRef = useRef<HTMLDivElement>(null);
    const mentionRangeRef = useRef<{ node: Text; start: number; end: number } | null>(null);
    const messageElementsRef = useRef(new Map<string, HTMLDivElement>());
    const activeChannelRef = useRef<string>(activeChannel);
    useEffect(() => { activeChannelRef.current = activeChannel; }, [activeChannel]);
    const nearBottomRef = useRef(true);
    const initialScrollPendingRef = useRef(true);
    const prevLastIdRef = useRef<string | null>(null);
    const scrollRafRef = useRef<number | null>(null);
    const lastSendAtRef = useRef(0);
    const dmCreatedRef = useRef<Set<string>>(new Set());
    const syncedCohortsRef = useRef<Set<string>>(new Set());

    /* ── Derived ── */
    const activeCohortName = useMemo(
        () => cohorts.find(c => c.id === effectiveCohortId)?.name || `Cohort #${effectiveCohortId.slice(0, 8).toUpperCase()}`,
        [cohorts, effectiveCohortId]
    );
    const activeChannelData = channels.find(c => c.id === activeChannel);
    const rosterReady = rosterStatus === 'ready';
    const feedReady = feedStatus === 'ready';
    const visibleChannels = useMemo(() => channels.filter(c => !c.isDirect), [channels]);

    const allMentionableUsers = useMemo(() => {
        const seen = new Set<string>();
        const out: Person[] = [];
        [...cohortStaff, ...cohortUsers].forEach(p => {
            if (p.uid === user.uid || seen.has(p.uid)) return;
            seen.add(p.uid);
            out.push(p);
        });
        return out;
    }, [cohortStaff, cohortUsers, user.uid]);

    const personByUid = useMemo(() => {
        const m = new Map<string, Person>();
        allMentionableUsers.forEach(p => m.set(p.uid, p));
        const selfProf = profileCache.get(user.uid);
        m.set(user.uid, {
            uid: user.uid,
            fullName: myName,
            role: user.role || 'learner',
            photoURL: selfProf?.photoURL,
            bio: selfProf?.bio,
            email: selfProf?.email,
        });
        return m;
    }, [allMentionableUsers, user.uid, user.role, myName]);

    const nameByUid = useMemo(() => {
        const m = new Map<string, string>();
        allMentionableUsers.forEach(p => m.set(p.uid, p.fullName));
        return m;
    }, [allMentionableUsers]);

    const photoByUid = useMemo(() => {
        const m = new Map<string, string>();
        personByUid.forEach((p, uid) => { if (p.photoURL) m.set(uid, p.photoURL); });
        return m;
    }, [personByUid]);

    const filteredMentionUsers = useMemo(
        () => (mentionSearch !== null && rosterReady)
            ? allMentionableUsers.filter(u => u.fullName.toLowerCase().includes(mentionSearch.toLowerCase())).slice(0, 8)
            : [],
        [mentionSearch, allMentionableUsers, rosterReady]
    );

    const cohortMemberCount = allMentionableUsers.length + 1;
    const cohortOnlineCount = useMemo(() => {
        const ids = new Set<string>(allMentionableUsers.map(u => u.uid));
        ids.add(user.uid);
        let n = 0;
        onlineUserIds.forEach(id => { if (ids.has(id)) n++; });
        return n;
    }, [onlineUserIds, allMentionableUsers, user.uid]);

    const filteredDmUsers = useMemo(() => {
        const q = dmSearch.trim().toLowerCase();
        return q ? allMentionableUsers.filter(u => u.fullName.toLowerCase().includes(q)) : allMentionableUsers;
    }, [allMentionableUsers, dmSearch]);

    /* ── Read-timestamp helpers ── */
    const readMapKey = `mlab_last_read_${user.uid}`;
    const loadReadMap = (key: string): Record<string, number> => {
        try { return JSON.parse(localStorage.getItem(key) || '{}') || {}; } catch { return {}; }
    };
    const lastReadRef = useRef<Record<string, number> | null>(null);
    if (lastReadRef.current === null) lastReadRef.current = loadReadMap(readMapKey);
    useEffect(() => { lastReadRef.current = loadReadMap(readMapKey); setReadTick(t => t + 1); }, [readMapKey]);
    const persistTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

    const getLastReadTimestamp = useCallback((channelId: string): number => lastReadRef.current?.[channelId] || 0, []);

    const setLastReadTimestamp = useCallback((channelId: string, time: number) => {
        const map = lastReadRef.current!;
        if ((map[channelId] || 0) >= time - 1000) return;
        map[channelId] = time;
        setReadTick(t => t + 1);
        if (persistTimerRef.current) clearTimeout(persistTimerRef.current);
        persistTimerRef.current = setTimeout(() => {
            try { localStorage.setItem(readMapKey, JSON.stringify(map)); } catch { /* ignore */ }
        }, 600);
    }, [readMapKey]);

    useEffect(() => () => { if (persistTimerRef.current) clearTimeout(persistTimerRef.current); }, []);

    const unreadByChannel = useMemo(() => {
        const map = lastReadRef.current || {};
        const counts: Record<string, number> = {};
        unreadStubs.forEach(m => {
            if (m.senderId === user.uid) return;
            if (m.ms > (map[m.channelId] || 0)) counts[m.channelId] = (counts[m.channelId] || 0) + 1;
        });
        return counts;
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [unreadStubs, readTick, user.uid]);

    const scrollToBottom = useCallback((smooth = true) => {
        const el = feedContainerRef.current;
        if (el) el.scrollTo({ top: el.scrollHeight, behavior: smooth ? 'smooth' : 'auto' });
    }, []);

    const getDmChannelId = useCallback((targetUid: string) => {
        const sorted = [user.uid, targetUid].sort();
        return `dm_${sorted[0]}_${sorted[1]}`;
    }, [user.uid]);

    /* ============================================================
       EFFECTS
       ============================================================ */

    useEffect(() => {
        if (!user.uid) return;
        getProfiles([user.uid]).catch(() => { });
        const presenceRef = doc(db, 'presence', user.uid);
        const mark = (isOnline: boolean) => {
            setDoc(presenceRef, {
                isOnline,
                lastActiveAt: serverTimestamp(),
                cohortId: effectiveCohortId || ''
            }, { merge: true }).catch(() => { });
        };
        mark(true);
        const interval = setInterval(() => { if (document.visibilityState === 'visible') mark(true); }, PRESENCE_HEARTBEAT_MS);
        const onVis = () => mark(document.visibilityState === 'visible');
        const onUnload = () => mark(false);
        window.addEventListener('beforeunload', onUnload);
        document.addEventListener('visibilitychange', onVis);
        return () => {
            clearInterval(interval);
            mark(false);
            window.removeEventListener('beforeunload', onUnload);
            document.removeEventListener('visibilitychange', onVis);
        };
    }, [user.uid, effectiveCohortId]);

    useEffect(() => {
        if (!rosterReady) return;
        let cancelled = false;
        const poll = async () => {
            if (document.visibilityState !== 'visible') return;
            try {
                const snap = await timed('presence', getDocs(query(collection(db, 'presence'), where('isOnline', '==', true))), 10000);
                if (cancelled) return;
                const now = Date.now();
                const set = new Set<string>();
                snap.docs.forEach(d => {
                    const la = d.get('lastActiveAt');
                    if (!la || now - toMs(la) < PRESENCE_STALE_MS) set.add(d.id);
                });
                setOnlineUserIds(prev => (sameSet(prev, set) ? prev : set));
            } catch { /* presence is non-critical */ }
        };
        poll();
        const interval = setInterval(poll, PRESENCE_POLL_MS);
        const onVis = () => { if (document.visibilityState === 'visible') poll(); };
        document.addEventListener('visibilitychange', onVis);
        return () => { cancelled = true; clearInterval(interval); document.removeEventListener('visibilitychange', onVis); };
    }, [rosterReady]);

    useEffect(() => {
        if (unreadIds.size === 0 && initialUnreadId !== null) {
            const t = setTimeout(() => setInitialUnreadId(null), 1500);
            return () => clearTimeout(t);
        }
    }, [unreadIds.size, initialUnreadId]);

    useLayoutEffect(() => {
        dlog('reset for cohort', effectiveCohortId);
        const cachedRoster = rosterCache.get(effectiveCohortId);
        const cachedStaff = staffCache.get(effectiveCohortId);

        setActiveChannel(
            urlDmRef.current ? '' : (urlChannelRef.current || (effectiveCohortId ? `${effectiveCohortId}_general` : ''))
        );
        setActiveDmUser(null);
        setInspectedPerson(null);
        setChannels([]);
        setChannelsStatus('loading');
        setCohortUsers(cachedRoster ? cachedRoster.members : []);
        setRosterStatus(cachedRoster ? 'ready' : 'loading');
        setRosterPartial(false);
        setCohortStaff(cachedStaff ? cachedStaff.staff : []);
        setStaffLoaded(!!cachedStaff);
        setUnreadStubs([]);
        setBgEnabled(false);
        setLiveMessages([]);
        setOlderMessages([]);
        setFeedStatus('loading');
        setUnreadIds(new Set());
        setInitialUnreadId(null);
        setUnreadAboveCount(0);
        setUnreadBelowCount(0);
        setReplyingTo(null);
        setDmSearch('');
        setDmVisibleCount(DM_PAGE_SIZE);
        initialScrollPendingRef.current = true;
        prevLastIdRef.current = null;
    }, [effectiveCohortId]);

    useEffect(() => { setDmVisibleCount(DM_PAGE_SIZE); }, [dmSearch]);

    useEffect(() => {
        const t = setTimeout(() => setBgEnabled(true), 4000);
        return () => clearTimeout(t);
    }, [effectiveCohortId]);

    useEffect(() => {
        const t = setTimeout(() => {
            const pendingChannel = urlChannelRef.current;
            const pendingDm = urlDmRef.current;
            writeHubUrlParams({
                cohort: effectiveCohortId,
                channel: pendingChannel
                    || (!pendingDm && !activeDmUser && activeChannel && !activeChannel.startsWith('dm_') ? activeChannel : ''),
                dm: pendingDm || (activeDmUser ? activeDmUser.uid : ''),
                q: dmSearch,
            });
        }, 250);
        return () => clearTimeout(t);
    }, [effectiveCohortId, activeChannel, activeDmUser, dmSearch]);

    const accessibleChannelIdsKey = useMemo(
        () => channels.map(c => c.id).sort().join(','),
        [channels]
    );

    useEffect(() => {
        if (!effectiveCohortId || !bgEnabled || !accessibleChannelIdsKey) {
            setUnreadStubs([]);
            return;
        }
        const channelIds = accessibleChannelIdsKey.split(',').filter(Boolean);
        if (channelIds.length === 0) return;

        let cancelled = false;
        const stubsByChunk = new Map<number, UnreadStub[]>();
        const unsubs: Array<() => void> = [];

        const emitMerged = () => {
            if (cancelled) return;
            const merged: UnreadStub[] = [];
            stubsByChunk.forEach(list => merged.push(...list));
            setUnreadStubs(merged);
        };

        chunk(channelIds, 30).forEach((idsChunk, idx) => {
            const q = query(
                collection(db, 'community_messages'),
                where('cohortId', '==', effectiveCohortId),
                where('channelId', 'in', idsChunk),
                limit(150)
            );
            const unsub = onSnapshot(q, snap => {
                stubsByChunk.set(idx, snap.docs.map(d => ({
                    channelId: d.get('channelId') as string,
                    senderId: d.get('senderId') as string,
                    ms: toMs(d.get('createdAt')),
                })));
                emitMerged();
            }, err => {
                console.warn('[CommunityHub] unread chunk skipped:', err?.message);
            });
            unsubs.push(unsub);
        });

        return () => {
            cancelled = true;
            unsubs.forEach(fn => fn());
        };
    }, [effectiveCohortId, bgEnabled, accessibleChannelIdsKey]);

    // Channels
    useEffect(() => {
        if (!effectiveCohortId) return;
        let cancelled = false;
        setChannelsStatus(prev => (channelsRef.current.length > 0 ? prev : 'loading'));

        const watchdog = setTimeout(() => {
            if (!cancelled) setChannelsStatus(prev => (prev === 'loading' ? 'timeout' : prev));
        }, LOAD_TIMEOUT_MS);

        const publicMap = new Map<string, Channel>();
        const memberMap = new Map<string, Channel>();
        let publicLoaded = false;
        let memberLoaded = false;

        const reconcile = () => {
            if (cancelled || !publicLoaded || !memberLoaded) return;
            const merged = new Map<string, Channel>([...publicMap, ...memberMap]);
            const accessible = Array.from(merged.values()).filter(c =>
                c.isDirect
                    ? !!c.members?.includes(user.uid)
                    : (!c.isPrivate || !!c.members?.includes(user.uid) || isStaff)
            );

            if (!accessible.some(c => c.name.trim().toLowerCase() === 'general')) {
                setDoc(doc(db, 'community_channels', `${effectiveCohortId}_general`), {
                    cohortId: effectiveCohortId, name: 'general', isPrivate: false, isDirect: false, members: [], createdBy: 'system', createdAt: serverTimestamp()
                }, { merge: true }).catch(() => { });

                accessible.unshift({
                    id: `${effectiveCohortId}_general`,
                    name: 'general',
                    isPrivate: false,
                    isDirect: false,
                    members: [],
                    createdBy: 'system',
                });
            }

            clearTimeout(watchdog);
            accessible.sort((a, b) => collator.compare(a.name, b.name));
            const dedupByName = new Map<string, Channel>();
            accessible.forEach(ch => {
                const key = ch.isDirect ? ch.id : ch.name.trim().toLowerCase();
                const prev = dedupByName.get(key);
                if (!prev || ch.id === `${effectiveCohortId}_general`) {
                    dedupByName.set(key, ch);
                }
            });
            const finalChannels = Array.from(dedupByName.values()).sort((a, b) => collator.compare(a.name, b.name));
            setChannels(finalChannels);
            setChannelsStatus('ready');

            const current = activeChannelRef.current;
            if (!accessible.some(c => c.id === current) && !current.startsWith('dm_') && !urlDmRef.current) {
                const general = accessible.find(c => c.name === 'general');
                setActiveChannel(general ? general.id : (accessible[0]?.id || ''));
            }
            urlChannelRef.current = '';
        };

        const onErr = (err: any) => {
            if (cancelled) return;
            clearTimeout(watchdog);
            console.error('[CommunityHub] channels failed:', err?.message);
            setChannelsStatus('error');
        };

        const unsubPublic = onSnapshot(
            query(
                collection(db, 'community_channels'),
                where('cohortId', '==', effectiveCohortId),
                where('isPrivate', '==', false)
            ),
            snap => {
                publicMap.clear();
                snap.docs.forEach(d => publicMap.set(d.id, { id: d.id, ...d.data() } as Channel));
                publicLoaded = true;
                reconcile();
            },
            onErr
        );

        const unsubMember = onSnapshot(
            query(
                collection(db, 'community_channels'),
                where('cohortId', '==', effectiveCohortId),
                where('members', 'array-contains', user.uid)
            ),
            snap => {
                memberMap.clear();
                snap.docs.forEach(d => memberMap.set(d.id, { id: d.id, ...d.data() } as Channel));
                memberLoaded = true;
                reconcile();
            },
            onErr
        );

        return () => {
            cancelled = true;
            clearTimeout(watchdog);
            unsubPublic();
            unsubMember();
        };
    }, [effectiveCohortId, user.uid, isStaff, channelsRetryNonce]);

    // Cohort staff
    useEffect(() => {
        if (!effectiveCohortId) return;
        const cached = staffCache.get(effectiveCohortId);
        if (cached && Date.now() - cached.at < ROSTER_TTL_MS) return;
        let cancelled = false;
        loadStaff(effectiveCohortId)
            .then(staff => {
                if (cancelled) return;
                staffCache.set(effectiveCohortId, { staff, at: Date.now() });
                setCohortStaff(staff);
            })
            .catch(err => console.warn('[CommunityHub] staff fetch failed:', err?.message))
            .finally(() => { if (!cancelled) setStaffLoaded(true); });
        return () => { cancelled = true; };
    }, [effectiveCohortId]);

    // Active channel messages
    useEffect(() => {
        if (!effectiveCohortId || !activeChannel) {
            setLiveMessages([]);
            setOlderMessages([]);
            setHasMoreHistory(false);
            oldestCursorRef.current = null;
            setUnreadIds(new Set());
            setInitialUnreadId(null);
            return;
        }
        let cancelled = false;
        setFeedStatus('loading');
        setLiveMessages([]);
        setOlderMessages([]);
        setHasMoreHistory(false);
        oldestCursorRef.current = null;
        loadingOlderLockRef.current = false;
        scrollRestoreRef.current = null;
        setUnreadIds(new Set());
        setInitialUnreadId(null);
        setUnreadAboveCount(0);
        setUnreadBelowCount(0);
        initialScrollPendingRef.current = true;
        prevLastIdRef.current = null;
        nearBottomRef.current = true;
        setShowJump(false);

        const watchdog = setTimeout(() => {
            if (!cancelled) setFeedStatus(prev => (prev === 'loading' ? 'timeout' : prev));
        }, LOAD_TIMEOUT_MS);

        const q = query(
            collection(db, 'community_messages'),
            where('cohortId', '==', effectiveCohortId),
            where('channelId', '==', activeChannel),
            orderBy('createdAt', 'desc'),
            limit(PAGE_SIZE)
        );

        let firstSnapshot = true;
        const unsub = onSnapshot(q, snapshot => {
            if (cancelled) return;
            clearTimeout(watchdog);
            const lastRead = getLastReadTimestamp(activeChannel);
            const docs = snapshot.docs;
            const chronological = (docs.map(d => ({ id: d.id, ...d.data() })) as ChatMessage[]).reverse();

            if (firstSnapshot) {
                oldestCursorRef.current = docs.length > 0 ? docs[docs.length - 1] : null;
                setHasMoreHistory(docs.length === PAGE_SIZE);
            }

            const unread = new Set<string>();
            let firstUnread: string | null = null;
            chronological.forEach(m => {
                if (m.senderId !== user.uid && getMsgTimeMs(m) > lastRead) {
                    unread.add(m.id);
                    if (!firstUnread) firstUnread = m.id;
                }
            });

            setLiveMessages(chronological);
            setUnreadIds(unread);
            if (firstSnapshot) setInitialUnreadId(firstUnread);
            setFeedStatus('ready');
            if (firstSnapshot) { setBgEnabled(true); firstSnapshot = false; }
        }, err => {
            if (cancelled) return;
            clearTimeout(watchdog);
            console.error('[CommunityHub] messages failed:', err?.message);
            setFeedStatus('error');
        });

        return () => { cancelled = true; clearTimeout(watchdog); unsub(); };
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [effectiveCohortId, activeChannel, feedRetryNonce]);

    const loadOlderMessages = useCallback(async () => {
        if (
            !effectiveCohortId ||
            !activeChannel ||
            !hasMoreHistory ||
            !oldestCursorRef.current ||
            loadingOlderLockRef.current
        ) return;

        loadingOlderLockRef.current = true;
        setIsLoadingOlder(true);

        try {
            const q = query(
                collection(db, 'community_messages'),
                where('cohortId', '==', effectiveCohortId),
                where('channelId', '==', activeChannel),
                orderBy('createdAt', 'desc'),
                startAfter(oldestCursorRef.current),
                limit(PAGE_SIZE)
            );
            const snap = await getDocs(q);
            const docs = snap.docs;

            if (docs.length > 0) {
                oldestCursorRef.current = docs[docs.length - 1];
                const olderBatch = (docs.map(d => ({ id: d.id, ...d.data() })) as ChatMessage[]).reverse();

                const el = feedContainerRef.current;
                if (el) {
                    scrollRestoreRef.current = { prevHeight: el.scrollHeight, prevTop: el.scrollTop };
                }
                setOlderMessages(prev => [...olderBatch, ...prev]);
            }
            setHasMoreHistory(docs.length === PAGE_SIZE);
        } catch (err) {
            console.error('[CommunityHub] failed to load older messages:', err);
        } finally {
            loadingOlderLockRef.current = false;
            setIsLoadingOlder(false);
        }
    }, [effectiveCohortId, activeChannel, hasMoreHistory]);

    useLayoutEffect(() => {
        const pending = scrollRestoreRef.current;
        const el = feedContainerRef.current;
        if (pending && el) {
            const delta = el.scrollHeight - pending.prevHeight;
            el.scrollTop = pending.prevTop + delta;
            scrollRestoreRef.current = null;
        }
    }, [olderMessages]);

    useLayoutEffect(() => {
        if (feedStatus !== 'ready') return;
        const last = messages[messages.length - 1];
        if (initialScrollPendingRef.current) {
            scrollToBottom(false);
            initialScrollPendingRef.current = false;
        } else if (last && last.id !== prevLastIdRef.current && (nearBottomRef.current || last.senderId === user.uid)) {
            scrollToBottom(true);
        }
        prevLastIdRef.current = last?.id ?? null;
    }, [messages, feedStatus, scrollToBottom, user.uid]);

    // Real-time POPIA-safe Roster Listener
    useEffect(() => {
        if (!effectiveCohortId) return;
        let cancelled = false;
        const cached = rosterCache.get(effectiveCohortId);
        if (!cached) setRosterStatus('loading');

        const membersMap = new Map<string, Person>();
        let pendingSources = 4;
        const markSourceDone = () => {
            if (pendingSources > 0) pendingSources -= 1;
        };

        const publishRoster = async () => {
            if (cancelled) return;
            const candidateIds = Array.from(membersMap.keys()).filter(uid => uid !== user.uid);

            if (candidateIds.length > 0) {
                try {
                    const profiles = await getProfiles(candidateIds);
                    if (cancelled) return;
                    candidateIds.forEach(uid => {
                        const existing = membersMap.get(uid)!;
                        const prof = profiles.get(uid);
                        membersMap.set(uid, {
                            ...existing,
                            fullName: safeName(prof?.name || existing.fullName, uid),
                            role: prof?.role || existing.role || 'learner',
                            photoURL: prof?.photoURL || existing.photoURL,
                            bio: prof?.bio || existing.bio,
                            email: prof?.email || existing.email,
                        });
                    });
                } catch { }
            }

            const finalList = Array.from(membersMap.values())
                .filter(p => p.uid !== user.uid)
                .sort((a, b) => collator.compare(a.fullName, b.fullName));

            if (finalList.length > 0 || pendingSources === 0) {
                const at = Date.now();
                rosterCache.set(effectiveCohortId, { members: finalList, at });
                rosterLoadedAtRef.current = at;
                setCohortUsers(finalList);
                setRosterStatus('ready');
                setRosterPartial(false);
            }
        };

        if (user.uid && myName) {
            getDoc(doc(db, 'users', user.uid))
                .then(selfProfileSnap => {
                    if (cancelled) return;
                    const selfData = selfProfileSnap.exists() ? selfProfileSnap.data() : {};
                    const safePhoto = isSafeHttpUrl(selfData?.photoURL) ? selfData.photoURL : null;
                    const safeBio = selfData?.bio ? redactDigits(String(selfData.bio)).slice(0, 280) : '';
                    const linkedLearnerId = String(selfData?.learnerId || selfData?.idNumber || '').trim();
                    const userCohortIds = Array.from(new Set([
                        effectiveCohortId,
                        ...(Array.isArray(selfData?.cohortIds) ? selfData.cohortIds : []),
                        ...(selfData?.cohortId ? [selfData.cohortId] : []),
                        ...cohorts.map(c => c.id),
                    ].filter(Boolean)));

                    const projectionPayload = {
                        displayName: myName,
                        role: user.role || 'learner',
                        cohortIds: userCohortIds,
                        ...(safePhoto ? { photoURL: safePhoto } : {}),
                        ...(safeBio ? { bio: safeBio } : {}),
                        ...(linkedLearnerId ? { learnerId: linkedLearnerId } : {}),
                        updatedAt: serverTimestamp(),
                    };

                    setDoc(doc(db, 'publicProfiles', user.uid), projectionPayload, { merge: true }).catch(() => { });
                    setDoc(doc(db, 'cohort_roster', effectiveCohortId, 'members', user.uid), projectionPayload, { merge: true }).catch(() => { });
                })
                .catch(() => { });
        }

        const unsubRoster = onSnapshot(
            collection(db, 'cohort_roster', effectiveCohortId, 'members'),
            snap => {
                snap.docs.forEach(d => {
                    if (d.id === user.uid) return;
                    const data = d.data();
                    membersMap.set(d.id, {
                        uid: d.id,
                        fullName: safeName(data.displayName || data.fullName || data.name, d.id),
                        role: String(data.role || 'learner'),
                        photoURL: isSafeHttpUrl(data.photoURL) ? data.photoURL : undefined,
                        bio: data.bio ? redactDigits(String(data.bio)) : undefined,
                    });
                });
                markSourceDone();
                publishRoster();
            },
            () => {
                markSourceDone();
                publishRoster();
            }
        );

        const unsubPublicCohort = onSnapshot(
            query(collection(db, 'publicProfiles'), where('cohortIds', 'array-contains', effectiveCohortId)),
            snap => {
                snap.docs.forEach(d => {
                    if (d.id === user.uid) return;
                    const pData = d.data();
                    membersMap.set(d.id, {
                        uid: d.id,
                        fullName: safeName(pData.displayName || pData.fullName, d.id),
                        role: String(pData.role || 'learner'),
                        photoURL: isSafeHttpUrl(pData.photoURL) ? pData.photoURL : undefined,
                        bio: pData.bio ? redactDigits(String(pData.bio)) : undefined,
                    });
                });
                markSourceDone();
                publishRoster();
            },
            () => {
                markSourceDone();
                publishRoster();
            }
        );

        const unsubEnrollments = onSnapshot(
            query(collection(db, 'enrollments'), where('cohortId', '==', effectiveCohortId)),
            async snap => {
                const pendingGovIds: string[] = [];
                const pendingMeta = new Map<string, string>();

                snap.docs.forEach(d => {
                    const eData = d.data();
                    const status = String(eData.status || '').toLowerCase();
                    if (status.includes('drop') || status.includes('withdrawn')) return;

                    const rawAuthUid = String(eData.authUid || '').trim();
                    const rawLearnerId = String(eData.learnerId || '').trim();
                    const storedName = String(eData.fullName || eData.learnerName || eData.name || '').trim();

                    if (rawAuthUid && !looksLikeGovId(rawAuthUid)) {
                        if (rawAuthUid === user.uid) return;
                        membersMap.set(rawAuthUid, {
                            uid: rawAuthUid,
                            fullName: safeName(storedName, rawAuthUid),
                            role: 'learner',
                        });
                    } else if (rawLearnerId && rawLearnerId !== user.uid) {
                        pendingGovIds.push(rawLearnerId);
                        if (storedName) pendingMeta.set(rawLearnerId, storedName);
                    }
                });

                if (pendingGovIds.length > 0) {
                    const pubSnaps = await Promise.all(
                        chunk(Array.from(new Set(pendingGovIds)), 30).map(idChunk =>
                            getDocs(query(collection(db, 'publicProfiles'), where('learnerId', 'in', idChunk))).catch(() => null)
                        )
                    );
                    pubSnaps.forEach(s => s?.docs.forEach(d => {
                        if (d.id === user.uid) return;
                        const pData = d.data();
                        const lId = String(pData.learnerId || '').trim();
                        membersMap.set(d.id, {
                            uid: d.id,
                            fullName: safeName(pData.displayName || pData.fullName || pendingMeta.get(lId), d.id),
                            role: String(pData.role || 'learner'),
                            photoURL: isSafeHttpUrl(pData.photoURL) ? pData.photoURL : undefined,
                            bio: pData.bio ? redactDigits(String(pData.bio)) : undefined,
                        });
                    }));
                }

                markSourceDone();
                publishRoster();
            },
            () => {
                markSourceDone();
                publishRoster();
            }
        );

        const unsubCohort = onSnapshot(
            doc(db, 'cohorts', effectiveCohortId),
            async snap => {
                try {
                    const govIds = new Set<string>();
                    if (snap.exists()) {
                        const cData = snap.data();

                        const rawIds: string[] = Array.isArray(cData.learnerIds) ? cData.learnerIds : [];
                        rawIds.forEach(rawId => {
                            const val = String(rawId || '').trim();
                            if (!val || val === user.uid) return;
                            if (looksLikeGovId(val)) {
                                govIds.add(val);
                            } else if (!membersMap.has(val)) {
                                membersMap.set(val, { uid: val, fullName: safeName('', val), role: 'learner' });
                            }
                        });

                        [
                            { id: cData.facilitatorId, role: 'facilitator' },
                            { id: cData.supportFacilitatorId, role: 'facilitator' },
                            { id: cData.assessorId, role: 'assessor' },
                            { id: cData.moderatorId, role: 'moderator' },
                        ].forEach(({ id, role }) => {
                            const uid = String(id || '').trim();
                            if (!uid || uid === user.uid || membersMap.has(uid)) return;
                            membersMap.set(uid, { uid, fullName: safeName('', uid), role });
                        });
                    }

                    if (govIds.size > 0) {
                        const pubMatches = await Promise.all(
                            chunk(Array.from(govIds), 30).map(idChunk =>
                                getDocs(query(collection(db, 'publicProfiles'), where('learnerId', 'in', idChunk))).catch(() => null)
                            )
                        );
                        let matchedCount = 0;
                        pubMatches.forEach(s => s?.docs.forEach(d => {
                            matchedCount++;
                            if (d.id === user.uid) return;
                            const pData = d.data();
                            membersMap.set(d.id, {
                                uid: d.id,
                                fullName: safeName(pData.displayName || pData.fullName, d.id),
                                role: String(pData.role || 'learner'),
                                photoURL: isSafeHttpUrl(pData.photoURL) ? pData.photoURL : undefined,
                                bio: pData.bio ? redactDigits(String(pData.bio)) : undefined,
                            });
                        }));

                        if (matchedCount < govIds.size && !syncedCohortsRef.current.has(effectiveCohortId)) {
                            syncedCohortsRef.current.add(effectiveCohortId);
                            const syncFn = httpsCallable(getFunctions(), 'syncCohortRoster');
                            syncFn({ cohortId: effectiveCohortId }).catch(() => {
                                syncedCohortsRef.current.delete(effectiveCohortId);
                            });
                        }
                    }
                } finally {
                    markSourceDone();
                    publishRoster();
                }
            },
            () => {
                markSourceDone();
                publishRoster();
            }
        );

        return () => {
            cancelled = true;
            unsubRoster();
            unsubPublicCohort();
            unsubEnrollments();
            unsubCohort();
        };
    }, [effectiveCohortId, user.uid, user.role, myName, isStaff, cohorts, rosterRetryNonce]);

    useEffect(() => {
        const onVis = () => {
            if (document.visibilityState === 'visible' && rosterLoadedAtRef.current && Date.now() - rosterLoadedAtRef.current > ROSTER_TTL_MS) {
                setRosterRetryNonce(n => n + 1);
            }
        };
        document.addEventListener('visibilitychange', onVis);
        return () => document.removeEventListener('visibilitychange', onVis);
    }, []);

    const openDirectMessage = useCallback((target: Person) => {
        urlChannelRef.current = '';
        const dmId = getDmChannelId(target.uid);
        if (!dmCreatedRef.current.has(dmId) && !channelsRef.current.some(c => c.id === dmId)) {
            dmCreatedRef.current.add(dmId);
            setDoc(doc(db, 'community_channels', dmId), {
                cohortId: effectiveCohortId, name: target.fullName, isPrivate: true, isDirect: true,
                members: [user.uid, target.uid], createdBy: user.uid, createdAt: serverTimestamp()
            }, { merge: true }).catch(err => {
                dmCreatedRef.current.delete(dmId);
                console.error('[CommunityHub] failed to establish DM channel:', err);
            });
        }
        setActiveDmUser(target);
        setActiveChannel(dmId);
        setInspectedPerson(target);
        setReplyingTo(null);
    }, [effectiveCohortId, user.uid, getDmChannelId]);

    useEffect(() => {
        const wantUid = urlDmRef.current;
        if (!wantUid || rosterStatus === 'loading' || !staffLoaded) return;
        urlDmRef.current = '';
        const person = rosterStatus === 'ready' ? [...cohortStaff, ...cohortUsers].find(p => p.uid === wantUid) : undefined;
        if (person) {
            openDirectMessage(person);
        } else {
            writeHubUrlParams({ dm: '' });
            setActiveChannel(urlChannelRef.current || `${effectiveCohortId}_general`);
        }
    }, [rosterStatus, staffLoaded, cohortUsers, cohortStaff, openDirectMessage, effectiveCohortId]);

    useEffect(() => {
        const container = feedContainerRef.current;
        if (!container || !activeChannel || messages.length === 0) return;
        const observer = new IntersectionObserver(entries => {
            const batch: string[] = [];
            entries.forEach(e => {
                if (e.isIntersecting) {
                    const id = e.target.getAttribute('data-msg-id');
                    if (id) batch.push(id);
                }
            });
            if (batch.length > 0) {
                setUnreadIds(prev => {
                    const next = new Set(prev);
                    let changed = false;
                    batch.forEach(id => { if (next.delete(id)) changed = true; });
                    return changed ? next : prev;
                });
                setLastReadTimestamp(activeChannel, Date.now());
            }
        }, { root: container, threshold: 0.1 });
        messageElementsRef.current.forEach(el => observer.observe(el));
        return () => observer.disconnect();
    }, [messages, activeChannel, setLastReadTimestamp]);

    const updateUnreadScrollPositions = useCallback(() => {
        const container = feedContainerRef.current;
        if (!container || unreadIds.size === 0) {
            setUnreadAboveCount(0);
            setUnreadBelowCount(0);
            return;
        }
        const rect = container.getBoundingClientRect();
        let above = 0, below = 0;
        unreadIds.forEach(id => {
            const el = messageElementsRef.current.get(id);
            if (!el) return;
            const r = el.getBoundingClientRect();
            if (r.bottom < rect.top + 10) above++;
            else if (r.top > rect.bottom - 10) below++;
        });
        setUnreadAboveCount(above);
        setUnreadBelowCount(below);
    }, [unreadIds]);

    useEffect(() => { updateUnreadScrollPositions(); }, [unreadIds, messages, updateUnreadScrollPositions]);

    const handleFeedScroll = useCallback(() => {
        const el = feedContainerRef.current;
        if (el) {
            const near = el.scrollHeight - el.scrollTop - el.clientHeight < 120;
            nearBottomRef.current = near;
            setShowJump(prev => (prev === !near ? prev : !near));

            if (el.scrollTop < 80 && hasMoreHistory && !loadingOlderLockRef.current) {
                loadOlderMessages();
            }
        }
        if (scrollRafRef.current != null) return;
        scrollRafRef.current = requestAnimationFrame(() => {
            scrollRafRef.current = null;
            updateUnreadScrollPositions();
        });
    }, [updateUnreadScrollPositions, hasMoreHistory, loadOlderMessages]);

    useEffect(() => () => {
        if (scrollRafRef.current != null) cancelAnimationFrame(scrollRafRef.current);
        messageElementsRef.current.clear();
    }, []);

    /* ============================================================
       STABLE CALLBACKS
       ============================================================ */

    const registerEl = useCallback((id: string, el: HTMLDivElement | null) => {
        if (el) messageElementsRef.current.set(id, el);
        else messageElementsRef.current.delete(id);
    }, []);

    const toggleReaction = useCallback(async (messageId: string, emoji: string, hasReacted: boolean) => {
        try {
            await updateDoc(doc(db, 'community_messages', messageId), {
                [`reactions.${emoji}`]: hasReacted ? arrayRemove(user.uid) : arrayUnion(user.uid)
            });
        } catch (err) {
            console.error('[CommunityHub] failed to toggle reaction:', err);
        }
    }, [user.uid]);

    const handleReply = useCallback((msg: ChatMessage) => {
        setReplyingTo(msg);
        editorRef.current?.focus();
    }, []);
    const handleForward = useCallback((msg: ChatMessage) => setForwardingMsg(msg), []);
    const handleDeleteMessage = useCallback(async (messageId: string) => {
        try { await deleteDoc(doc(db, 'community_messages', messageId)); }
        catch (err) { console.error('[CommunityHub] failed to delete message:', err); }
    }, []);
    const handlePreview = useCallback((att: AttachmentItem) => setPreviewFile(att), []);
    const handleOpenCode = useCallback((code: string, language: string, lineCount: number) => {
        setActiveCodeModal({ code, language, lineCount });
    }, []);
    const closeCodeModal = useCallback(() => setActiveCodeModal(null), []);
    const closePreview = useCallback(() => setPreviewFile(null), []);

    const handleInspectProfileByUid = useCallback((uid: string, fallbackName: string, fallbackRole: string) => {
        const existing = personByUid.get(uid);
        if (existing) {
            setInspectedPerson({ ...existing, cohortName: activeCohortName });
            return;
        }
        setInspectedPerson({
            uid,
            fullName: safeName(fallbackName, uid),
            role: fallbackRole || 'learner',
            cohortName: activeCohortName,
        });
        getProfiles([uid]).then(map => {
            const prof = map.get(uid);
            if (prof) {
                setInspectedPerson(prev => (prev && prev.uid === uid ? {
                    ...prev,
                    fullName: safeName(prof.name || prev.fullName, uid),
                    role: prof.role || prev.role,
                    photoURL: prof.photoURL,
                    bio: prof.bio,
                    email: prof.email,
                } : prev));
            }
        }).catch(() => { });
    }, [personByUid, activeCohortName]);

    const handleInspectPerson = useCallback((p: Person) => {
        setInspectedPerson({ ...p, cohortName: activeCohortName });
    }, [activeCohortName]);

    const handleCohortSelect = useCallback((next: string) => {
        if (!next || next === effectiveCohortId) return;
        urlCohortRef.current = '';
        setLocalCohortId(next);
        urlChannelRef.current = '';
        urlDmRef.current = '';
        try { onCohortChange?.(next); } catch (err) { console.error('[CommunityHub] onCohortChange threw:', err); }
    }, [effectiveCohortId, onCohortChange]);

    /* ============================================================
       ACTIONS
       ============================================================ */

    const scrollToFirstUnread = () => {
        const target = initialUnreadId || Array.from(unreadIds)[0];
        if (target) messageElementsRef.current.get(target)?.scrollIntoView({ behavior: 'smooth', block: 'center' });
    };

    const openChannel = (id: string) => {
        urlDmRef.current = '';
        setActiveDmUser(null);
        setActiveChannel(id);
        setReplyingTo(null);
    };

    const executeForward = async (destinationChannelId: string) => {
        if (!forwardingMsg) return;
        try {
            await addDoc(collection(db, 'community_messages'), {
                cohortId: effectiveCohortId,
                channelId: destinationChannelId,
                text: forwardingMsg.text,
                senderId: user.uid,
                senderName: myName,
                senderRole: user.role || 'learner',
                createdAt: serverTimestamp(),
                attachments: forwardingMsg.attachments || [],
                mentions: [],
                forwardedFrom: {
                    channelName: activeDmUser ? 'a direct message' : (activeChannelData?.name || 'chat'),
                    originalSender: safeName(forwardingMsg.senderName, forwardingMsg.senderId)
                }
            });
        } catch (err) {
            console.error('[CommunityHub] failed to forward message:', err);
        } finally {
            setForwardingMsg(null);
        }
    };

    const toggleMember = async (memberId: string, isCurrentlyMember: boolean) => {
        if (!activeChannel) return;
        setUpdatingMemberId(memberId);
        try {
            await updateDoc(doc(db, 'community_channels', activeChannel), {
                members: isCurrentlyMember ? arrayRemove(memberId) : arrayUnion(memberId)
            });
        } catch (err) {
            console.error('[CommunityHub] failed to update members:', err);
        } finally {
            setUpdatingMemberId(null);
        }
    };

    const handleFileSelect = (e: React.ChangeEvent<HTMLInputElement>) => {
        const file = e.target.files?.[0];
        setAttachmentError(null);
        if (!file) return;
        const ext = (file.name.split('.').pop() || '').toLowerCase();
        if (BLOCKED_EXTENSIONS.has(ext)) {
            setAttachmentError(`.${ext} files can’t be shared here.`);
            if (fileInputRef.current) fileInputRef.current.value = '';
            return;
        }
        if (file.size > MAX_ATTACHMENT_SIZE_BYTES) {
            setAttachmentError(`File size exceeds 10MB limit (${formatBytes(file.size)})`);
            if (fileInputRef.current) fileInputRef.current.value = '';
            return;
        }
        setStagedAttachment(file);
    };

    /* ── WYSIWYG composer ── */
    const isSelectionInTag = (tagName: string): boolean => {
        const sel = window.getSelection();
        if (!sel || sel.rangeCount === 0) return false;
        let node: Node | null = sel.anchorNode;
        while (node && node !== editorRef.current) {
            if (node.nodeType === Node.ELEMENT_NODE && (node as HTMLElement).tagName.toLowerCase() === tagName) return true;
            node = node.parentNode;
        }
        return false;
    };

    const updateActiveFormats = useCallback(() => {
        const next = {
            bold: document.queryCommandState('bold'),
            italic: document.queryCommandState('italic'),
            strike: document.queryCommandState('strikeThrough'),
            ul: document.queryCommandState('insertUnorderedList'),
            ol: document.queryCommandState('insertOrderedList'),
            quote: isSelectionInTag('blockquote'),
            code: isSelectionInTag('code'),
            codeBlock: isSelectionInTag('pre'),
        };
        setActiveFormats(prev =>
            prev.bold === next.bold && prev.italic === next.italic && prev.strike === next.strike &&
                prev.ul === next.ul && prev.ol === next.ol && prev.quote === next.quote &&
                prev.code === next.code && prev.codeBlock === next.codeBlock
                ? prev : next
        );
    }, []);

    const draftUrlTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
    useEffect(() => () => { if (draftUrlTimerRef.current) clearTimeout(draftUrlTimerRef.current); }, []);

    const syncEditorState = useCallback(() => {
        const el = editorRef.current;
        if (!el) return;
        if (el.innerHTML === '<br>') el.innerHTML = '';
        const rawText = el.textContent || '';
        setHasDraft(!!rawText.trim());
        updateActiveFormats();

        if (draftUrlTimerRef.current) clearTimeout(draftUrlTimerRef.current);
        draftUrlTimerRef.current = setTimeout(() => {
            const md = editorRef.current ? htmlToMarkdown(editorRef.current) : rawText;
            const found = extractUrls(md).find(u => !dismissedPreviewUrls.has(u)) || null;
            setDraftPreviewUrl(found);
        }, 350);

        const sel = window.getSelection();
        if (sel && sel.rangeCount > 0 && sel.isCollapsed) {
            const range = sel.getRangeAt(0);
            if (range.startContainer.nodeType === Node.TEXT_NODE) {
                const textNode = range.startContainer as Text;
                const beforeCaret = (textNode.textContent || '').slice(0, range.startOffset);
                const match = beforeCaret.match(/@([a-zA-Z0-9_\s]*)$/);
                if (match) {
                    setMentionSearch(match[1]);
                    mentionRangeRef.current = { node: textNode, start: range.startOffset - match[0].length, end: range.startOffset };
                    setMentionSelectedIdx(0);
                    return;
                }
            }
        }
        setMentionSearch(null);
        mentionRangeRef.current = null;
    }, [updateActiveFormats, dismissedPreviewUrls]);

    const unwrapPre = (preEl: HTMLElement) => {
        const parent = preEl.parentNode;
        if (!parent) return;
        const text = (preEl.innerText || preEl.textContent || '').replace(/\u00A0/g, ' ').replace(/\n+$/, '');
        const lines = text.length ? text.split('\n') : [''];
        const frag = document.createDocumentFragment();
        const inserted: HTMLElement[] = [];
        lines.forEach(line => {
            const d = document.createElement('div');
            if (line) d.textContent = line;
            else d.appendChild(document.createElement('br'));
            frag.appendChild(d);
            inserted.push(d);
        });
        parent.replaceChild(frag, preEl);
        const sel = window.getSelection();
        if (sel && inserted.length) {
            const r = document.createRange();
            r.setStartBefore(inserted[0]);
            r.setEndAfter(inserted[inserted.length - 1]);
            sel.removeAllRanges();
            sel.addRange(r);
        }
    };

    const applyFormatting = (format: 'bold' | 'italic' | 'strike' | 'ul' | 'ol' | 'quote' | 'link' | 'clear' | 'code') => {
        const el = editorRef.current;
        if (!el || !feedReady) return;
        el.focus();

        if (format === 'bold' || format === 'italic') {
            document.execCommand(format, false);
            syncEditorState();
            return;
        }
        if (format === 'strike') { document.execCommand('strikeThrough', false); syncEditorState(); return; }
        if (format === 'ul') { document.execCommand('insertUnorderedList', false); syncEditorState(); return; }
        if (format === 'ol') { document.execCommand('insertOrderedList', false); syncEditorState(); return; }
        if (format === 'quote') {
            document.execCommand('formatBlock', false, isSelectionInTag('blockquote') ? 'div' : 'blockquote');
            syncEditorState();
            return;
        }
        if (format === 'link') {
            const url = window.prompt('Enter link URL (https://...):', 'https://');
            if (url && isSafeHttpUrl(url.trim())) {
                const sel = window.getSelection();
                if (sel && sel.isCollapsed) {
                    document.execCommand('insertHTML', false, `<a href="${url.trim()}">${url.trim()}</a>`);
                } else {
                    document.execCommand('createLink', false, url.trim());
                }
                syncEditorState();
            }
            return;
        }
        if (format === 'clear') {
            document.execCommand('removeFormat', false);
            document.execCommand('formatBlock', false, 'div');
            syncEditorState();
            return;
        }

        const sel = window.getSelection();
        if (!sel || sel.rangeCount === 0) return;
        const range = sel.getRangeAt(0);

        let blockAncestor: Node | null = range.commonAncestorContainer;
        while (blockAncestor && blockAncestor !== el) {
            if (blockAncestor.nodeType === Node.ELEMENT_NODE && (blockAncestor as HTMLElement).tagName.toLowerCase() === 'pre') {
                unwrapPre(blockAncestor as HTMLElement);
                syncEditorState();
                return;
            }
            blockAncestor = blockAncestor.parentNode;
        }

        if (range.toString().includes('\n')) {
            const preEl = document.createElement('pre');
            preEl.appendChild(range.extractContents());
            range.insertNode(preEl);
            const raw = (preEl.innerText || preEl.textContent || '').replace(/\u00A0/g, ' ');
            preEl.textContent = raw.replace(/\n+$/, '') || 'code';
            const newRange = document.createRange();
            newRange.selectNodeContents(preEl);
            sel.removeAllRanges();
            sel.addRange(newRange);
            syncEditorState();
            return;
        }

        let ancestor: Node | null = range.commonAncestorContainer;
        while (ancestor && ancestor !== el) {
            if (ancestor.nodeType === Node.ELEMENT_NODE && (ancestor as HTMLElement).tagName.toLowerCase() === 'code') {
                const parent = ancestor.parentNode;
                if (parent) {
                    const textNode = document.createTextNode(ancestor.textContent || '');
                    parent.replaceChild(textNode, ancestor);
                    const newRange = document.createRange();
                    newRange.selectNodeContents(textNode);
                    sel.removeAllRanges();
                    sel.addRange(newRange);
                }
                syncEditorState();
                return;
            }
            ancestor = ancestor.parentNode;
        }

        const codeEl = document.createElement('code');
        const selectedText = range.toString();
        codeEl.textContent = selectedText || 'code';
        range.deleteContents();
        range.insertNode(codeEl);

        const newRange = document.createRange();
        if (selectedText) { newRange.setStartAfter(codeEl); newRange.collapse(true); }
        else newRange.selectNodeContents(codeEl);
        sel.removeAllRanges();
        sel.addRange(newRange);
        syncEditorState();
    };

    const insertMention = (person: { uid: string; fullName: string }) => {
        const info = mentionRangeRef.current;
        if (!info) return;
        const range = document.createRange();
        range.setStart(info.node, info.start);
        range.setEnd(info.node, info.end);
        range.deleteContents();

        const mentionNode = document.createTextNode(`@${person.fullName} `);
        range.insertNode(mentionNode);

        const sel = window.getSelection();
        if (sel) {
            const after = document.createRange();
            after.setStartAfter(mentionNode);
            after.collapse(true);
            sel.removeAllRanges();
            sel.addRange(after);
        }

        setMentionSearch(null);
        mentionRangeRef.current = null;
        editorRef.current?.focus();
        syncEditorState();
    };

    const handleEditorPaste = (e: React.ClipboardEvent<HTMLDivElement>) => {
        e.preventDefault();
        const text = e.clipboardData.getData('text/plain');
        document.execCommand('insertText', false, text);
        syncEditorState();
    };

    const handleSendMessage = async (e?: React.FormEvent) => {
        e?.preventDefault();
        const text = editorRef.current ? htmlToMarkdown(editorRef.current).trim() : '';
        if ((!text && !stagedAttachment) || !effectiveCohortId || !user.uid || !activeChannel || isSending) return;

        if (text.length > MAX_MESSAGE_LENGTH) {
            setAttachmentError(`Message is too long (${text.length}/${MAX_MESSAGE_LENGTH} characters).`);
            return;
        }
        const now = Date.now();
        if (now - lastSendAtRef.current < MIN_SEND_INTERVAL_MS) return;
        lastSendAtRef.current = now;

        setAttachmentError(null);
        setIsSending(true);
        try {
            const uploaded: AttachmentItem[] = [];
            if (stagedAttachment) {
                setIsUploadingAttachment(true);
                const fileRef = ref(storage, `community_attachments/${effectiveCohortId}/${activeChannel}/${Date.now()}_${sanitizeFileName(stagedAttachment.name)}`);
                const task = uploadBytesResumable(fileRef, stagedAttachment);
                const url = await new Promise<string>((resolve, reject) => {
                    task.on('state_changed',
                        snap => setUploadProgress(Math.round((snap.bytesTransferred / snap.totalBytes) * 100)),
                        err => reject(err),
                        async () => resolve(await getDownloadURL(task.snapshot.ref))
                    );
                });
                uploaded.push({ name: stagedAttachment.name, url, size: stagedAttachment.size, type: stagedAttachment.type });
            }

            const mentions = allMentionableUsers.filter(u => text.includes(`@${u.fullName}`)).map(u => u.uid);

            await addDoc(collection(db, 'community_messages'), {
                cohortId: effectiveCohortId,
                channelId: activeChannel,
                text,
                senderId: user.uid,
                senderName: myName,
                senderRole: user.role || 'learner',
                createdAt: serverTimestamp(),
                attachments: uploaded,
                mentions,
                replyTo: replyingTo ? {
                    id: replyingTo.id,
                    senderName: safeName(replyingTo.senderName, replyingTo.senderId),
                    text: redactDigits(replyingTo.text).slice(0, 100)
                } : null
            });

            if (editorRef.current) editorRef.current.innerHTML = '';
            setHasDraft(false);
            setDraftPreviewUrl(null);
            setDismissedPreviewUrls(new Set());
            setActiveFormats({ bold: false, italic: false, strike: false, ul: false, ol: false, quote: false, code: false, codeBlock: false });
            setReplyingTo(null);
            setStagedAttachment(null);
            setUploadProgress(0);
            if (fileInputRef.current) fileInputRef.current.value = '';

            const unique = Array.from(new Set(mentions)).filter(uid => uid !== user.uid);
            if (unique.length > 0) {
                const label = activeDmUser ? 'a direct message' : `#${activeChannelData?.name || 'channel'}`;
                const snippet = redactDigits(text);
                Promise.all(unique.map(uid =>
                    addDoc(collection(db, 'notifications'), {
                        userId: uid,
                        recipientId: uid,
                        title: `${myName} mentioned you`,
                        message: `${myName} mentioned you in ${label}: "${snippet.slice(0, 90)}${snippet.length > 90 ? '...' : ''}"`,
                        type: 'community_mention',
                        channelId: activeChannel,
                        cohortId: effectiveCohortId,
                        read: false,
                        senderId: user.uid,
                        senderName: myName,
                        createdAt: serverTimestamp()
                    })
                )).catch(err => console.warn('[CommunityHub] mention notification failed:', err?.message));
            }
        } catch (err) {
            console.error('[CommunityHub] send failed:', err);
            setAttachmentError('Message failed to send. Please try again.');
        } finally {
            setIsUploadingAttachment(false);
            setIsSending(false);
        }
    };

    const handleEditorKeyDown = (e: React.KeyboardEvent<HTMLDivElement>) => {
        if (mentionSearch !== null && filteredMentionUsers.length > 0) {
            if (e.key === 'ArrowDown') { e.preventDefault(); setMentionSelectedIdx(p => (p + 1) % filteredMentionUsers.length); return; }
            if (e.key === 'ArrowUp') { e.preventDefault(); setMentionSelectedIdx(p => (p - 1 + filteredMentionUsers.length) % filteredMentionUsers.length); return; }
            if (e.key === 'Enter' || e.key === 'Tab') { e.preventDefault(); insertMention(filteredMentionUsers[mentionSelectedIdx]); return; }
            if (e.key === 'Escape') { e.preventDefault(); setMentionSearch(null); return; }
        }
        if ((e.ctrlKey || e.metaKey) && !e.shiftKey && !e.altKey) {
            const k = e.key.toLowerCase();
            if (k === 'b') { e.preventDefault(); applyFormatting('bold'); return; }
            if (k === 'i') { e.preventDefault(); applyFormatting('italic'); return; }
            if (k === 'e') { e.preventDefault(); applyFormatting('code'); return; }
        }
        if (e.key === 'Enter' && !e.shiftKey && isSelectionInTag('pre')) {
            e.preventDefault();
            if (!document.execCommand('insertLineBreak')) document.execCommand('insertHTML', false, '<br>');
            syncEditorState();
            return;
        }
        if (e.key === 'Enter' && !e.shiftKey && (isSelectionInTag('li') || isSelectionInTag('blockquote'))) {
            setTimeout(syncEditorState, 0);
            return;
        }
        if (e.key === 'Enter' && !e.shiftKey) {
            e.preventDefault();
            handleSendMessage();
        }
    };

    const handleCreateChannel = async (e: React.FormEvent) => {
        e.preventDefault();
        const name = newChannelName.trim().toLowerCase().replace(/[^a-z0-9\s-]/g, '').replace(/\s+/g, '-');
        if (!name || !effectiveCohortId) return;
        setIsCreatingChannel(true);
        try {
            const docRef = await addDoc(collection(db, 'community_channels'), {
                cohortId: effectiveCohortId,
                name,
                isPrivate: isNewChannelPrivate,
                isDirect: false,
                members: isNewChannelPrivate ? Array.from(new Set([user.uid, ...selectedMembers])) : [],
                createdBy: user.uid,
                createdAt: serverTimestamp()
            });
            setShowCreateModal(false);
            setNewChannelName('');
            setIsNewChannelPrivate(false);
            setSelectedMembers([]);
            openChannel(docRef.id);
        } catch (err) {
            console.error('[CommunityHub] failed to create channel:', err);
        } finally {
            setIsCreatingChannel(false);
        }
    };

    const handleSendSnippet = async (e: React.FormEvent) => {
        e.preventDefault();
        const code = snippetCode.trim();
        if (!code || !effectiveCohortId || !user.uid || !activeChannel) return;
        if (code.length > MAX_MESSAGE_LENGTH * 4) { setAttachmentError('Snippet is too large.'); return; }
        setIsSending(true);
        try {
            const fenced = `\`\`\`${snippetLanguage}\n${code}\n\`\`\``;
            await addDoc(collection(db, 'community_messages'), {
                cohortId: effectiveCohortId,
                channelId: activeChannel,
                text: snippetComment.trim() ? `${snippetComment.trim()}\n\n${fenced}` : fenced,
                senderId: user.uid,
                senderName: myName,
                senderRole: user.role || 'learner',
                createdAt: serverTimestamp(),
                attachments: [],
                mentions: []
            });
            setShowSnippetModal(false);
            setSnippetCode('');
            setSnippetComment('');
        } catch (err) {
            console.error('[CommunityHub] failed to send snippet:', err);
        } finally {
            setIsSending(false);
        }
    };

    /* ============================================================
       RENDER DERIVATIONS
       ============================================================ */

    const activeTitle = activeDmUser
        ? activeDmUser.fullName
        : (activeChannelData?.name || (activeChannel.endsWith('_general') ? 'general' : ''));
    const canManageMembers = !!activeChannelData && activeChannelData.isPrivate && !activeChannelData.isDirect &&
        (isStaff || activeChannelData.createdBy === user.uid);

    const retryFeed = () => setFeedRetryNonce(n => n + 1);

    const memberList = useMemo(() => {
        const inChannel = new Set(activeChannelData?.members || []);
        const q = memberSearchQuery.trim().toLowerCase();
        return allMentionableUsers
            .filter(u => !q || u.fullName.toLowerCase().includes(q))
            .filter(u => memberFilterTab === 'all' ? true : memberFilterTab === 'in_channel' ? inChannel.has(u.uid) : !inChannel.has(u.uid));
    }, [allMentionableUsers, activeChannelData, memberSearchQuery, memberFilterTab]);
    const staffDmUsers = useMemo(
        () => filteredDmUsers.filter(u => getPenRoleKey(u.role) !== 'learner'),
        [filteredDmUsers]
    );
    const learnerDmUsers = useMemo(
        () => filteredDmUsers.filter(u => getPenRoleKey(u.role) === 'learner'),
        [filteredDmUsers]
    );
    const visibleLearnerDmUsers = learnerDmUsers.slice(0, dmVisibleCount);

    const feedItems = useMemo(() => {
        const out: Array<{ msg: ChatMessage; grouped: boolean; dateLabel: string | null }> = [];
        let prev: ChatMessage | null = null;
        let prevDay = '';
        messages.forEach(m => {
            const ms = getMsgTimeMs(m);
            const dayKey = new Date(ms).toDateString();
            const dateLabel = dayKey !== prevDay ? formatDayLabel(ms) : null;
            const grouped = !!prev && !dateLabel && prev.senderId === m.senderId &&
                ms - getMsgTimeMs(prev) < GROUP_WINDOW_MS && !m.replyTo && !m.forwardedFrom;
            out.push({ msg: m, grouped, dateLabel });
            prev = m;
            prevDay = dayKey;
        });
        return out;
    }, [messages]);

    const headerSub = activeDmUser
        ? (onlineUserIds.has(activeDmUser.uid) ? 'Active now' : 'Offline')
        : activeChannelData?.isPrivate
            ? `Private · ${activeChannelData.members?.length || 0} member${(activeChannelData.members?.length || 0) === 1 ? '' : 's'}`
            : `Everyone in ${activeCohortName}`;

    const drawerPerson = inspectedPerson || activeDmUser || personByUid.get(user.uid) || {
        uid: user.uid, fullName: myName, role: user.role || 'learner', cohortName: activeCohortName,
    };

    const toolbarGroups: Array<Array<{ key: 'bold' | 'italic' | 'strike' | 'link' | 'ul' | 'ol' | 'quote' | 'code' | 'clear'; title: string; icon: React.ReactNode; on: boolean }>> = [
        [
            { key: 'bold', title: 'Bold (Ctrl+B)', icon: <Bold size={14} />, on: activeFormats.bold },
            { key: 'italic', title: 'Italic (Ctrl+I)', icon: <Italic size={14} />, on: activeFormats.italic },
            { key: 'strike', title: 'Strikethrough', icon: <Strikethrough size={14} />, on: activeFormats.strike },
            { key: 'link', title: 'Insert link', icon: <Link2 size={14} />, on: false },
        ],
        [
            { key: 'ul', title: 'Bulleted list', icon: <List size={14} />, on: activeFormats.ul },
            { key: 'ol', title: 'Numbered list', icon: <ListOrdered size={14} />, on: activeFormats.ol },
            { key: 'quote', title: 'Blockquote', icon: <Quote size={14} />, on: activeFormats.quote },
            { key: 'code', title: 'Inline code / code block (Ctrl+E)', icon: <Code size={14} />, on: activeFormats.code || activeFormats.codeBlock },
            { key: 'clear', title: 'Clear formatting', icon: <RemoveFormatting size={14} />, on: false },
        ],
    ];

    /* ============================================================
       RENDER
       ============================================================ */

    const hubContent = (
        <div className={`mlab-hub-root ${isChatFullscreen ? 'is-full' : ''}`}>

            {/* ── LAYER 1 · HERO ── */}
            {!isChatFullscreen && (
                <header className="ch-hero">
                    <div className="ch-hero__left">
                        <div className="ch-hero__icon"><Users size={26} /></div>
                        <div>
                            <span className="ch-hero__eyebrow">Cohort Collaboration · Real-Time Workspace</span>
                            <h2 className="ch-hero__title">Community Hub</h2>
                            <p className="ch-hero__sub">Chat, share code and collaborate with everyone in {activeCohortName}.</p>
                        </div>
                    </div>
                    <div className="ch-hero__right">
                        {cohorts.length > 0 && <CohortSelect cohorts={cohorts} value={effectiveCohortId} onChange={handleCohortSelect} />}
                        <div className="ch-hero__pills">
                            <span className="ch-pill">
                                <Users size={12} /> {rosterReady ? `${cohortMemberCount} members` : <KpiSkeleton width="70px" />}
                            </span>
                            <span className="ch-pill is-ok">
                                <i className="ch-dot" /> {rosterReady ? `${cohortOnlineCount} online` : <KpiSkeleton width="60px" />}
                            </span>
                            <span className="ch-pill">
                                <Hash size={12} /> {channelsStatus === 'ready' ? `${visibleChannels.length} channels` : <KpiSkeleton width="60px" />}
                            </span>
                        </div>
                    </div>
                </header>
            )}

            {/* ── FULL-SCREEN WORKSPACE BAR ── */}
            {isChatFullscreen && (
                <div className="lfm-header hub-bar" style={{ flexWrap: 'wrap' }}>
                    <h2 className="lfm-header__title"><Users size={18} /> Community Hub</h2>
                    <span className="hub-chip" style={{ border: 'none', background: 'transparent', padding: 0, textTransform: 'none', letterSpacing: 0, fontFamily: 'var(--font-body)', fontWeight: 400, color: 'rgba(255,255,255,0.8)' }}>
                        {rosterReady ? <>{cohortMemberCount} Members</> : <KpiSkeleton width="80px" />}
                        <span>•</span>
                        <span style={{ width: 7, height: 7, borderRadius: '50%', background: 'var(--mlab-green)', display: 'inline-block' }} />
                        <strong style={{ color: '#fff' }}>{rosterReady ? `${cohortOnlineCount} Online` : '…'}</strong>
                    </span>
                    <div className="hub-bar-actions" style={{ marginLeft: 'auto' }}>
                        {cohorts.length > 0 && <CohortSelect cohorts={cohorts} value={effectiveCohortId} onChange={handleCohortSelect} />}
                        <button type="button" className="lfm-btn lfm-btn--green lfm-btn--sm" onClick={() => setIsChatFullscreen(false)} title="Exit full screen (Esc)">
                            <Minimize2 size={13} /> Exit Full Screen
                        </button>
                    </div>
                </div>
            )}

            {/* ── LAYER 2 · 3-COLUMN WORKSPACE (floats over the hero edge) ── */}
            <div className="ch-workspace">

                {/* ── COLUMN 1: SIDEBAR ── */}
                <aside className="ch-side">
                    <div style={{ padding: '1rem 0.85rem 0.5rem' }}>
                        <div className="lfm-section-hdr" style={{ justifyContent: 'space-between' }}>
                            <button type="button" className={`hub-collapse ${channelsCollapsed ? 'collapsed' : ''}`} onClick={() => setChannelsCollapsed(v => !v)} aria-expanded={!channelsCollapsed}><ChevronDown size={12} className="hub-chev" /><Hash size={13} /> Channels</button>
                            <button type="button" className="hub-add-btn" onClick={() => setShowCreateModal(true)} title="Create channel" aria-label="Create channel">
                                <Plus size={14} color="var(--mlab-blue)" strokeWidth={2.75} />
                            </button>
                        </div>
                        <div style={{ maxHeight: 200, overflowY: 'auto', display: channelsCollapsed ? 'none' : undefined }}>
                            <LoadGate
                                status={channelsStatus}
                                onRetry={() => setChannelsRetryNonce(n => n + 1)}
                                errorLabel="channels"
                                skeleton={<>{[0, 1, 2].map(i => <ChannelSkeletonItem key={i} />)}</>}
                            >
                                {visibleChannels.map(c => {
                                    const active = c.id === activeChannel && !activeDmUser;
                                    const unread = unreadByChannel[c.id] || 0;
                                    return (
                                        <button key={c.id} type="button" onClick={() => openChannel(c.id)} aria-current={active ? 'true' : undefined}
                                            className={`hub-nav-item ${active ? 'active' : ''} ${unread ? 'unread' : ''}`}>
                                            {c.isPrivate ? <Lock size={14} /> : <Hash size={14} />}
                                            <span className="hub-nav-label">{c.name}</span>
                                            {unread > 0 && !active && <span className="hub-badge">{unread > 99 ? '99+' : unread}</span>}
                                        </button>
                                    );
                                })}
                            </LoadGate>
                        </div>
                    </div>

                    <div style={{ padding: '0.5rem 0.85rem 0', display: 'flex', flexDirection: 'column', flex: 1, minHeight: 0 }}>
                        <div className="lfm-section-hdr"><button type="button" className={`hub-collapse ${dmsCollapsed ? 'collapsed' : ''}`} onClick={() => setDmsCollapsed(v => !v)} aria-expanded={!dmsCollapsed}><ChevronDown size={12} className="hub-chev" /><MessageSquare size={13} /> Direct Messages</button></div>
                        {rosterReady && !dmsCollapsed && (
                            <div className="hub-search">
                                <Search size={13} />
                                <input className="lfm-input mlab-hub-input" aria-label="Search members" value={dmSearch} maxLength={60} onChange={e => setDmSearch(e.target.value)} placeholder="Search members…" />
                            </div>
                        )}
                        {rosterReady && rosterPartial && !dmsCollapsed && (
                            <button type="button" className="lfm-btn lfm-btn--ghost lfm-btn--sm lfm-btn--block" onClick={() => setRosterRetryNonce(n => n + 1)} style={{ marginBottom: 8 }}>
                                <RefreshCw size={12} /> Some names still loading — retry
                            </button>
                        )}
                        <div style={{ flex: 1, overflowY: 'auto', paddingBottom: 12, display: dmsCollapsed ? 'none' : undefined }}>
                            <LoadGate
                                status={rosterStatus}
                                onRetry={() => setRosterRetryNonce(n => n + 1)}
                                errorLabel="the member list"
                                skeleton={<>{Array.from({ length: 8 }).map((_, i) => <DmSkeletonItem key={i} />)}</>}
                            >
                                {filteredDmUsers.length === 0 ? (
                                    <p style={{ fontSize: '0.78rem', color: 'var(--mlab-grey)', padding: 8 }}>No members found.</p>
                                ) : (
                                    <>
                                        {staffDmUsers.length > 0 && (
                                            <>
                                                <div className="hub-sub-divider">Cohort Team ({staffDmUsers.length})</div>
                                                {staffDmUsers.map(u => {
                                                    const dmId = getDmChannelId(u.uid);
                                                    return (
                                                        <DmRow
                                                            key={u.uid}
                                                            person={u}
                                                            dmId={dmId}
                                                            active={activeChannel === dmId}
                                                            online={onlineUserIds.has(u.uid)}
                                                            unread={unreadByChannel[dmId] || 0}
                                                            onOpen={openDirectMessage}
                                                            onInspect={handleInspectPerson}
                                                        />
                                                    );
                                                })}
                                            </>
                                        )}

                                        {learnerDmUsers.length > 0 && (
                                            <>
                                                <div className="hub-sub-divider">Peers ({learnerDmUsers.length})</div>
                                                {visibleLearnerDmUsers.map(u => {
                                                    const dmId = getDmChannelId(u.uid);
                                                    return (
                                                        <DmRow
                                                            key={u.uid}
                                                            person={u}
                                                            dmId={dmId}
                                                            active={activeChannel === dmId}
                                                            online={onlineUserIds.has(u.uid)}
                                                            unread={unreadByChannel[dmId] || 0}
                                                            onOpen={openDirectMessage}
                                                            onInspect={handleInspectPerson}
                                                        />
                                                    );
                                                })}
                                            </>
                                        )}

                                        {learnerDmUsers.length > dmVisibleCount && (
                                            <button type="button" className="lfm-btn lfm-btn--ghost lfm-btn--sm lfm-btn--block" onClick={() => setDmVisibleCount(c => c + DM_PAGE_SIZE)} style={{ marginTop: 6 }}>
                                                Show more ({learnerDmUsers.length - dmVisibleCount} remaining)
                                            </button>
                                        )}
                                    </>
                                )}
                            </LoadGate>
                        </div>
                    </div>
                </aside>

                {/* ── COLUMN 2: CHAT ── */}
                <section className="ch-main">
                    <div className="lfm-header hub-bar">
                        <h2 className="lfm-header__title">
                            {!activeTitle ? (
                                <SkeletonBlock width="140px" height="16px" />
                            ) : (
                                <>
                                    {activeDmUser ? <MessageSquare size={16} /> : activeChannelData?.isPrivate ? <Lock size={16} /> : <Hash size={16} />}
                                    <span style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{activeTitle}</span>
                                    <span className="hub-bar-sub">{headerSub}</span>
                                </>
                            )}
                        </h2>
                        <div className="hub-bar-actions">
                            {canManageMembers && rosterReady && (
                                <button type="button" className="lfm-btn lfm-btn--ghost lfm-btn--sm" onClick={() => setShowManageMembersModal(true)}>
                                    <UserPlus size={13} /> Manage members
                                </button>
                            )}
                            <button
                                type="button"
                                className={`lfm-btn lfm-btn--sm ${inspectedPerson ? 'lfm-btn--green' : 'lfm-btn--ghost'}`}
                                onClick={() => setInspectedPerson(prev => (prev ? null : drawerPerson))}
                                title={inspectedPerson ? 'Hide profile panel' : 'View member profile'}
                            >
                                <UserIcon size={13} /> Profile
                            </button>
                            {!isChatFullscreen && (
                                <button type="button" className="lfm-btn lfm-btn--green lfm-btn--sm" onClick={() => setIsChatFullscreen(true)}
                                    title="Expand workspace to full screen" aria-label="Expand workspace to full screen">
                                    <Maximize2 size={13} /> Full Screen
                                </button>
                            )}
                        </div>
                    </div>

                    {/* Feed */}
                    <div style={{ position: 'relative', flex: 1, minHeight: 0 }}>
                        {unreadAboveCount > 0 && (
                            <button type="button" className="hub-float-btn" onClick={scrollToFirstUnread} style={{ top: 10 }}>
                                <ChevronUp size={12} /> {unreadAboveCount} unread above
                            </button>
                        )}
                        {unreadBelowCount > 0 && (
                            <button type="button" className="hub-float-btn" onClick={() => scrollToBottom()} style={{ bottom: 10 }}>
                                <ChevronDown size={12} /> {unreadBelowCount} unread below
                            </button>
                        )}
                        {showJump && unreadBelowCount === 0 && (
                            <button
                                type="button"
                                className="hub-jump"
                                onClick={() => scrollToBottom()}
                                aria-label="Jump to latest message"
                                title="Jump to latest"
                            >
                                <ArrowDown size={16} strokeWidth={2.75} style={{ width: 16, height: 16, flexShrink: 0 }} />
                            </button>
                        )}

                        <div ref={feedContainerRef} onScroll={handleFeedScroll} role="log" aria-live="polite" aria-label="Messages" className="hub-feed">
                            <LoadGate
                                status={feedStatus}
                                onRetry={retryFeed}
                                errorLabel="messages"
                                skeleton={
                                    <>
                                        <MessageSkeletonRow widthVariance={1} />
                                        <MessageSkeletonRow isOwn widthVariance={0.8} />
                                        <MessageSkeletonRow widthVariance={1.15} />
                                        <MessageSkeletonRow isOwn widthVariance={0.9} />
                                    </>
                                }
                            >
                                {messages.length === 0 ? (
                                    <div className="hub-empty">
                                        <div className="hub-empty-icon"><MessageSquare size={26} /></div>
                                        <strong>{activeDmUser ? `Start a conversation with ${activeDmUser.fullName}` : `Welcome to #${activeTitle || 'general'}`}</strong>
                                        <span>Be the first to start the conversation.</span>
                                    </div>
                                ) : (
                                    <>
                                        {hasMoreHistory ? (
                                            <div style={{ display: 'flex', justifyContent: 'center', padding: '12px 0' }}>
                                                <button
                                                    type="button"
                                                    className="lfm-btn lfm-btn--ghost lfm-btn--sm"
                                                    onClick={loadOlderMessages}
                                                    disabled={isLoadingOlder}
                                                >
                                                    {isLoadingOlder ? (
                                                        <><Loader2 size={12} className="lfm-spin" /> Loading older messages…</>
                                                    ) : (
                                                        <><ChevronUp size={12} /> Load older messages</>
                                                    )}
                                                </button>
                                            </div>
                                        ) : messages.length >= PAGE_SIZE && (
                                            <div className="hub-date-sep"><span>Beginning of conversation</span></div>
                                        )}
                                        {feedItems.map(({ msg: m, grouped, dateLabel }) => (
                                            <React.Fragment key={m.id}>
                                                {dateLabel && <div className="hub-date-sep"><span>{dateLabel}</span></div>}
                                                <MessageRow
                                                    msg={m}
                                                    isOwn={m.senderId === user.uid}
                                                    grouped={grouped}
                                                    canDelete={m.senderId === user.uid || isStaff}
                                                    showNewDivider={initialUnreadId === m.id && unreadIds.size > 0}
                                                    myUid={user.uid}
                                                    myName={myName}
                                                    nameByUid={nameByUid}
                                                    photoByUid={photoByUid}
                                                    registerEl={registerEl}
                                                    onToggleReaction={toggleReaction}
                                                    onReply={handleReply}
                                                    onForward={handleForward}
                                                    onDelete={handleDeleteMessage}
                                                    onPreview={handlePreview}
                                                    onOpenCode={handleOpenCode}
                                                    onInspectProfile={handleInspectProfileByUid}
                                                />
                                            </React.Fragment>
                                        ))}
                                    </>
                                )}
                            </LoadGate>
                        </div>
                    </div>

                    {/* Composer */}
                    <div className="hub-composer">
                        {mentionSearch !== null && filteredMentionUsers.length > 0 && (
                            <div role="listbox" className="hub-popover" style={{ position: 'absolute', bottom: '100%', left: 20, right: 20, maxHeight: 220, overflowY: 'auto' }}>
                                {filteredMentionUsers.map((u, i) => (
                                    <button key={u.uid} type="button" role="option" aria-selected={i === mentionSelectedIdx}
                                        className={`hub-popover-item ${i === mentionSelectedIdx ? 'active' : ''}`}
                                        onMouseDown={e => { e.preventDefault(); insertMention(u); }}>
                                        <AtSign size={13} color="var(--mlab-green-dark)" /> <span style={{ flex: 1, fontWeight: 700 }}>{u.fullName}</span> {getRoleBadge(u.role)}
                                    </button>
                                ))}
                            </div>
                        )}

                        {replyingTo && (
                            <div className="lfm-flags-panel" style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', marginBottom: 8, padding: '0.5rem 0.85rem', fontSize: '0.78rem', color: 'var(--mlab-blue)' }}>
                                <span style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                                    Replying to <strong>{safeName(replyingTo.senderName, replyingTo.senderId)}</strong>: {redactDigits(replyingTo.text).slice(0, 80)}
                                </span>
                                <button type="button" className="lfm-close-btn" onClick={() => setReplyingTo(null)} aria-label="Cancel reply" style={{ color: 'var(--mlab-grey)' }}><X size={14} /></button>
                            </div>
                        )}

                        {stagedAttachment && (
                            <div className="lfm-flags-panel" style={{ flexDirection: 'row', alignItems: 'center', gap: 8, marginBottom: 8, padding: '0.5rem 0.85rem', fontSize: '0.78rem', borderLeftColor: 'var(--mlab-green)' }}>
                                <FileText size={14} color="var(--mlab-blue)" />
                                <span style={{ flex: 1, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', color: 'var(--mlab-blue)' }}>{stagedAttachment.name} ({formatBytes(stagedAttachment.size)})</span>
                                {isUploadingAttachment && <span style={{ fontFamily: 'var(--font-heading)', fontWeight: 700, color: 'var(--mlab-blue)' }}>{uploadProgress}%</span>}
                                {!isUploadingAttachment && (
                                    <button type="button" className="lfm-close-btn" onClick={() => { setStagedAttachment(null); if (fileInputRef.current) fileInputRef.current.value = ''; }} aria-label="Remove attachment" style={{ color: 'var(--mlab-grey)' }}><X size={14} /></button>
                                )}
                            </div>
                        )}
                        {attachmentError && (
                            <div role="alert" className="lfm-error-banner" style={{ marginBottom: 8, padding: '0.5rem 0.85rem', fontSize: '0.78rem' }}>
                                <AlertCircle size={14} /><span>{attachmentError}</span>
                            </div>
                        )}

                        {draftPreviewUrl && (
                            <div style={{ marginBottom: 8 }}>
                                <LinkPreviewCard
                                    url={draftPreviewUrl}
                                    compact
                                    onDismiss={() => {
                                        setDismissedPreviewUrls(prev => new Set(prev).add(draftPreviewUrl));
                                        setDraftPreviewUrl(null);
                                    }}
                                />
                            </div>
                        )}

                        <div className="hub-editor-frame">
                            {showEmojiPopover && (
                                <div className="hub-popover" style={{ position: 'absolute', bottom: 'calc(100% + 6px)', left: 10, padding: '6px 8px', display: 'flex', flexWrap: 'wrap', gap: 4, maxWidth: 280 }}>
                                    {PICKER_EMOJIS.map(emo => (
                                        <button key={emo} type="button" className="hub-emoji-btn" onMouseDown={e => e.preventDefault()}
                                            onClick={() => {
                                                editorRef.current?.focus();
                                                document.execCommand('insertText', false, emo);
                                                syncEditorState();
                                                setShowEmojiPopover(false);
                                            }}>
                                            {emo}
                                        </button>
                                    ))}
                                </div>
                            )}

                            <div className="hub-toolbar">
                                {toolbarGroups.map((group, gi) => (
                                    <React.Fragment key={gi}>
                                        {gi > 0 && <span className="hub-toolbar-sep" />}
                                        {group.map(b => (
                                            <button key={b.key} type="button" className={`hub-tool ${b.on ? 'active' : ''}`}
                                                title={b.title} aria-label={b.title} aria-pressed={b.on} disabled={!feedReady}
                                                onMouseDown={e => e.preventDefault()} onClick={() => applyFormatting(b.key)}>
                                                {b.icon}
                                            </button>
                                        ))}
                                    </React.Fragment>
                                ))}

                                <span className="hub-toolbar-sep" />

                                <button type="button" className="hub-tool" title="Mention someone (@)" aria-label="Mention someone" disabled={!feedReady}
                                    onMouseDown={e => e.preventDefault()}
                                    onClick={() => { editorRef.current?.focus(); document.execCommand('insertText', false, '@'); syncEditorState(); }}>
                                    <AtSign size={14} />
                                </button>
                                <button type="button" className={`hub-tool ${showEmojiPopover ? 'active' : ''}`} title="Insert emoji" aria-label="Insert emoji" disabled={!feedReady}
                                    onMouseDown={e => e.preventDefault()} onClick={() => setShowEmojiPopover(p => !p)}>
                                    <Smile size={14} />
                                </button>

                                <button type="button" className="lfm-btn lfm-btn--primary lfm-btn--sm" onClick={() => setShowSnippetModal(true)} disabled={!feedReady} style={{ marginLeft: 6, padding: '0.25rem 0.7rem' }}>
                                    <Terminal size={12} color="var(--mlab-green)" /> Snippet
                                </button>
                            </div>

                            <div className="hub-editor-row">
                                <input ref={fileInputRef} type="file" onChange={handleFileSelect} style={{ display: 'none' }} />
                                <button type="button" className="hub-tool" onClick={() => fileInputRef.current?.click()} disabled={!feedReady} aria-label="Attach file" style={{ padding: 6 }}><Paperclip size={18} /></button>
                                <div
                                    ref={editorRef}
                                    role="textbox"
                                    aria-label="Message"
                                    aria-multiline="true"
                                    contentEditable={feedReady}
                                    suppressContentEditableWarning
                                    className="mlab-composer-editor"
                                    data-placeholder={`Message ${activeDmUser ? activeDmUser.fullName : '#' + (activeTitle || 'general')} (type @ to mention)...`}
                                    onInput={syncEditorState}
                                    onKeyDown={handleEditorKeyDown}
                                    onKeyUp={updateActiveFormats}
                                    onMouseUp={updateActiveFormats}
                                    onPaste={handleEditorPaste}
                                />
                                <button type="button" className="lfm-btn lfm-btn--green" onClick={() => handleSendMessage()}
                                    disabled={isSending || !feedReady || (!hasDraft && !stagedAttachment)} aria-label="Send">
                                    {isSending ? <Loader2 size={15} className="lfm-spin" /> : <><Send size={14} /> Send</>}
                                </button>
                            </div>
                        </div>
                        <div className="hub-hint">
                            Return to send • Shift + Return for new line • Ctrl+B / I / E to format • Click a name or avatar to view a profile
                        </div>
                    </div>
                </section>

                {/* ── COLUMN 3: PROFILE DRAWER ── */}
                {inspectedPerson && (
                    <ProfileInspectorDrawer
                        person={inspectedPerson}
                        isOnline={onlineUserIds.has(inspectedPerson.uid)}
                        cohortName={activeCohortName}
                        isSelf={inspectedPerson.uid === user.uid}
                        canSeeEmail={isStaff}
                        onClose={() => setInspectedPerson(null)}
                        onMessageUser={openDirectMessage}
                    />
                )}
            </div>

            {/* ── CREATE CHANNEL MODAL ── */}
            {showCreateModal && (
                <ModalShell
                    title={<><Hash size={16} /> Create Channel</>}
                    onClose={() => setShowCreateModal(false)}
                    footer={
                        <>
                            <button type="button" className="lfm-btn lfm-btn--ghost" onClick={() => setShowCreateModal(false)}>Cancel</button>
                            <button type="submit" form="hub-create-channel-form" className="lfm-btn lfm-btn--primary" disabled={isCreatingChannel || !newChannelName.trim()}>
                                {isCreatingChannel ? <><Loader2 size={13} className="lfm-spin" /> Creating…</> : <><Plus size={13} /> Create Channel</>}
                            </button>
                        </>
                    }
                >
                    <form id="hub-create-channel-form" onSubmit={handleCreateChannel} noValidate style={{ display: 'flex', flexDirection: 'column', gap: '1.25rem' }}>
                        <div>
                            <div className="lfm-section-hdr"><Hash size={13} /> Channel Details</div>
                            <div className="lfm-fg">
                                <label htmlFor="hub-new-channel">Channel Name *</label>
                                <input id="hub-new-channel" autoFocus className="lfm-input mlab-hub-input" value={newChannelName} onChange={e => setNewChannelName(e.target.value)} placeholder="e.g. project-help" maxLength={40} />
                            </div>
                        </div>
                        <div className="lfm-flags-panel">
                            <label className="lfm-checkbox-row">
                                <input type="checkbox" checked={isNewChannelPrivate} onChange={e => setIsNewChannelPrivate(e.target.checked)} />
                                <Lock size={13} /> Make private (invite only)
                            </label>
                        </div>
                        {isNewChannelPrivate && (
                            <div>
                                <div className="lfm-section-hdr"><Users size={13} /> Invite Members</div>
                                <div className="hub-pick-panel">
                                    <LoadGate status={rosterStatus} onRetry={() => setRosterRetryNonce(n => n + 1)} errorLabel="the member list"
                                        skeleton={<>{[0, 1, 2, 3].map(i => <MemberRowSkeleton key={i} />)}</>}>
                                        {allMentionableUsers.map(u => (
                                            <label key={u.uid} className="lfm-checkbox-row" style={{ padding: '5px 4px' }}>
                                                <input type="checkbox" checked={selectedMembers.includes(u.uid)}
                                                    onChange={e => setSelectedMembers(p => e.target.checked ? [...p, u.uid] : p.filter(x => x !== u.uid))} />
                                                {u.fullName}
                                            </label>
                                        ))}
                                    </LoadGate>
                                </div>
                            </div>
                        )}
                    </form>
                </ModalShell>
            )}

            {/* ── MANAGE MEMBERS MODAL ── */}
            {showManageMembersModal && (
                <ModalShell
                    title={<><Users size={16} /> Manage Members · #{activeChannelData?.name}</>}
                    onClose={() => setShowManageMembersModal(false)}
                    width={580}
                    height={600}
                    footer={<button type="button" className="lfm-btn lfm-btn--ghost" onClick={() => setShowManageMembersModal(false)}>Done</button>}
                >
                    <div className="lfm-fg" style={{ flexShrink: 0 }}>
                        <label>Filter Roster</label>
                        <input className="lfm-input mlab-hub-input" aria-label="Search members" value={memberSearchQuery} onChange={e => setMemberSearchQuery(e.target.value)} placeholder="Search members…" />
                    </div>
                    <div className="lfm-tabs" style={{ flexShrink: 0 }}>
                        {(['all', 'in_channel', 'available'] as const).map(t => (
                            <button key={t} type="button" className={`lfm-tab ${memberFilterTab === t ? 'active' : ''}`} onClick={() => setMemberFilterTab(t)}>
                                {t === 'all' ? 'All' : t === 'in_channel' ? 'In Channel' : 'Available'}
                            </button>
                        ))}
                    </div>
                    <div style={{ flex: 1, minHeight: 0, overflowY: 'auto' }}>
                        <LoadGate status={rosterStatus} onRetry={() => setRosterRetryNonce(n => n + 1)} errorLabel="the member list"
                            skeleton={<>{[0, 1, 2, 3, 4].map(i => <MemberRowSkeleton key={i} />)}</>}>
                            {memberList.length === 0 ? (
                                <div className="hub-empty" style={{ minHeight: 200 }}><span>No members match.</span></div>
                            ) : memberList.slice(0, 200).map(u => {
                                const isMember = !!activeChannelData?.members?.includes(u.uid);
                                return (
                                    <div key={u.uid} className="hub-member-row">
                                        <div style={{ display: 'flex', alignItems: 'center', gap: 10, minWidth: 0 }}>
                                            <span className="hub-avatar" style={{ width: 32, height: 32, fontSize: '0.72rem' }}>
                                                {u.photoURL ? <img src={u.photoURL} alt={u.fullName} /> : initials(u.fullName)}
                                            </span>
                                            <div style={{ minWidth: 0 }}>
                                                <div className="hub-member-name">{u.fullName}</div>
                                                <div className="hub-member-role">{u.role}</div>
                                            </div>
                                        </div>
                                        <button type="button" className="lfm-btn lfm-btn--ghost lfm-btn--sm" disabled={updatingMemberId === u.uid} onClick={() => toggleMember(u.uid, isMember)}
                                            style={isMember ? { color: '#991b1b', borderColor: '#fecaca' } : { borderColor: 'var(--mlab-green)' }}>
                                            {updatingMemberId === u.uid ? <Loader2 size={12} className="lfm-spin" /> : isMember ? <UserMinus size={12} /> : <UserPlus size={12} />}
                                            {isMember ? 'Remove' : 'Add'}
                                        </button>
                                    </div>
                                );
                            })}
                            {memberList.length > 200 && <p style={{ textAlign: 'center', color: 'var(--mlab-grey)', fontSize: '0.75rem' }}>Showing 200 of {memberList.length} — refine your search.</p>}
                        </LoadGate>
                    </div>
                </ModalShell>
            )}

            {/* ── FORWARD MODAL ── */}
            {forwardingMsg && (
                <ModalShell
                    title={<><Share2 size={16} /> Forward Message To…</>}
                    onClose={() => setForwardingMsg(null)}
                    width={420}
                    footer={<button type="button" className="lfm-btn lfm-btn--ghost" onClick={() => setForwardingMsg(null)}>Cancel</button>}
                >
                    <div className="lfm-section-hdr"><Hash size={13} /> Choose a channel</div>
                    <div>
                        {visibleChannels.map(c => (
                            <button key={c.id} type="button" className="hub-list-btn" onClick={() => executeForward(c.id)}>
                                {c.isPrivate ? <Lock size={14} color="var(--mlab-green-dark)" /> : <Hash size={14} color="var(--mlab-green-dark)" />} {c.name}
                            </button>
                        ))}
                    </div>
                </ModalShell>
            )}

            {/* ── SNIPPET MODAL ── */}
            {showSnippetModal && (
                <ModalShell
                    title={<><Terminal size={16} /> Share Code Snippet</>}
                    onClose={() => setShowSnippetModal(false)}
                    width={680}
                    footer={
                        <>
                            <button type="button" className="lfm-btn lfm-btn--ghost" onClick={() => setShowSnippetModal(false)}>Cancel</button>
                            <button type="submit" form="hub-snippet-form" className="lfm-btn lfm-btn--primary" disabled={isSending || !snippetCode.trim()}>
                                {isSending ? <><Loader2 size={13} className="lfm-spin" /> Sending…</> : <><Send size={13} /> Send Snippet</>}
                            </button>
                        </>
                    }
                >
                    <form id="hub-snippet-form" onSubmit={handleSendSnippet} noValidate style={{ display: 'flex', flexDirection: 'column', gap: '1rem' }}>
                        <div className="lfm-grid">
                            <div className="lfm-fg">
                                <label>Language</label>
                                <select className="lfm-input lfm-select mlab-hub-input" aria-label="Language" value={snippetLanguage} onChange={e => setSnippetLanguage(e.target.value)}>
                                    {SNIPPET_LANGUAGES.map(l => <option key={l} value={l}>{l}</option>)}
                                </select>
                            </div>
                            <div className="lfm-fg">
                                <label>Comment (Optional)</label>
                                <input className="lfm-input mlab-hub-input" aria-label="Comment" value={snippetComment} onChange={e => setSnippetComment(e.target.value)} placeholder="Add a comment" maxLength={300} />
                            </div>
                            <div className="lfm-fg lfm-fg--full">
                                <label>Code *</label>
                                <textarea className="lfm-input mlab-snippet-code" aria-label="Code" value={snippetCode} onChange={e => setSnippetCode(e.target.value)} rows={12} placeholder="Paste your code here…" spellCheck={false} />
                            </div>
                        </div>
                    </form>
                </ModalShell>
            )}

            {/* ── CODE VIEW MODAL ── */}
            {activeCodeModal && (
                <ModalShell
                    title={<><Code size={16} /> {activeCodeModal.language} · {activeCodeModal.lineCount} lines</>}
                    onClose={closeCodeModal}
                    width={920}
                    height={740}
                >
                    <div className="mlab-codeblock" style={{ flex: 1, overflow: 'auto', margin: 0 }}>
                        <HighlightedCode code={activeCodeModal.code} language={activeCodeModal.language} showLineNumbers padding={14} />
                    </div>
                </ModalShell>
            )}

            {/* ── ATTACHMENT PREVIEW MODAL ── */}
            {previewFile && isSafeHttpUrl(previewFile.url) && (
                <ModalShell
                    title={<><FileText size={16} /> {previewFile.name}</>}
                    onClose={closePreview}
                    width={920}
                    height={740}
                    footer={
                        <>
                            <button type="button" className="lfm-btn lfm-btn--ghost" onClick={closePreview}>Close</button>
                            <a href={previewFile.url} target="_blank" rel="noopener noreferrer" download className="lfm-btn lfm-btn--primary" style={{ textDecoration: 'none' }}>
                                <Download size={13} /> Download
                            </a>
                        </>
                    }
                >
                    {previewFile.type?.startsWith('image/') ? (
                        <img src={previewFile.url} alt={previewFile.name} style={{ maxWidth: '100%', maxHeight: '100%', display: 'block', margin: '0 auto', objectFit: 'contain' }} />
                    ) : previewFile.type === 'application/pdf' ? (
                        <iframe src={previewFile.url} title={previewFile.name} sandbox="allow-same-origin" style={{ width: '100%', flex: 1, minHeight: 480, border: '1px solid var(--mlab-border)' }} />
                    ) : (
                        <div className="hub-empty">
                            <div className="hub-empty-icon"><FileText size={26} /></div>
                            <strong>No preview available</strong>
                            <span>{formatBytes(previewFile.size)} — download to open.</span>
                        </div>
                    )}
                </ModalShell>
            )}
        </div>
    );

    return isChatFullscreen && typeof document !== 'undefined'
        ? createPortal(hubContent, document.body)
        : hubContent;
};

export const CommunityHub: React.FC<CommunityHubProps> = props => (
    <HubErrorBoundary>
        <CommunityHubInner {...props} />
    </HubErrorBoundary>
);

export default CommunityHub;



// // src/components/views/ViewPortfolio/CommunityHub.tsx

// import React, {
//     useState, useEffect, useLayoutEffect, useRef, useMemo, useCallback, memo, lazy, Suspense
// } from 'react';
// import { createPortal } from 'react-dom';
// import {
//     collection, query, where, orderBy, limit, startAfter, onSnapshot, addDoc, serverTimestamp,
//     doc, updateDoc, arrayUnion, arrayRemove, getDocs, getDoc, setDoc, documentId, deleteDoc,
//     type QueryDocumentSnapshot
// } from 'firebase/firestore';
// import { ref, uploadBytesResumable, getDownloadURL } from 'firebase/storage';
// import { getFunctions, httpsCallable } from 'firebase/functions';
// import {
//     Hash, Send, MessageSquare, Loader2, Bot, ShieldCheck, Plus, Lock, X,
//     Paperclip, Bold, Italic, Strikethrough, List, ListOrdered, Quote, Link2, Smile, RemoveFormatting,
//     Code, Terminal, Check, Users, Search,
//     UserPlus, UserMinus, ChevronUp, ChevronDown, FileText, Image as ImageIcon,
//     Download, AtSign, CornerUpLeft, Share2, Maximize2, Minimize2, RefreshCw, WifiOff,
//     User as UserIcon, Layers, Mail, AlertCircle, SmilePlus, Trash2, ArrowDown
// } from 'lucide-react';
// import ReactMarkdown from 'react-markdown';
// import { db, storage } from '../../lib/firebase';
// import '../../components/admin/LearnerFormModal/LearnerFormModal.css';
// import './CommunityHub.css';

// /* ============================================================
//    TYPES
//    ============================================================ */

// export interface CommunityHubProps {
//     cohortId: string;
//     user: { uid: string; fullName: string; role: string };
//     cohorts?: Array<{ id: string; name: string }>;
//     onCohortChange?: (cohortId: string) => void;
// }

// export interface AttachmentItem {
//     name: string;
//     url: string;
//     size: number;
//     type: string;
// }

// export interface LinkPreviewData {
//     url: string;
//     title: string;
//     description?: string;
//     image?: string;
//     siteName?: string;
//     favicon?: string;
// }

// interface ChatMessage {
//     id: string;
//     text: string;
//     senderId: string;
//     channelId: string;
//     senderName: string;
//     senderRole: string;
//     createdAt: any;
//     attachments?: AttachmentItem[];
//     mentions?: string[];
//     reactions?: Record<string, string[]>;
//     replyTo?: { id: string; senderName: string; text: string } | null;
//     forwardedFrom?: { channelName: string; originalSender: string };
// }

// interface UnreadStub {
//     channelId: string;
//     senderId: string;
//     ms: number;
// }

// interface Channel {
//     id: string;
//     name: string;
//     isPrivate: boolean;
//     isDirect?: boolean;
//     members: string[];
//     createdBy: string;
// }

// interface Person {
//     uid: string;
//     fullName: string;
//     role: string;
//     photoURL?: string;
//     bio?: string;
//     email?: string;
//     cohortName?: string;
// }

// type LoadStatus = 'loading' | 'ready' | 'error' | 'timeout';

// /* ============================================================
//    CONSTANTS
//    ============================================================ */

// const MAX_ATTACHMENT_SIZE_BYTES = 10 * 1024 * 1024;
// const MAX_MESSAGE_LENGTH = 4000;
// const MIN_SEND_INTERVAL_MS = 600;
// const LOAD_TIMEOUT_MS = 15000;
// const ROSTER_TTL_MS = 5 * 60 * 1000;
// const PROFILE_TTL_MS = 10 * 60 * 1000;
// const PRESENCE_HEARTBEAT_MS = 3 * 60 * 1000;
// const PRESENCE_STALE_MS = 8 * 60 * 1000;
// const PRESENCE_POLL_MS = 45 * 1000;
// const DM_PAGE_SIZE = 100;
// const PICKER_EMOJIS = ['👍', '❤️', '😂', '🎉', '🙌', '🔥', '👏', '✅', '💡', '🚀', '👀', '🤔', '💯', '🙏', '⚡', '📌'];
// const STAFF_ROLES = ['admin', 'assistant_admin', 'facilitator', 'assistant_facilitator', 'assessor', 'moderator', 'mentor', 'staff', 'super_admin'];
// const BLOCKED_EXTENSIONS = new Set(['exe', 'bat', 'cmd', 'msi', 'scr', 'com', 'vbs', 'ps1', 'jar', 'apk', 'dmg']);
// const SNIPPET_LANGUAGES = ['html', 'css', 'javascript', 'typescript', 'tsx', 'jsx', 'json', 'python', 'java', 'kotlin', 'dart', 'sql', 'bash', 'text'];

// const DEBUG = (() => {
//     try { return typeof window !== 'undefined' && window.localStorage.getItem('mlab_debug') === '1'; }
//     catch { return false; }
// })();
// const dlog = (...args: unknown[]) => { if (DEBUG) console.log('[CommunityHub]', ...args); };

// /* ============================================================
//    PRIVACY HELPERS
//    ============================================================ */

// const looksSensitive = (value?: string | null): boolean =>
//     !!value && /\d{9,}/.test(String(value).replace(/[\s\-()]/g, ''));

// const looksLikeGovId = (value?: string | null): boolean =>
//     !!value && /^\d{10,}$/.test(String(value).replace(/[\s\-()+]/g, ''));

// const pseudonymFor = (uid: string): string => {
//     let h = 5381;
//     for (let i = 0; i < uid.length; i++) h = ((h << 5) + h) ^ uid.charCodeAt(i);
//     return `Learner ${(h >>> 0).toString(36).toUpperCase().padStart(4, '0').slice(-4)}`;
// };

// const safeName = (name: string | undefined | null, uid: string): string => {
//     const clean = (name || '').trim();
//     if (!clean || looksSensitive(clean)) return pseudonymFor(uid || 'unknown');
//     return clean;
// };

// const redactDigits = (text: string): string => (text || '').replace(/\d{9,}/g, '•••');

// const isSafeHttpUrl = (u?: string): boolean => !!u && /^https?:\/\//i.test(u);

// /* ============================================================
//    DATA LAYER (POPIA-compliant real-time & cached lookups)
//    ============================================================ */

// const collator = new Intl.Collator(undefined, { sensitivity: 'base' });

// const withTimeout = <T,>(p: Promise<T>, ms: number): Promise<T> =>
//     new Promise((resolve, reject) => {
//         const t = setTimeout(() => reject(new Error('TIMEOUT')), ms);
//         p.then(v => { clearTimeout(t); resolve(v); }, e => { clearTimeout(t); reject(e); });
//     });

// const profileName = (p: any): string =>
//     p ? (p.displayName || p.fullName || p.name || (p.firstName ? `${p.firstName} ${p.lastName || ''}`.trim() : '')) : '';

// interface CachedProfile {
//     name: string;
//     role: string;
//     photoURL?: string;
//     bio?: string;
//     email?: string;
//     at: number;
// }
// const profileCache = new Map<string, CachedProfile>();
// const rosterCache = new Map<string, { members: Person[]; at: number }>();
// const staffCache = new Map<string, { staff: Person[]; at: number }>();

// const chunk = <T,>(arr: T[], size: number): T[][] => {
//     const out: T[][] = [];
//     for (let i = 0; i < arr.length; i += size) out.push(arr.slice(i, i + size));
//     return out;
// };

// const getProfiles = async (ids: string[]): Promise<Map<string, CachedProfile>> => {
//     const out = new Map<string, CachedProfile>();
//     const missing: string[] = [];
//     const now = Date.now();
//     ids.forEach(id => {
//         const c = profileCache.get(id);
//         if (c && now - c.at < PROFILE_TTL_MS) out.set(id, c);
//         else missing.push(id);
//     });
//     if (missing.length > 0) {
//         const pubSnaps = await Promise.all(
//             chunk(missing, 30).map(c =>
//                 getDocs(query(collection(db, 'publicProfiles'), where(documentId(), 'in', c))).catch(() => null)
//             )
//         );
//         const stillMissing = new Set(missing);
//         pubSnaps.forEach(s => s?.docs.forEach(d => {
//             const data = d.data();
//             const rawPhoto = data.photoURL || data.avatarUrl || data.avatar || data.profileImage || '';
//             const rawBio = data.bio || data.about || data.headline || '';
//             const p: CachedProfile = {
//                 name: profileName(data),
//                 role: String(data.role || ''),
//                 photoURL: isSafeHttpUrl(rawPhoto) ? rawPhoto : undefined,
//                 bio: rawBio ? redactDigits(String(rawBio).trim()).slice(0, 280) : undefined,
//                 at: now,
//             };
//             profileCache.set(d.id, p);
//             out.set(d.id, p);
//             stillMissing.delete(d.id);
//         }));

//         if (stillMissing.size > 0) {
//             const userSnaps = await Promise.all(
//                 chunk(Array.from(stillMissing), 30).map(c =>
//                     getDocs(query(collection(db, 'users'), where(documentId(), 'in', c))).catch(() => null)
//                 )
//             );
//             userSnaps.forEach(s => s?.docs.forEach(d => {
//                 const data = d.data();
//                 const rawPhoto = data.photoURL || data.avatarUrl || data.avatar || data.profileImage || '';
//                 const rawBio = data.bio || data.about || data.headline || '';
//                 const p: CachedProfile = {
//                     name: profileName(data),
//                     role: String(data.role || ''),
//                     photoURL: isSafeHttpUrl(rawPhoto) ? rawPhoto : undefined,
//                     bio: rawBio ? redactDigits(String(rawBio).trim()).slice(0, 280) : undefined,
//                     email: data.email ? String(data.email).trim() : undefined,
//                     at: now,
//                 };
//                 profileCache.set(d.id, p);
//                 out.set(d.id, p);
//             }));
//         }
//     }
//     return out;
// };

// const timed = async <T,>(label: string, p: Promise<T>, ms: number): Promise<T> => {
//     const t0 = performance.now();
//     try {
//         const v = await withTimeout(p, ms);
//         dlog(`${label}: ${Math.round(performance.now() - t0)}ms`);
//         return v;
//     } catch (e: any) {
//         console.warn(
//             `[CommunityHub] ${label} ${e?.message === 'TIMEOUT' ? 'TIMED OUT' : 'FAILED'} after ${Math.round(performance.now() - t0)}ms`,
//             e?.code || e?.message || ''
//         );
//         throw e;
//     }
// };

// const loadStaff = async (cohortId: string): Promise<Person[]> => {
//     const snap = await getDoc(doc(db, 'cohorts', cohortId));
//     if (!snap.exists()) return [];
//     const c = snap.data();
//     const ids = Array.from(new Set([
//         c.facilitatorId,
//         c.supportFacilitatorId,
//         c.assessorId,
//         c.moderatorId,
//     ].filter(Boolean))) as string[];
//     if (ids.length === 0) return [];
//     const profiles = await getProfiles(ids);
//     const roleFor = (id: string) =>
//         (id === c.facilitatorId || id === c.supportFacilitatorId)
//             ? 'facilitator'
//             : id === c.assessorId
//                 ? 'assessor'
//                 : 'moderator';
//     return ids.map(id => {
//         const p = profiles.get(id);
//         return {
//             uid: id,
//             fullName: safeName(p?.name || 'Staff Member', id),
//             role: p?.role || roleFor(id),
//             photoURL: p?.photoURL,
//             bio: p?.bio,
//             email: p?.email,
//         };
//     });
// };

// /* ============================================================
//    GENERAL HELPERS
//    ============================================================ */

// const formatBytes = (bytes: number): string => {
//     if (!bytes) return '0 Bytes';
//     const k = 1024;
//     const sizes = ['Bytes', 'KB', 'MB', 'GB'];
//     const i = Math.floor(Math.log(bytes) / Math.log(k));
//     return parseFloat((bytes / Math.pow(k, i)).toFixed(1)) + ' ' + sizes[i];
// };

// const timeFmt = new Intl.DateTimeFormat(undefined, { hour: '2-digit', minute: '2-digit' });
// const formatTime = (ms: number): string => timeFmt.format(new Date(ms));

// const dayFmt = new Intl.DateTimeFormat(undefined, { weekday: 'long', day: 'numeric', month: 'long' });
// const formatDayLabel = (ms: number): string => {
//     const d = new Date(ms);
//     const today = new Date();
//     const yesterday = new Date();
//     yesterday.setDate(today.getDate() - 1);
//     if (d.toDateString() === today.toDateString()) return 'Today';
//     if (d.toDateString() === yesterday.toDateString()) return 'Yesterday';
//     return dayFmt.format(d);
// };

// const GROUP_WINDOW_MS = 5 * 60 * 1000;
// const QUICK_REACTIONS = ['👍', '❤️', '😂'];

// const joinNames = (names: string[]): string => {
//     if (names.length <= 1) return names[0] || '';
//     if (names.length <= 3) return `${names.slice(0, -1).join(', ')} and ${names[names.length - 1]}`;
//     const rest = names.length - 3;
//     return `${names.slice(0, 3).join(', ')} and ${rest} other${rest > 1 ? 's' : ''}`;
// };

// const extractUrls = (text: string): string[] => {
//     if (!text || !text.includes('http')) return [];
//     const stripped = text.replace(/```[\s\S]*?```/g, '').replace(/`[^`]*?`/g, '');
//     const matches = stripped.match(/(https?:\/\/[^\s]+)/g);
//     if (!matches) return [];
//     return Array.from(new Set(matches.map(url => url.replace(/[.,;:!?)]+$/, ''))));
// };

// const isLinkOnlyMessage = (text: string, urls: string[]): boolean => {
//     if (!text || urls.length === 0) return false;
//     let remainder = text.trim();
//     urls.forEach(u => {
//         remainder = remainder.split(u).join('');
//     });
//     return remainder.replace(/[\s,;|]+/g, '').length === 0;
// };

// const formatShortUrlLabel = (rawUrl: string, maxLen = 46): string => {
//     if (rawUrl.length <= maxLen) return rawUrl;
//     try {
//         const u = new URL(rawUrl);
//         const clean = `${u.hostname.replace(/^www\./, '')}${u.pathname === '/' ? '' : u.pathname}`;
//         return clean.length > maxLen ? `${clean.slice(0, maxLen - 1)}…` : `${clean}…`;
//     } catch {
//         return `${rawUrl.slice(0, maxLen - 1)}…`;
//     }
// };

// const linkPreviewCache = new Map<string, LinkPreviewData | null>();
// const linkPreviewInflight = new Map<string, Promise<LinkPreviewData | null>>();

// const buildFallbackPreview = (rawUrl: string): LinkPreviewData | null => {
//     if (!isSafeHttpUrl(rawUrl)) return null;
//     try {
//         const u = new URL(rawUrl);
//         const host = u.hostname.replace(/^www\./, '');
//         const favicon = `https://www.google.com/s2/favicons?domain=${encodeURIComponent(host)}&sz=128`;

//         const ytMatch =
//             u.hostname.includes('youtube.com')
//                 ? u.searchParams.get('v')
//                 : u.hostname === 'youtu.be'
//                     ? u.pathname.slice(1).split('/')[0]
//                     : null;
//         if (ytMatch) {
//             return {
//                 url: rawUrl,
//                 title: 'YouTube Video',
//                 description: rawUrl,
//                 image: `https://img.youtube.com/vi/${ytMatch}/hqdefault.jpg`,
//                 siteName: 'YouTube',
//                 favicon,
//             };
//         }

//         const pathLabel = u.pathname && u.pathname !== '/' ? decodeURIComponent(u.pathname) : '';
//         return {
//             url: rawUrl,
//             title: pathLabel ? `${host}${pathLabel}` : host,
//             siteName: host,
//             favicon,
//         };
//     } catch {
//         return null;
//     }
// };

// const fetchLinkPreview = async (rawUrl: string): Promise<LinkPreviewData | null> => {
//     if (!isSafeHttpUrl(rawUrl)) return null;
//     if (linkPreviewCache.has(rawUrl)) return linkPreviewCache.get(rawUrl) ?? null;
//     if (linkPreviewInflight.has(rawUrl)) return linkPreviewInflight.get(rawUrl)!;

//     const task = (async (): Promise<LinkPreviewData | null> => {
//         const fallback = buildFallbackPreview(rawUrl);
//         try {
//             const res = await withTimeout(
//                 fetch(`https://api.microlink.io/?url=${encodeURIComponent(rawUrl)}`),
//                 6500
//             );
//             if (!res.ok) {
//                 linkPreviewCache.set(rawUrl, fallback);
//                 return fallback;
//             }
//             const json = await res.json();
//             const d = json?.data;
//             if (!d || (!d.title && !d.description && !d.image?.url)) {
//                 linkPreviewCache.set(rawUrl, fallback);
//                 return fallback;
//             }
//             const imgUrl = isSafeHttpUrl(d.image?.url) ? d.image.url : fallback?.image;
//             const logoUrl = isSafeHttpUrl(d.logo?.url) ? d.logo.url : fallback?.favicon;
//             const preview: LinkPreviewData = {
//                 url: rawUrl,
//                 title: String(d.title || fallback?.title || rawUrl).slice(0, 140),
//                 description: d.description ? String(d.description).slice(0, 220) : undefined,
//                 image: imgUrl,
//                 siteName: String(d.publisher || fallback?.siteName || '').slice(0, 60),
//                 favicon: logoUrl,
//             };
//             linkPreviewCache.set(rawUrl, preview);
//             return preview;
//         } catch {
//             linkPreviewCache.set(rawUrl, fallback);
//             return fallback;
//         } finally {
//             linkPreviewInflight.delete(rawUrl);
//         }
//     })();

//     linkPreviewInflight.set(rawUrl, task);
//     return task;
// };

// const toMs = (createdAt: any): number => {
//     if (!createdAt) return Date.now();
//     if (typeof createdAt.toMillis === 'function') return createdAt.toMillis();
//     if (createdAt.seconds) return createdAt.seconds * 1000;
//     const parsed = new Date(createdAt).getTime();
//     return isNaN(parsed) ? 0 : parsed;
// };
// const getMsgTimeMs = (msg: ChatMessage): number => toMs(msg.createdAt);

// const formatChatText = (text: string, knownNames: string[] = []): string => {
//     if (!text) return '';
//     const parts = text.split(/(```[\s\S]*?```)/g);
//     return parts.map(part => {
//         if (part.startsWith('```')) return part;
//         let formatted = part.replace(/\n/g, '  \n');
//         knownNames.forEach(name => {
//             const n = name.trim();
//             if (!n) return;
//             const escaped = n.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
//             formatted = formatted.replace(new RegExp(`@${escaped}(?![\\w])`, 'g'), `[@${n}](#mention)`);
//         });
//         return formatted;
//     }).join('');
// };

// const initials = (name: string): string =>
//     name.split(/\s+/).filter(Boolean).slice(0, 2).map(s => s[0]?.toUpperCase() || '').join('') || '?';

// const sanitizeFileName = (name: string): string => name.replace(/[^\w.\-]+/g, '_').slice(-120);

// const sameSet = (a: Set<string>, b: Set<string>): boolean => {
//     if (a.size !== b.size) return false;
//     for (const v of a) if (!b.has(v)) return false;
//     return true;
// };

// const serializePre = (el: HTMLElement): string => {
//     let out = '';
//     el.childNodes.forEach(n => {
//         if (n.nodeType === Node.TEXT_NODE) {
//             out += (n.textContent || '').replace(/\u00A0/g, ' ');
//         } else if (n.nodeType === Node.ELEMENT_NODE) {
//             const c = n as HTMLElement;
//             if (c.tagName === 'BR') out += '\n';
//             else if (c.tagName === 'DIV' || c.tagName === 'P') out += serializePre(c) + '\n';
//             else out += (c.textContent || '').replace(/\u00A0/g, ' ');
//         }
//     });
//     return out.replace(/\n+$/, '');
// };

// const htmlToMarkdown = (root: HTMLElement): string => {
//     const walk = (node: Node): string => {
//         if (node.nodeType === Node.TEXT_NODE) return (node.textContent || '').replace(/\u00A0/g, ' ');
//         if (node.nodeType !== Node.ELEMENT_NODE) return '';
//         const el = node as HTMLElement;
//         const tag = el.tagName.toLowerCase();

//         if (tag === 'ul') {
//             const items = Array.from(el.children)
//                 .filter(c => c.tagName.toLowerCase() === 'li')
//                 .map(li => `- ${Array.from(li.childNodes).map(walk).join('').trim()}`);
//             return '\n' + items.join('\n') + '\n';
//         }
//         if (tag === 'ol') {
//             const items = Array.from(el.children)
//                 .filter(c => c.tagName.toLowerCase() === 'li')
//                 .map((li, idx) => `${idx + 1}. ${Array.from(li.childNodes).map(walk).join('').trim()}`);
//             return '\n' + items.join('\n') + '\n';
//         }
//         if (tag === 'blockquote') {
//             const lines = Array.from(el.childNodes).map(walk).join('').trim().split('\n');
//             return '\n' + lines.map(l => `> ${l}`).join('\n') + '\n';
//         }
//         if (tag === 'a') {
//             const href = el.getAttribute('href') || '';
//             const label = Array.from(el.childNodes).map(walk).join('').trim() || href;
//             return isSafeHttpUrl(href) ? `[${label}](${href})` : label;
//         }

//         const inner = Array.from(el.childNodes).map(walk).join('');
//         if (tag === 'br') return '\n';
//         if (tag === 'strong' || tag === 'b') return inner.trim() ? `**${inner}**` : inner;
//         if (tag === 'em' || tag === 'i') return inner.trim() ? `*${inner}*` : inner;
//         if (tag === 's' || tag === 'strike' || tag === 'del') return inner.trim() ? `~~${inner}~~` : inner;
//         if (tag === 'code') return inner.trim() ? `\`${inner}\`` : inner;
//         if (tag === 'pre') return '\n```\n' + serializePre(el) + '\n```\n';
//         if (tag === 'div' || tag === 'p') return inner + '\n';
//         return inner;
//     };
//     return Array.from(root.childNodes).map(walk).join('').replace(/\n{3,}/g, '\n\n').trim();
// };

// /* ============================================================
//    URL STATE
//    ============================================================ */

// interface HubUrlState { cohort: string; channel: string; dm: string; q: string }

// const readHubUrlState = (): HubUrlState => {
//     const empty: HubUrlState = { cohort: '', channel: '', dm: '', q: '' };
//     if (typeof window === 'undefined') return empty;
//     try {
//         const sp = new URLSearchParams(window.location.search);
//         return {
//             cohort: sp.get('cohort')?.trim() || '',
//             channel: sp.get('channel')?.trim() || '',
//             dm: sp.get('dm')?.trim() || '',
//             q: sp.get('q')?.trim().slice(0, 60) || '',
//         };
//     } catch { return empty; }
// };

// const writeHubUrlParams = (patch: Partial<HubUrlState>): void => {
//     if (typeof window === 'undefined') return;
//     try {
//         const url = new URL(window.location.href);
//         (Object.keys(patch) as Array<keyof HubUrlState>).forEach(key => {
//             const value = (patch[key] || '').trim();
//             if (value) url.searchParams.set(key, value);
//             else url.searchParams.delete(key);
//         });
//         window.history.replaceState(null, '', url.toString());
//     } catch { /* ignore */ }
// };

// /* ============================================================
//    SKELETONS + LOAD GATE
//    ============================================================ */

// const SkeletonBlock: React.FC<{
//     width: string | number; height: string | number; style?: React.CSSProperties;
// }> = ({ width, height, style }) => (
//     <div className="mlab-skeleton" style={{ width, height, flexShrink: 0, ...style }} />
// );

// const MessageSkeletonRow: React.FC<{ isOwn?: boolean; widthVariance?: number }> = ({ isOwn = false, widthVariance = 1 }) => (
//     <div className={`hub-msg-row ${isOwn ? 'hub-msg-row--own' : ''}`} style={{ minHeight: 90 }}>
//         <SkeletonBlock width="34px" height="34px" style={{ borderRadius: 'var(--ch-round)' }} />
//         <div className="hub-msg-col">
//             <div className="hub-msg-head">
//                 <SkeletonBlock width="110px" height="12px" />
//                 <SkeletonBlock width="40px" height="10px" />
//             </div>
//             <SkeletonBlock width={`${Math.round((isOwn ? 220 : 280) * widthVariance)}px`} height="52px" />
//         </div>
//     </div>
// );

// const ChannelSkeletonItem: React.FC = () => (
//     <div style={{ display: 'flex', alignItems: 'center', gap: 8, padding: '10px 12px', marginBottom: 4 }}>
//         <SkeletonBlock width="16px" height="16px" />
//         <SkeletonBlock width="120px" height="11px" />
//     </div>
// );

// const DmSkeletonItem: React.FC = () => (
//     <div style={{ display: 'flex', alignItems: 'center', gap: 8, padding: '8px 10px', marginBottom: 2 }}>
//         <SkeletonBlock width="24px" height="24px" style={{ borderRadius: 'var(--ch-round)' }} />
//         <SkeletonBlock width="130px" height="10px" />
//     </div>
// );

// const MemberRowSkeleton: React.FC = () => (
//     <div className="hub-member-row">
//         <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
//             <SkeletonBlock width="32px" height="32px" style={{ borderRadius: 'var(--ch-round)' }} />
//             <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
//                 <SkeletonBlock width="120px" height="10px" />
//                 <SkeletonBlock width="70px" height="8px" />
//             </div>
//         </div>
//         <SkeletonBlock width="82px" height="28px" />
//     </div>
// );

// const KpiSkeleton: React.FC<{ width: string }> = ({ width }) => (
//     <SkeletonBlock width={width} height="14px" />
// );

// const LoadGate: React.FC<{
//     status: LoadStatus;
//     onRetry: () => void;
//     skeleton: React.ReactNode;
//     errorLabel: string;
//     children: React.ReactNode;
// }> = ({ status, onRetry, skeleton, errorLabel, children }) => {
//     if (status === 'loading') return <>{skeleton}</>;
//     if (status === 'timeout' || status === 'error') {
//         return (
//             <div role="alert" style={{ padding: '1rem' }}>
//                 <div className="lfm-error-banner">
//                     <WifiOff size={16} />
//                     <span>
//                         {status === 'timeout'
//                             ? 'This is taking longer than expected. Check your connection and try again.'
//                             : `We couldn’t load ${errorLabel}.`}
//                     </span>
//                 </div>
//                 <button type="button" className="lfm-btn lfm-btn--ghost lfm-btn--sm" onClick={onRetry} style={{ marginTop: '0.75rem' }}>
//                     <RefreshCw size={12} /> Retry
//                 </button>
//             </div>
//         );
//     }
//     return <>{children}</>;
// };

// /* ============================================================
//    CODE BLOCK
//    ============================================================ */

// interface HighlighterProps { code: string; language: string; showLineNumbers?: boolean; padding?: number }

// const LazyHighlighter = lazy<React.ComponentType<HighlighterProps>>(async () => {
//     const [{ Prism }, styleMod] = await Promise.all([
//         import('react-syntax-highlighter'),
//         // @ts-ignore
//         import('react-syntax-highlighter/dist/esm/styles/prism/vsc-dark-plus'),
//     ]);
//     const style = (styleMod as any).default;
//     const Highlighter: React.FC<HighlighterProps> = ({ code, language, showLineNumbers, padding = 12 }) => (
//         <Prism
//             style={style}
//             language={language}
//             PreTag="div"
//             showLineNumbers={showLineNumbers}
//             customStyle={{ margin: 0, padding, background: '#0d1117', fontSize: '0.85rem', lineHeight: '1.4', fontFamily: 'Consolas, Monaco, "Courier New", monospace' }}
//         >
//             {code}
//         </Prism>
//     );
//     return { default: Highlighter };
// });

// const CodeFallback: React.FC<{ code: string; padding?: number }> = ({ code, padding = 12 }) => (
//     <pre style={{ margin: 0, padding, background: '#0d1117', color: '#c9d1d9', fontSize: '0.85rem', lineHeight: '1.4', fontFamily: 'Consolas, Monaco, "Courier New", monospace', whiteSpace: 'pre', overflowX: 'auto' }}>{code}</pre>
// );

// const HighlightedCode: React.FC<HighlighterProps> = props => (
//     <Suspense fallback={<CodeFallback code={props.code} padding={props.padding} />}>
//         <LazyHighlighter {...props} />
//     </Suspense>
// );

// interface ChatCodeBlockProps {
//     language: string;
//     codeString: string;
//     onOpenModal: (code: string, language: string, lineCount: number) => void;
// }

// const ChatCodeBlock: React.FC<ChatCodeBlockProps> = memo(({ language, codeString, onOpenModal }) => {
//     const [isExpanded, setIsExpanded] = useState(false);
//     const [isCopied, setIsCopied] = useState(false);
//     const lineCount = codeString.split('\n').length;
//     const isMedium = lineCount > 12 && lineCount <= 26;
//     const isClipped = lineCount > 12 && !isExpanded;

//     useEffect(() => {
//         if (!isCopied) return;
//         const t = setTimeout(() => setIsCopied(false), 2000);
//         return () => clearTimeout(t);
//     }, [isCopied]);

//     const copy = () => {
//         navigator.clipboard.writeText(codeString).then(() => setIsCopied(true)).catch(() => { });
//     };

//     return (
//         <div className="mlab-codeblock">
//             <div className="mlab-cb-bar mlab-cb-bar--top">
//                 <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
//                     <span style={{ fontWeight: 700 }}>{language}</span>
//                     <span style={{ opacity: 0.7 }}>({lineCount} lines)</span>
//                 </div>
//                 <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
//                     {lineCount > 12 && (
//                         <button type="button" className="hub-code-btn" onClick={() => onOpenModal(codeString, language, lineCount)} title="Expand in modal">
//                             <Maximize2 size={11} /> Expand
//                         </button>
//                     )}
//                     <button type="button" className={`hub-code-btn ${isCopied ? 'ok' : ''}`} onClick={copy}>
//                         {isCopied && <Check size={12} />}
//                         {isCopied ? 'Copied' : 'Copy'}
//                     </button>
//                 </div>
//             </div>

//             <div style={{ position: 'relative', maxHeight: isClipped ? 240 : 'none', overflow: isClipped ? 'hidden' : 'visible' }}>
//                 <div style={{ overflowX: 'auto' }}>
//                     <HighlightedCode code={codeString} language={language} />
//                 </div>
//                 {isClipped && (
//                     <div style={{ position: 'absolute', bottom: 0, left: 0, right: 0, height: 65, background: 'linear-gradient(to bottom, transparent, #0d1117)', pointerEvents: 'none' }} />
//                 )}
//             </div>

//             {lineCount > 12 && (
//                 <div className="mlab-cb-bar mlab-cb-bar--bottom">
//                     {isMedium ? (
//                         <button type="button" className="hub-code-link" onClick={() => setIsExpanded(p => !p)}>
//                             {isExpanded ? <><ChevronUp size={13} /> Collapse</> : <><ChevronDown size={13} /> Show more ({lineCount - 12} more lines)</>}
//                         </button>
//                     ) : (
//                         <button type="button" className="hub-code-link" onClick={() => onOpenModal(codeString, language, lineCount)}>
//                             <Maximize2 size={12} /> View all {lineCount} lines in modal
//                         </button>
//                     )}
//                 </div>
//             )}
//         </div>
//     );
// });

// /* ============================================================
//    SHARED MODAL SHELL
//    ============================================================ */

// const ModalShell: React.FC<{
//     title: React.ReactNode;
//     onClose: () => void;
//     width?: number;
//     height?: number | string;
//     footer?: React.ReactNode;
//     children: React.ReactNode;
// }> = ({ title, onClose, width = 520, height, footer, children }) => {
//     useEffect(() => {
//         const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') onClose(); };
//         window.addEventListener('keydown', onKey);
//         return () => window.removeEventListener('keydown', onKey);
//     }, [onClose]);

//     return createPortal(
//         <div className="lfm-overlay hub-modal-scope" onClick={onClose} style={{ zIndex: 9999 }}>
//             <div
//                 role="dialog"
//                 aria-modal="true"
//                 className="lfm-modal"
//                 onClick={e => e.stopPropagation()}
//                 style={{ maxWidth: width, height }}
//             >
//                 <div className="lfm-header">
//                     <h2 className="lfm-header__title">{title}</h2>
//                     <button type="button" className="lfm-close-btn" onClick={onClose} aria-label="Close"><X size={20} /></button>
//                 </div>
//                 <div className="lfm-body" style={{ minHeight: 0 }}>{children}</div>
//                 {footer && <div className="lfm-footer">{footer}</div>}
//             </div>
//         </div>,
//         document.body
//     );
// };

// type PenRoleKey = 'facilitator' | 'assessor' | 'moderator' | 'learner';

// const getPenRoleKey = (role?: string): PenRoleKey => {
//     const r = (role || '').toLowerCase();
//     if (r === 'facilitator' || r === 'assistant_facilitator') return 'facilitator';
//     if (r === 'assessor') return 'assessor';
//     if (r === 'moderator') return 'moderator';
//     return 'learner';
// };

// const getRoleBadge = (role: string) => {
//     const r = (role || '').toLowerCase();
//     if (r === 'facilitator' || r === 'assistant_facilitator') return <span className="hub-tag hub-tag--facilitator"><ShieldCheck size={10} /> Facilitator</span>;
//     if (r === 'assessor') return <span className="hub-tag hub-tag--assessor"><Bot size={10} /> Assessor</span>;
//     if (r === 'moderator') return <span className="hub-tag hub-tag--moderator"><ShieldCheck size={10} /> Moderator</span>;
//     if (r === 'admin' || r === 'super_admin' || r === 'assistant_admin') return <span className="hub-tag hub-tag--admin">Admin</span>;
//     return <span className="hub-tag">Learner</span>;
// };

// /* ============================================================
//    LIVE LINK UNFURLED PREVIEW CARD
//    ============================================================ */

// const LinkPreviewCard: React.FC<{
//     url: string;
//     compact?: boolean;
//     showRawUrlToggle?: boolean;
//     rawUrlVisible?: boolean;
//     onToggleRawUrl?: () => void;
//     onResolved?: (hasPreview: boolean) => void;
//     onDismiss?: () => void;
// }> = memo(({
//     url,
//     compact = false,
//     showRawUrlToggle = false,
//     rawUrlVisible = false,
//     onToggleRawUrl,
//     onResolved,
//     onDismiss,
// }) => {
//     const [data, setData] = useState<LinkPreviewData | null>(() =>
//         linkPreviewCache.has(url) ? (linkPreviewCache.get(url) ?? null) : buildFallbackPreview(url)
//     );
//     const [loading, setLoading] = useState<boolean>(() => !linkPreviewCache.has(url));
//     const [imgFailed, setImgFailed] = useState(false);
//     const [logoFailed, setLogoFailed] = useState(false);

//     useEffect(() => {
//         let cancelled = false;
//         setImgFailed(false);
//         setLogoFailed(false);
//         if (linkPreviewCache.has(url)) {
//             const cached = linkPreviewCache.get(url) ?? null;
//             setData(cached);
//             setLoading(false);
//             onResolved?.(!!cached);
//             return;
//         }
//         setLoading(true);
//         fetchLinkPreview(url).then(res => {
//             if (cancelled) return;
//             setData(res);
//             setLoading(false);
//             onResolved?.(!!res);
//         });
//         return () => { cancelled = true; };
//     }, [url, onResolved]);

//     if (!data) return null;

//     const hasBanner = Boolean(data.image && !imgFailed);
//     const hasLogo = Boolean(data.favicon && !logoFailed);

//     return (
//         <div className="hub-unfurl">
//             <div className="hub-unfurl-body">
//                 <div className="hub-unfurl-site">
//                     {hasLogo && (
//                         <img
//                             src={data.favicon}
//                             alt=""
//                             width={16}
//                             height={16}
//                             style={{ flexShrink: 0, objectFit: 'contain' }}
//                             onError={() => setLogoFailed(true)}
//                         />
//                     )}
//                     <span>{data.siteName || url}</span>
//                     {loading && <Loader2 size={11} className="lfm-spin" style={{ marginLeft: 4 }} />}
//                     {showRawUrlToggle && onToggleRawUrl && (
//                         <button
//                             type="button"
//                             onClick={onToggleRawUrl}
//                             className="hub-unfurl-dismiss"
//                             style={{ marginLeft: onDismiss ? 4 : 'auto', fontSize: '0.62rem', fontFamily: 'var(--font-heading)', letterSpacing: '0.06em', textTransform: 'uppercase', padding: '1px 6px' }}
//                         >
//                             {rawUrlVisible ? 'Hide URL' : 'Show URL'}
//                         </button>
//                     )}
//                     {onDismiss && (
//                         <button
//                             type="button"
//                             onClick={onDismiss}
//                             aria-label="Dismiss link preview"
//                             title="Remove link preview"
//                             className="hub-unfurl-dismiss"
//                         >
//                             <X size={13} />
//                         </button>
//                     )}
//                 </div>

//                 <a
//                     href={url}
//                     target="_blank"
//                     rel="noopener noreferrer"
//                     className="hub-unfurl-title"
//                 >
//                     {data.title}
//                 </a>

//                 {!compact && data.description && (
//                     <p className="hub-unfurl-desc">{data.description}</p>
//                 )}

//                 {!compact && hasBanner && (
//                     <a href={url} target="_blank" rel="noopener noreferrer" className="hub-unfurl-media">
//                         <img
//                             src={data.image}
//                             alt={data.title}
//                             loading="lazy"
//                             onError={() => setImgFailed(true)}
//                         />
//                     </a>
//                 )}
//             </div>

//             {compact && hasBanner ? (
//                 <a href={url} target="_blank" rel="noopener noreferrer" className="hub-unfurl-thumb">
//                     <img
//                         src={data.image}
//                         alt={data.title}
//                         loading="lazy"
//                         onError={() => setImgFailed(true)}
//                     />
//                 </a>
//             ) : !hasBanner && hasLogo ? (
//                 <a
//                     href={url}
//                     target="_blank"
//                     rel="noopener noreferrer"
//                     className="hub-unfurl-logo"
//                     title={data.siteName || data.title}
//                 >
//                     <img
//                         src={data.favicon}
//                         alt={`${data.siteName || 'Website'} logo`}
//                         loading="lazy"
//                         onError={() => setLogoFailed(true)}
//                     />
//                 </a>
//             ) : null}
//         </div>
//     );
// });

// /* ============================================================
//    MEMOISED ROWS
//    ============================================================ */

// interface MessageRowProps {
//     msg: ChatMessage;
//     isOwn: boolean;
//     grouped: boolean;
//     showNewDivider: boolean;
//     canDelete: boolean;
//     myUid: string;
//     myName: string;
//     nameByUid: Map<string, string>;
//     photoByUid: Map<string, string>;
//     registerEl: (id: string, el: HTMLDivElement | null) => void;
//     onToggleReaction: (messageId: string, emoji: string, hasReacted: boolean) => void;
//     onReply: (msg: ChatMessage) => void;
//     onForward: (msg: ChatMessage) => void;
//     onDelete: (messageId: string) => void;
//     onPreview: (att: AttachmentItem) => void;
//     onOpenCode: (code: string, language: string, lineCount: number) => void;
//     onInspectProfile: (uid: string, fallbackName: string, fallbackRole: string) => void;
// }

// const NEEDS_MARKDOWN = /[`*_#>[\]~|]|^\s*([-+]|\d+\.)\s/m;

// const ReactionChip: React.FC<{
//     emoji: string;
//     uids: string[];
//     mine: boolean;
//     myUid: string;
//     nameByUid: Map<string, string>;
//     onClick: () => void;
// }> = ({ emoji, uids, mine, myUid, nameByUid, onClick }) => {
//     const [open, setOpen] = useState(false);
//     const safeUids = Array.isArray(uids) ? uids : [];
//     const names = useMemo(() => {
//         const list = safeUids.filter(u => u !== myUid).map(u => nameByUid.get(u) || pseudonymFor(u));
//         return safeUids.includes(myUid) ? ['You', ...list] : list;
//     }, [safeUids, myUid, nameByUid]);

//     return (
//         <span className="hub-react-wrap"
//             onMouseEnter={() => setOpen(true)} onMouseLeave={() => setOpen(false)}
//             onFocus={() => setOpen(true)} onBlur={() => setOpen(false)}>
//             <button type="button" className={`hub-reaction ${mine ? 'mine' : ''}`} onClick={onClick}
//                 aria-label={`${emoji} reacted by ${joinNames(names)}. ${mine ? 'Click to remove your reaction' : 'Click to add yours'}`}>
//                 <span className="hub-react-emoji">{emoji}</span>
//                 <span key={uids.length} className="hub-react-count">{uids.length}</span>
//             </button>
//             {open && (
//                 <span role="tooltip" className="hub-react-tip">
//                     <span className="hub-react-tip-emoji">{emoji}</span>
//                     <span className="hub-react-tip-names">{joinNames(names)}</span>
//                     <span className="hub-react-tip-sub">reacted with {emoji}</span>
//                 </span>
//             )}
//         </span>
//     );
// };

// const MessageRowInner: React.FC<MessageRowProps> = ({
//     msg, isOwn, grouped, showNewDivider, canDelete, myUid, myName, nameByUid, photoByUid,
//     registerEl, onToggleReaction, onReply, onForward, onDelete, onPreview, onOpenCode, onInspectProfile
// }) => {
//     const [hovered, setHovered] = useState(false);
//     const [pickerOpen, setPickerOpen] = useState(false);
//     const [confirmDelete, setConfirmDelete] = useState(false);
//     const [previewReady, setPreviewReady] = useState(true);
//     const [showRawUrl, setShowRawUrl] = useState(false);
//     const name = safeName(msg.senderName, msg.senderId);
//     const avatarUrl = photoByUid.get(msg.senderId);
//     const penRole = getPenRoleKey(msg.senderRole);
//     const safeText = typeof msg.text === 'string' ? msg.text : '';
//     const urls = useMemo(() => extractUrls(safeText), [safeText]);
//     const linkOnly = useMemo(() => isLinkOnlyMessage(safeText, urls), [safeText, urls]);
//     const hideRawLinkText = linkOnly && previewReady && !showRawUrl;

//     const displayText = useMemo(() => {
//         if (!safeText || hideRawLinkText) return '';
//         if (!previewReady || showRawUrl || urls.length === 0) return safeText;
//         const previewSet = new Set(urls.slice(0, 2));
//         return safeText
//             .split('\n')
//             .filter(line => !previewSet.has(line.trim()))
//             .join('\n')
//             .trim();
//     }, [safeText, hideRawLinkText, previewReady, showRawUrl, urls]);
//     const reactions = Object.entries(msg.reactions || {}).filter(
//         ([, uids]) => Array.isArray(uids) && uids.length > 0
//     );
//     const timeLabel = msg.createdAt ? formatTime(getMsgTimeMs(msg)) : 'sending…';

//     useEffect(() => {
//         if (!hovered) { setPickerOpen(false); setConfirmDelete(false); }
//     }, [hovered]);
//     useEffect(() => {
//         if (!confirmDelete) return;
//         const t = setTimeout(() => setConfirmDelete(false), 3000);
//         return () => clearTimeout(t);
//     }, [confirmDelete]);

//     const mentionNames = useMemo(() => {
//         const out: string[] = [];
//         const list = Array.isArray(msg.mentions) ? msg.mentions : [];
//         list.forEach(uid => {
//             if (uid === myUid) out.push(myName);
//             else { const n = nameByUid.get(uid); if (n) out.push(n); }
//         });
//         return out;
//     }, [msg.mentions, nameByUid, myUid, myName]);

//     const markdownComponents = useMemo(() => ({
//         a: ({ href, children }: any) => {
//             if (href === '#mention') return <span className="hub-mention">{children}</span>;
//             const childStr = Array.isArray(children) ? children.join('') : String(children ?? '');
//             const displayLabel = href && childStr === href ? formatShortUrlLabel(href) : children;
//             return (
//                 <a href={href} title={href} target="_blank" rel="noopener noreferrer">
//                     {displayLabel}
//                 </a>
//             );
//         },
//         code: ({ inline, className, children }: any) => {
//             const codeString = String(children).replace(/\n$/, '');
//             const match = /language-(\w+)/.exec(className || '');
//             const isBlock = inline === false || !!match || codeString.includes('\n');
//             if (!isBlock) {
//                 return <code style={{ fontFamily: 'Consolas, monospace', fontSize: '0.85em' }}>{children}</code>;
//             }
//             return <ChatCodeBlock language={match ? match[1] : 'text'} codeString={codeString} onOpenModal={onOpenCode} />;
//         },
//         pre: ({ children }: any) => <>{children}</>,
//         p: ({ children }: any) => <p style={{ margin: '0 0 4px' }}>{children}</p>
//     }), [onOpenCode]);

//     const body = useMemo(() => {
//         if (!displayText) return null;
//         if (mentionNames.length === 0 && !NEEDS_MARKDOWN.test(displayText) && urls.length === 0) {
//             return <div className="mlab-md" style={{ whiteSpace: 'pre-wrap' }}>{displayText}</div>;
//         }
//         return (
//             <div className="mlab-md">
//                 <ReactMarkdown components={markdownComponents as any}>
//                     {formatChatText(displayText, mentionNames)}
//                 </ReactMarkdown>
//             </div>
//         );
//     }, [displayText, urls.length, mentionNames, markdownComponents]);

//     return (
//         <>
//             {showNewDivider && <div className="hub-divider-new">NEW MESSAGES</div>}
//             <div
//                 className={`hub-msg-row mlab-fade-in ${isOwn ? 'hub-msg-row--own' : ''} ${grouped ? 'hub-msg-row--grouped' : ''} ${!msg.createdAt ? 'hub-pending' : ''}`}
//                 data-msg-id={msg.id}
//                 ref={el => registerEl(msg.id, el)}
//                 onMouseEnter={() => setHovered(true)}
//                 onMouseLeave={() => setHovered(false)}
//                 onTouchStart={() => setHovered(true)}
//             >
//                 {grouped ? (
//                     <div className="hub-avatar-spacer" aria-hidden><span className="hub-ghost-time">{timeLabel}</span></div>
//                 ) : (
//                     <button
//                         type="button"
//                         className={`hub-avatar ${isOwn ? 'hub-avatar--own' : ''} ${penRole !== 'learner' ? `hub-avatar--${penRole}` : ''}`}
//                         onClick={() => onInspectProfile(msg.senderId, name, msg.senderRole)}
//                         title={`View ${name}'s profile`}
//                         style={{ width: 34, height: 34, fontSize: '0.72rem', cursor: 'pointer' }}
//                     >
//                         {avatarUrl ? <img src={avatarUrl} alt={name} /> : initials(name)}
//                     </button>
//                 )}

//                 <div className="hub-msg-col">
//                     {!grouped && (
//                         <div className="hub-msg-head">
//                             <button type="button" className="hub-name-btn" onClick={() => onInspectProfile(msg.senderId, name, msg.senderRole)}>
//                                 {isOwn ? 'You' : name}
//                             </button>
//                             {msg.senderRole?.toLowerCase() !== 'learner' && getRoleBadge(msg.senderRole)}
//                             <span className="hub-time">{timeLabel}</span>
//                         </div>
//                     )}

//                     <div className={`hub-bubble ${isOwn ? 'hub-bubble--own' : ''} ${!isOwn && penRole !== 'learner' ? `hub-bubble--${penRole}` : ''}`}>
//                         {msg.forwardedFrom && (
//                             <div className="hub-meta">
//                                 <Share2 size={11} /> Forwarded from {safeName(msg.forwardedFrom.originalSender, '')} in {msg.forwardedFrom.channelName}
//                             </div>
//                         )}
//                         {msg.replyTo && (
//                             <div className="hub-quote">
//                                 <strong>{safeName(msg.replyTo.senderName, '')}</strong>
//                                 <div style={{ whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis', maxWidth: 320 }}>{redactDigits(msg.replyTo.text)}</div>
//                             </div>
//                         )}

//                         {body}

//                         {urls.length > 0 && (
//                             <div style={{ display: 'flex', flexDirection: 'column', gap: 4, marginTop: hideRawLinkText ? 0 : 4 }}>
//                                 {urls.slice(0, 2).map((u, idx) => (
//                                     <LinkPreviewCard
//                                         key={u}
//                                         url={u}
//                                         showRawUrlToggle={idx === 0 && displayText !== safeText}
//                                         rawUrlVisible={showRawUrl}
//                                         onToggleRawUrl={() => setShowRawUrl(v => !v)}
//                                         onResolved={idx === 0 ? setPreviewReady : undefined}
//                                     />
//                                 ))}
//                             </div>
//                         )}

//                         {(msg.attachments || []).filter(a => isSafeHttpUrl(a.url)).map(att => {
//                             const isImage = att.type?.startsWith('image/');
//                             return (
//                                 <div key={att.url} style={{ marginTop: 6 }}>
//                                     {isImage && (
//                                         <img src={att.url} alt={att.name} loading="lazy" decoding="async" onClick={() => onPreview(att)}
//                                             style={{ maxWidth: 260, maxHeight: 200, cursor: 'zoom-in', display: 'block', marginBottom: 4, border: '1px solid var(--mlab-border)' }} />
//                                     )}
//                                     <div className="hub-file">
//                                         {isImage ? <ImageIcon size={14} /> : <FileText size={14} />}
//                                         <button type="button" onClick={() => onPreview(att)}>{att.name}</button>
//                                         <span className="hub-file-size">{formatBytes(att.size)}</span>
//                                         <a href={att.url} target="_blank" rel="noopener noreferrer" download aria-label={`Download ${att.name}`}><Download size={13} /></a>
//                                     </div>
//                                 </div>
//                             );
//                         })}

//                         {hovered && (
//                             <div className="hub-hover-bar" style={{ [isOwn ? 'left' : 'right']: 8 }}>
//                                 {QUICK_REACTIONS.map(emo => {
//                                     const raw = msg.reactions?.[emo];
//                                     const has = Array.isArray(raw) && raw.includes(myUid);
//                                     return (
//                                         <button key={emo} type="button" className={has ? 'on' : ''} aria-label={`React ${emo}`}
//                                             onClick={() => onToggleReaction(msg.id, emo, has)}>{emo}</button>
//                                     );
//                                 })}
//                                 <button type="button" title="Add reaction" aria-label="Add reaction" onClick={() => setPickerOpen(p => !p)}><SmilePlus size={15} /></button>
//                                 <span className="hub-hover-sep" />
//                                 <button type="button" title="Reply" aria-label="Reply" onClick={() => onReply(msg)}><CornerUpLeft size={14} /></button>
//                                 <button type="button" title="Forward" aria-label="Forward" onClick={() => onForward(msg)}><Share2 size={14} /></button>
//                                 {canDelete && (confirmDelete ? (
//                                     <button type="button" className="danger" onClick={() => onDelete(msg.id)}>Delete?</button>
//                                 ) : (
//                                     <button type="button" title="Delete message" aria-label="Delete message" onClick={() => setConfirmDelete(true)}><Trash2 size={14} /></button>
//                                 ))}
//                                 {pickerOpen && (
//                                     <div className="hub-react-picker">
//                                         {PICKER_EMOJIS.map(emo => {
//                                             const raw = msg.reactions?.[emo];
//                                             const has = Array.isArray(raw) && raw.includes(myUid);
//                                             return (
//                                                 <button key={emo} type="button" onClick={() => {
//                                                     onToggleReaction(msg.id, emo, has);
//                                                     setPickerOpen(false);
//                                                 }}>{emo}</button>
//                                             );
//                                         })}
//                                     </div>
//                                 )}
//                             </div>
//                         )}
//                     </div>

//                     {reactions.length > 0 && (
//                         <div className="hub-reactions">
//                             {reactions.map(([emoji, uids]) => (
//                                 <ReactionChip key={emoji} emoji={emoji} uids={uids} mine={uids.includes(myUid)} myUid={myUid}
//                                     nameByUid={nameByUid} onClick={() => onToggleReaction(msg.id, emoji, uids.includes(myUid))} />
//                             ))}
//                             <button type="button" className="hub-reaction hub-reaction--add" aria-label="Add reaction"
//                                 onClick={() => { setHovered(true); setPickerOpen(true); }}>
//                                 <SmilePlus size={13} />
//                             </button>
//                         </div>
//                     )}
//                 </div>
//             </div>
//         </>
//     );
// };

// const MessageRow = memo(MessageRowInner, (p, n) =>
//     p.msg.id === n.msg.id &&
//     p.msg.text === n.msg.text &&
//     (p.msg.createdAt == null) === (n.msg.createdAt == null) &&
//     JSON.stringify(p.msg.reactions || {}) === JSON.stringify(n.msg.reactions || {}) &&
//     (p.msg.attachments?.length || 0) === (n.msg.attachments?.length || 0) &&
//     p.isOwn === n.isOwn &&
//     p.grouped === n.grouped &&
//     p.canDelete === n.canDelete &&
//     p.showNewDivider === n.showNewDivider &&
//     p.nameByUid === n.nameByUid &&
//     p.photoByUid === n.photoByUid &&
//     p.myName === n.myName &&
//     p.onToggleReaction === n.onToggleReaction &&
//     p.onDelete === n.onDelete &&
//     p.onOpenCode === n.onOpenCode &&
//     p.onInspectProfile === n.onInspectProfile
// );

// interface DmRowProps {
//     person: Person;
//     dmId: string;
//     active: boolean;
//     online: boolean;
//     unread: number;
//     onOpen: (p: Person) => void;
//     onInspect: (p: Person) => void;
// }

// const DmRow = memo<DmRowProps>(({ person, active, online, unread, onOpen, onInspect }) => {
//     const penRole = getPenRoleKey(person.role);
//     const shortRoleLabel =
//         penRole === 'facilitator' ? 'Fac' :
//             penRole === 'assessor' ? 'Assessor' :
//                 penRole === 'moderator' ? 'Mod' : '';

//     return (
//         <div className={`hub-nav-item hub-dm-row ${penRole !== 'learner' ? `hub-dm-row--${penRole}` : ''} ${active ? 'active' : ''} ${unread ? 'unread' : ''}`}>
//             <button type="button" className="hub-dm-main" onClick={() => onOpen(person)}>
//                 <span className={`hub-avatar ${penRole !== 'learner' ? `hub-avatar--${penRole}` : ''}`} style={{ width: 24, height: 24, fontSize: '0.62rem' }}>
//                     {person.photoURL ? <img src={person.photoURL} alt={person.fullName} /> : initials(person.fullName)}
//                     <span className={`hub-presence ${online ? 'on' : ''}`} aria-label={online ? 'Online' : 'Offline'} />
//                 </span>
//                 <span className="hub-nav-label">{person.fullName}</span>
//                 {shortRoleLabel && (
//                     <span className={`hub-role-pill hub-role-pill--${penRole}`}>{shortRoleLabel}</span>
//                 )}
//                 {unread > 0 && !active && <span className="hub-badge">{unread > 99 ? '99+' : unread}</span>}
//             </button>
//             <button type="button" className="hub-dm-info" onClick={() => onInspect(person)}
//                 title={`View ${person.fullName}'s profile`} aria-label={`View ${person.fullName}'s profile`}>
//                 <UserIcon size={13} />
//             </button>
//         </div>
//     );
// });

// /* ============================================================
//    PROFILE INSPECTOR DRAWER
//    ============================================================ */

// interface ProfileInspectorProps {
//     person: Person;
//     isOnline: boolean;
//     cohortName: string;
//     isSelf: boolean;
//     canSeeEmail: boolean;
//     onClose: () => void;
//     onMessageUser: (p: Person) => void;
// }

// const ProfileInspectorDrawer: React.FC<ProfileInspectorProps> = memo(({
//     person, isOnline, cohortName, isSelf, canSeeEmail, onClose, onMessageUser
// }) => (
//     <aside aria-label="Member profile" className="hub-drawer">
//         <div className="lfm-header hub-bar">
//             <h2 className="lfm-header__title"><UserIcon size={14} /> Profile</h2>
//             <button type="button" className="lfm-close-btn" onClick={onClose} aria-label="Close profile panel"><X size={18} /></button>
//         </div>

//         <div className="hub-drawer-body">
//             <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'center', textAlign: 'center', paddingBottom: '1rem', borderBottom: '1px solid var(--mlab-border)' }}>
//                 <div className="hub-avatar hub-avatar--own" style={{ width: 88, height: 88, fontSize: '1.6rem', borderWidth: 2, marginBottom: '0.75rem' }}>
//                     {person.photoURL ? <img src={person.photoURL} alt={person.fullName} /> : initials(person.fullName)}
//                 </div>

//                 <div style={{ fontFamily: 'var(--font-heading)', fontSize: '1.05rem', fontWeight: 700, letterSpacing: '0.05em', textTransform: 'uppercase', color: 'var(--mlab-blue)' }}>
//                     {person.fullName} {isSelf && '(You)'}
//                 </div>

//                 <div style={{ display: 'flex', alignItems: 'center', gap: 8, marginTop: 6 }}>
//                     {getRoleBadge(person.role)}
//                     <span style={{ display: 'inline-flex', alignItems: 'center', gap: 5, fontFamily: 'var(--font-heading)', fontSize: '0.68rem', fontWeight: 700, letterSpacing: '0.08em', textTransform: 'uppercase', color: isOnline ? 'var(--ch-accent-deep)' : 'var(--mlab-grey)' }}>
//                         <span style={{ width: 8, height: 8, borderRadius: 'var(--ch-round)', background: isOnline ? 'var(--ch-accent)' : 'var(--mlab-grey-lt)', display: 'inline-block' }} />
//                         {isOnline ? 'Active now' : 'Offline'}
//                     </span>
//                 </div>
//             </div>

//             {!isSelf && (
//                 <button type="button" className="lfm-btn lfm-btn--primary lfm-btn--block" onClick={() => onMessageUser(person)}>
//                     <MessageSquare size={14} color="var(--mlab-green)" /> Direct Message
//                 </button>
//             )}

//             <div>
//                 <div className="lfm-section-hdr"><FileText size={13} /> About / Bio</div>
//                 <div className="lfm-flags-panel" style={{ fontSize: '0.84rem', lineHeight: 1.5, color: person.bio ? 'var(--mlab-blue)' : 'var(--mlab-grey)', fontStyle: person.bio ? 'normal' : 'italic' }}>
//                     {person.bio || 'No bio added yet.'}
//                 </div>
//             </div>

//             <div>
//                 <div className="lfm-section-hdr"><Layers size={13} /> Cohort &amp; Info</div>
//                 <div style={{ display: 'flex', flexDirection: 'column', gap: '0.65rem' }}>
//                     <div className="lfm-flags-panel" style={{ gap: '0.2rem' }}>
//                         <span className="hub-drawer-label">Assigned Cohort</span>
//                         <span style={{ fontWeight: 700, color: 'var(--mlab-blue)', fontSize: '0.88rem' }}>
//                             {person.cohortName || cohortName || 'Active Cohort'}
//                         </span>
//                     </div>

//                     {canSeeEmail && person.email && (
//                         <div className="lfm-flags-panel" style={{ flexDirection: 'row', alignItems: 'center', gap: 8 }}>
//                             <Mail size={13} color="var(--mlab-blue)" style={{ flexShrink: 0 }} />
//                             <span style={{ color: 'var(--mlab-blue)', fontSize: '0.82rem', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{person.email}</span>
//                         </div>
//                     )}
//                 </div>
//             </div>
//         </div>
//     </aside>
// ));

// /* ============================================================
//    SMALL SHARED UI
//    ============================================================ */

// const CohortSelect: React.FC<{
//     cohorts: Array<{ id: string; name: string }>;
//     value: string;
//     onChange: (id: string) => void;
// }> = ({ cohorts, value, onChange }) => (
//     <label className="hub-cohort">
//         <span>Cohort:</span>
//         <select aria-label="Select cohort" className="lfm-select mlab-hub-input" value={value} onChange={e => onChange(e.target.value)}>
//             {cohorts.map(c => <option key={c.id} value={c.id}>{c.name}</option>)}
//         </select>
//     </label>
// );

// /* ============================================================
//    ERROR BOUNDARY
//    ============================================================ */

// class HubErrorBoundary extends React.Component<{ children: React.ReactNode }, { hasError: boolean }> {
//     state = { hasError: false };
//     static getDerivedStateFromError() { return { hasError: true }; }
//     componentDidCatch(err: unknown) { console.error('[CommunityHub] render crash:', err); }
//     render() {
//         if (this.state.hasError) {
//             return (
//                 <div role="alert" style={{ padding: '2rem' }}>
//                     <div className="lfm-error-banner">
//                         <AlertCircle size={16} />
//                         <span>Something went wrong loading the Community Hub.</span>
//                     </div>
//                     <button type="button" className="lfm-btn lfm-btn--primary" onClick={() => this.setState({ hasError: false })} style={{ marginTop: '1rem' }}>
//                         <RefreshCw size={13} /> Try again
//                     </button>
//                 </div>
//             );
//         }
//         return this.props.children;
//     }
// }

// /* ============================================================
//    MAIN COMPONENT
//    ============================================================ */

// const CommunityHubInner: React.FC<CommunityHubProps> = ({ cohortId, user, cohorts = [], onCohortChange }) => {
//     const [initialUrl] = useState<HubUrlState>(readHubUrlState);
//     const [localCohortId, setLocalCohortId] = useState<string>(initialUrl.cohort || cohortId || '');
//     const effectiveCohortId = localCohortId || cohortId || '';
//     const urlChannelRef = useRef(initialUrl.channel);
//     const urlDmRef = useRef(initialUrl.dm);

//     const urlCohortRef = useRef(initialUrl.cohort);
//     const urlCohortTriesRef = useRef(0);
//     useEffect(() => {
//         const want = urlCohortRef.current;
//         if (want) {
//             if (cohortId === want) {
//                 urlCohortRef.current = '';
//             } else if (cohorts.length > 0 && !cohorts.some(c => c.id === want)) {
//                 urlCohortRef.current = '';
//             } else if (urlCohortTriesRef.current < 6) {
//                 urlCohortTriesRef.current += 1;
//                 try { onCohortChange?.(want); } catch (err) { console.error('[CommunityHub] onCohortChange threw:', err); }
//                 return;
//             } else {
//                 urlCohortRef.current = '';
//             }
//         }
//         if (cohortId && cohortId !== localCohortId) setLocalCohortId(cohortId);
//         // eslint-disable-next-line react-hooks/exhaustive-deps
//     }, [cohortId, cohorts]);

//     useEffect(() => {
//         if (cohorts.length === 0) return;
//         const ids = cohorts.map(c => c.id);
//         if (ids.includes(effectiveCohortId)) return;
//         const target = ids.includes(cohortId) ? cohortId : ids[0];
//         dlog('cohort not in list, correcting →', target);
//         urlChannelRef.current = '';
//         urlDmRef.current = '';
//         urlCohortRef.current = '';
//         setLocalCohortId(target);
//         if (target !== cohortId) { try { onCohortChange?.(target); } catch { /* ignore */ } }
//         // eslint-disable-next-line react-hooks/exhaustive-deps
//     }, [cohorts, effectiveCohortId, cohortId]);

//     const myName = safeName(user.fullName, user.uid);
//     const isStaff = STAFF_ROLES.includes(user.role?.toLowerCase());

//     /* ── Core data state ── */
//     const [channels, setChannels] = useState<Channel[]>([]);
//     const [channelsStatus, setChannelsStatus] = useState<LoadStatus>('loading');
//     const [channelsRetryNonce, setChannelsRetryNonce] = useState(0);
//     const channelsRef = useRef<Channel[]>([]);
//     useEffect(() => { channelsRef.current = channels; }, [channels]);

//     const [activeChannel, setActiveChannel] = useState<string>('');
//     const [activeDmUser, setActiveDmUser] = useState<Person | null>(null);

//     const PAGE_SIZE = 35;
//     const [liveMessages, setLiveMessages] = useState<ChatMessage[]>([]);
//     const [olderMessages, setOlderMessages] = useState<ChatMessage[]>([]);
//     const [isLoadingOlder, setIsLoadingOlder] = useState(false);
//     const [hasMoreHistory, setHasMoreHistory] = useState(false);
//     const oldestCursorRef = useRef<QueryDocumentSnapshot | null>(null);
//     const loadingOlderLockRef = useRef(false);
//     const scrollRestoreRef = useRef<{ prevHeight: number; prevTop: number } | null>(null);

//     const messages = useMemo(() => {
//         if (olderMessages.length === 0) return liveMessages;
//         const liveIds = new Set(liveMessages.map(m => m.id));
//         const filteredOlder = olderMessages.filter(m => !liveIds.has(m.id));
//         return [...filteredOlder, ...liveMessages];
//     }, [olderMessages, liveMessages]);

//     const [feedStatus, setFeedStatus] = useState<LoadStatus>('loading');
//     const [feedRetryNonce, setFeedRetryNonce] = useState(0);

//     const [rosterStatus, setRosterStatus] = useState<LoadStatus>('loading');
//     const [rosterRetryNonce, setRosterRetryNonce] = useState(0);
//     const [cohortUsers, setCohortUsers] = useState<Person[]>([]);
//     const [cohortStaff, setCohortStaff] = useState<Person[]>([]);
//     const [staffLoaded, setStaffLoaded] = useState(false);
//     const rosterLoadedAtRef = useRef(0);
//     const [rosterPartial, setRosterPartial] = useState(false);

//     const [unreadStubs, setUnreadStubs] = useState<UnreadStub[]>([]);
//     const [bgEnabled, setBgEnabled] = useState(false);
//     const [readTick, setReadTick] = useState(0);
//     const [onlineUserIds, setOnlineUserIds] = useState<Set<string>>(new Set());

//     /* ── Composer state ── */
//     const [hasDraft, setHasDraft] = useState(false);
//     const [draftPreviewUrl, setDraftPreviewUrl] = useState<string | null>(null);
//     const [dismissedPreviewUrls, setDismissedPreviewUrls] = useState<Set<string>>(new Set());
//     const [isSending, setIsSending] = useState(false);
//     const [replyingTo, setReplyingTo] = useState<ChatMessage | null>(null);
//     const [stagedAttachment, setStagedAttachment] = useState<File | null>(null);
//     const [isUploadingAttachment, setIsUploadingAttachment] = useState(false);
//     const [uploadProgress, setUploadProgress] = useState(0);
//     const [attachmentError, setAttachmentError] = useState<string | null>(null);
//     const [mentionSearch, setMentionSearch] = useState<string | null>(null);
//     const [showEmojiPopover, setShowEmojiPopover] = useState(false);
//     const [activeFormats, setActiveFormats] = useState({
//         bold: false, italic: false, strike: false, ul: false, ol: false, quote: false, code: false, codeBlock: false,
//     });
//     const [mentionSelectedIdx, setMentionSelectedIdx] = useState(0);

//     /* ── UI & Profile Drawer state ── */
//     const [isChatFullscreen, setIsChatFullscreen] = useState(false);
//     const [inspectedPerson, setInspectedPerson] = useState<Person | null>(null);
//     const [dmSearch, setDmSearch] = useState(initialUrl.q);
//     const [showJump, setShowJump] = useState(false);
//     const [channelsCollapsed, setChannelsCollapsed] = useState(false);
//     const [dmsCollapsed, setDmsCollapsed] = useState(false);
//     const [dmVisibleCount, setDmVisibleCount] = useState(DM_PAGE_SIZE);

//     const [showCreateModal, setShowCreateModal] = useState(false);
//     const [newChannelName, setNewChannelName] = useState('');
//     const [isNewChannelPrivate, setIsNewChannelPrivate] = useState(false);
//     const [isCreatingChannel, setIsCreatingChannel] = useState(false);
//     const [selectedMembers, setSelectedMembers] = useState<string[]>([]);

//     const [showManageMembersModal, setShowManageMembersModal] = useState(false);
//     const [memberSearchQuery, setMemberSearchQuery] = useState('');
//     const [memberFilterTab, setMemberFilterTab] = useState<'all' | 'in_channel' | 'available'>('all');
//     const [updatingMemberId, setUpdatingMemberId] = useState<string | null>(null);

//     const [forwardingMsg, setForwardingMsg] = useState<ChatMessage | null>(null);
//     const [previewFile, setPreviewFile] = useState<AttachmentItem | null>(null);
//     const [activeCodeModal, setActiveCodeModal] = useState<{ code: string; language: string; lineCount: number } | null>(null);

//     const [showSnippetModal, setShowSnippetModal] = useState(false);
//     const [snippetLanguage, setSnippetLanguage] = useState('html');
//     const [snippetCode, setSnippetCode] = useState('');
//     const [snippetComment, setSnippetComment] = useState('');

//     useEffect(() => {
//         if (!isChatFullscreen) return;
//         const prevOverflow = document.body.style.overflow;
//         document.body.style.overflow = 'hidden';

//         const onKeyDown = (e: KeyboardEvent) => {
//             if (
//                 e.key === 'Escape' &&
//                 !showCreateModal && !showManageMembersModal && !forwardingMsg &&
//                 !showSnippetModal && !activeCodeModal && !previewFile
//             ) {
//                 setIsChatFullscreen(false);
//             }
//         };
//         window.addEventListener('keydown', onKeyDown);
//         return () => {
//             document.body.style.overflow = prevOverflow;
//             window.removeEventListener('keydown', onKeyDown);
//         };
//     }, [isChatFullscreen, showCreateModal, showManageMembersModal, forwardingMsg, showSnippetModal, activeCodeModal, previewFile]);

//     /* ── Unread state ── */
//     const [unreadIds, setUnreadIds] = useState<Set<string>>(new Set());
//     const [initialUnreadId, setInitialUnreadId] = useState<string | null>(null);
//     const [unreadAboveCount, setUnreadAboveCount] = useState(0);
//     const [unreadBelowCount, setUnreadBelowCount] = useState(0);

//     /* ── Refs ── */
//     const fileInputRef = useRef<HTMLInputElement>(null);
//     const feedContainerRef = useRef<HTMLDivElement>(null);
//     const editorRef = useRef<HTMLDivElement>(null);
//     const mentionRangeRef = useRef<{ node: Text; start: number; end: number } | null>(null);
//     const messageElementsRef = useRef(new Map<string, HTMLDivElement>());
//     const activeChannelRef = useRef<string>(activeChannel);
//     useEffect(() => { activeChannelRef.current = activeChannel; }, [activeChannel]);
//     const nearBottomRef = useRef(true);
//     const initialScrollPendingRef = useRef(true);
//     const prevLastIdRef = useRef<string | null>(null);
//     const scrollRafRef = useRef<number | null>(null);
//     const lastSendAtRef = useRef(0);
//     const dmCreatedRef = useRef<Set<string>>(new Set());
//     const syncedCohortsRef = useRef<Set<string>>(new Set());

//     /* ── Derived ── */
//     const activeCohortName = useMemo(
//         () => cohorts.find(c => c.id === effectiveCohortId)?.name || `Cohort #${effectiveCohortId.slice(0, 8).toUpperCase()}`,
//         [cohorts, effectiveCohortId]
//     );
//     const activeChannelData = channels.find(c => c.id === activeChannel);
//     const rosterReady = rosterStatus === 'ready';
//     const feedReady = feedStatus === 'ready';
//     const visibleChannels = useMemo(() => channels.filter(c => !c.isDirect), [channels]);

//     const allMentionableUsers = useMemo(() => {
//         const seen = new Set<string>();
//         const out: Person[] = [];
//         [...cohortStaff, ...cohortUsers].forEach(p => {
//             if (p.uid === user.uid || seen.has(p.uid)) return;
//             seen.add(p.uid);
//             out.push(p);
//         });
//         return out;
//     }, [cohortStaff, cohortUsers, user.uid]);

//     const personByUid = useMemo(() => {
//         const m = new Map<string, Person>();
//         allMentionableUsers.forEach(p => m.set(p.uid, p));
//         const selfProf = profileCache.get(user.uid);
//         m.set(user.uid, {
//             uid: user.uid,
//             fullName: myName,
//             role: user.role || 'learner',
//             photoURL: selfProf?.photoURL,
//             bio: selfProf?.bio,
//             email: selfProf?.email,
//         });
//         return m;
//     }, [allMentionableUsers, user.uid, user.role, myName]);

//     const nameByUid = useMemo(() => {
//         const m = new Map<string, string>();
//         allMentionableUsers.forEach(p => m.set(p.uid, p.fullName));
//         return m;
//     }, [allMentionableUsers]);

//     const photoByUid = useMemo(() => {
//         const m = new Map<string, string>();
//         personByUid.forEach((p, uid) => { if (p.photoURL) m.set(uid, p.photoURL); });
//         return m;
//     }, [personByUid]);

//     const filteredMentionUsers = useMemo(
//         () => (mentionSearch !== null && rosterReady)
//             ? allMentionableUsers.filter(u => u.fullName.toLowerCase().includes(mentionSearch.toLowerCase())).slice(0, 8)
//             : [],
//         [mentionSearch, allMentionableUsers, rosterReady]
//     );

//     const cohortMemberCount = allMentionableUsers.length + 1;
//     const cohortOnlineCount = useMemo(() => {
//         const ids = new Set<string>(allMentionableUsers.map(u => u.uid));
//         ids.add(user.uid);
//         let n = 0;
//         onlineUserIds.forEach(id => { if (ids.has(id)) n++; });
//         return n;
//     }, [onlineUserIds, allMentionableUsers, user.uid]);

//     const filteredDmUsers = useMemo(() => {
//         const q = dmSearch.trim().toLowerCase();
//         return q ? allMentionableUsers.filter(u => u.fullName.toLowerCase().includes(q)) : allMentionableUsers;
//     }, [allMentionableUsers, dmSearch]);

//     /* ── Read-timestamp helpers ── */
//     const readMapKey = `mlab_last_read_${user.uid}`;
//     const loadReadMap = (key: string): Record<string, number> => {
//         try { return JSON.parse(localStorage.getItem(key) || '{}') || {}; } catch { return {}; }
//     };
//     const lastReadRef = useRef<Record<string, number> | null>(null);
//     if (lastReadRef.current === null) lastReadRef.current = loadReadMap(readMapKey);
//     useEffect(() => { lastReadRef.current = loadReadMap(readMapKey); setReadTick(t => t + 1); }, [readMapKey]);
//     const persistTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

//     const getLastReadTimestamp = useCallback((channelId: string): number => lastReadRef.current?.[channelId] || 0, []);

//     const setLastReadTimestamp = useCallback((channelId: string, time: number) => {
//         const map = lastReadRef.current!;
//         if ((map[channelId] || 0) >= time - 1000) return;
//         map[channelId] = time;
//         setReadTick(t => t + 1);
//         if (persistTimerRef.current) clearTimeout(persistTimerRef.current);
//         persistTimerRef.current = setTimeout(() => {
//             try { localStorage.setItem(readMapKey, JSON.stringify(map)); } catch { /* ignore */ }
//         }, 600);
//     }, [readMapKey]);

//     useEffect(() => () => { if (persistTimerRef.current) clearTimeout(persistTimerRef.current); }, []);

//     const unreadByChannel = useMemo(() => {
//         const map = lastReadRef.current || {};
//         const counts: Record<string, number> = {};
//         unreadStubs.forEach(m => {
//             if (m.senderId === user.uid) return;
//             if (m.ms > (map[m.channelId] || 0)) counts[m.channelId] = (counts[m.channelId] || 0) + 1;
//         });
//         return counts;
//         // eslint-disable-next-line react-hooks/exhaustive-deps
//     }, [unreadStubs, readTick, user.uid]);

//     const scrollToBottom = useCallback((smooth = true) => {
//         const el = feedContainerRef.current;
//         if (el) el.scrollTo({ top: el.scrollHeight, behavior: smooth ? 'smooth' : 'auto' });
//     }, []);

//     const getDmChannelId = useCallback((targetUid: string) => {
//         const sorted = [user.uid, targetUid].sort();
//         return `dm_${sorted[0]}_${sorted[1]}`;
//     }, [user.uid]);

//     /* ============================================================
//        EFFECTS
//        ============================================================ */

//     useEffect(() => {
//         if (!user.uid) return;
//         getProfiles([user.uid]).catch(() => { });
//         const presenceRef = doc(db, 'presence', user.uid);
//         const mark = (isOnline: boolean) => {
//             setDoc(presenceRef, {
//                 isOnline,
//                 lastActiveAt: serverTimestamp(),
//                 cohortId: effectiveCohortId || ''
//             }, { merge: true }).catch(() => { });
//         };
//         mark(true);
//         const interval = setInterval(() => { if (document.visibilityState === 'visible') mark(true); }, PRESENCE_HEARTBEAT_MS);
//         const onVis = () => mark(document.visibilityState === 'visible');
//         const onUnload = () => mark(false);
//         window.addEventListener('beforeunload', onUnload);
//         document.addEventListener('visibilitychange', onVis);
//         return () => {
//             clearInterval(interval);
//             mark(false);
//             window.removeEventListener('beforeunload', onUnload);
//             document.removeEventListener('visibilitychange', onVis);
//         };
//     }, [user.uid, effectiveCohortId]);

//     useEffect(() => {
//         if (!rosterReady) return;
//         let cancelled = false;
//         const poll = async () => {
//             if (document.visibilityState !== 'visible') return;
//             try {
//                 const snap = await timed('presence', getDocs(query(collection(db, 'presence'), where('isOnline', '==', true))), 10000);
//                 if (cancelled) return;
//                 const now = Date.now();
//                 const set = new Set<string>();
//                 snap.docs.forEach(d => {
//                     const la = d.get('lastActiveAt');
//                     if (!la || now - toMs(la) < PRESENCE_STALE_MS) set.add(d.id);
//                 });
//                 setOnlineUserIds(prev => (sameSet(prev, set) ? prev : set));
//             } catch { /* presence is non-critical */ }
//         };
//         poll();
//         const interval = setInterval(poll, PRESENCE_POLL_MS);
//         const onVis = () => { if (document.visibilityState === 'visible') poll(); };
//         document.addEventListener('visibilitychange', onVis);
//         return () => { cancelled = true; clearInterval(interval); document.removeEventListener('visibilitychange', onVis); };
//     }, [rosterReady]);

//     useEffect(() => {
//         if (unreadIds.size === 0 && initialUnreadId !== null) {
//             const t = setTimeout(() => setInitialUnreadId(null), 1500);
//             return () => clearTimeout(t);
//         }
//     }, [unreadIds.size, initialUnreadId]);

//     useLayoutEffect(() => {
//         dlog('reset for cohort', effectiveCohortId);
//         const cachedRoster = rosterCache.get(effectiveCohortId);
//         const cachedStaff = staffCache.get(effectiveCohortId);

//         setActiveChannel(
//             urlDmRef.current ? '' : (urlChannelRef.current || (effectiveCohortId ? `${effectiveCohortId}_general` : ''))
//         );
//         setActiveDmUser(null);
//         setInspectedPerson(null);
//         setChannels([]);
//         setChannelsStatus('loading');
//         setCohortUsers(cachedRoster ? cachedRoster.members : []);
//         setRosterStatus(cachedRoster ? 'ready' : 'loading');
//         setRosterPartial(false);
//         setCohortStaff(cachedStaff ? cachedStaff.staff : []);
//         setStaffLoaded(!!cachedStaff);
//         setUnreadStubs([]);
//         setBgEnabled(false);
//         setLiveMessages([]);
//         setOlderMessages([]);
//         setFeedStatus('loading');
//         setUnreadIds(new Set());
//         setInitialUnreadId(null);
//         setUnreadAboveCount(0);
//         setUnreadBelowCount(0);
//         setReplyingTo(null);
//         setDmSearch('');
//         setDmVisibleCount(DM_PAGE_SIZE);
//         initialScrollPendingRef.current = true;
//         prevLastIdRef.current = null;
//     }, [effectiveCohortId]);

//     useEffect(() => { setDmVisibleCount(DM_PAGE_SIZE); }, [dmSearch]);

//     useEffect(() => {
//         const t = setTimeout(() => setBgEnabled(true), 4000);
//         return () => clearTimeout(t);
//     }, [effectiveCohortId]);

//     useEffect(() => {
//         const t = setTimeout(() => {
//             const pendingChannel = urlChannelRef.current;
//             const pendingDm = urlDmRef.current;
//             writeHubUrlParams({
//                 cohort: effectiveCohortId,
//                 channel: pendingChannel
//                     || (!pendingDm && !activeDmUser && activeChannel && !activeChannel.startsWith('dm_') ? activeChannel : ''),
//                 dm: pendingDm || (activeDmUser ? activeDmUser.uid : ''),
//                 q: dmSearch,
//             });
//         }, 250);
//         return () => clearTimeout(t);
//     }, [effectiveCohortId, activeChannel, activeDmUser, dmSearch]);

//     const accessibleChannelIdsKey = useMemo(
//         () => channels.map(c => c.id).sort().join(','),
//         [channels]
//     );

//     useEffect(() => {
//         if (!effectiveCohortId || !bgEnabled || !accessibleChannelIdsKey) {
//             setUnreadStubs([]);
//             return;
//         }
//         const channelIds = accessibleChannelIdsKey.split(',').filter(Boolean);
//         if (channelIds.length === 0) return;

//         let cancelled = false;
//         const stubsByChunk = new Map<number, UnreadStub[]>();
//         const unsubs: Array<() => void> = [];

//         const emitMerged = () => {
//             if (cancelled) return;
//             const merged: UnreadStub[] = [];
//             stubsByChunk.forEach(list => merged.push(...list));
//             setUnreadStubs(merged);
//         };

//         chunk(channelIds, 30).forEach((idsChunk, idx) => {
//             const q = query(
//                 collection(db, 'community_messages'),
//                 where('cohortId', '==', effectiveCohortId),
//                 where('channelId', 'in', idsChunk),
//                 limit(150)
//             );
//             const unsub = onSnapshot(q, snap => {
//                 stubsByChunk.set(idx, snap.docs.map(d => ({
//                     channelId: d.get('channelId') as string,
//                     senderId: d.get('senderId') as string,
//                     ms: toMs(d.get('createdAt')),
//                 })));
//                 emitMerged();
//             }, err => {
//                 console.warn('[CommunityHub] unread chunk skipped:', err?.message);
//             });
//             unsubs.push(unsub);
//         });

//         return () => {
//             cancelled = true;
//             unsubs.forEach(fn => fn());
//         };
//     }, [effectiveCohortId, bgEnabled, accessibleChannelIdsKey]);

//     // Channels
//     useEffect(() => {
//         if (!effectiveCohortId) return;
//         let cancelled = false;
//         setChannelsStatus(prev => (channelsRef.current.length > 0 ? prev : 'loading'));

//         const watchdog = setTimeout(() => {
//             if (!cancelled) setChannelsStatus(prev => (prev === 'loading' ? 'timeout' : prev));
//         }, LOAD_TIMEOUT_MS);

//         const publicMap = new Map<string, Channel>();
//         const memberMap = new Map<string, Channel>();
//         let publicLoaded = false;
//         let memberLoaded = false;

//         const reconcile = () => {
//             if (cancelled || !publicLoaded || !memberLoaded) return;
//             const merged = new Map<string, Channel>([...publicMap, ...memberMap]);
//             const accessible = Array.from(merged.values()).filter(c =>
//                 c.isDirect
//                     ? !!c.members?.includes(user.uid)
//                     : (!c.isPrivate || !!c.members?.includes(user.uid) || isStaff)
//             );

//             if (!accessible.some(c => c.name.trim().toLowerCase() === 'general')) {
//                 setDoc(doc(db, 'community_channels', `${effectiveCohortId}_general`), {
//                     cohortId: effectiveCohortId, name: 'general', isPrivate: false, isDirect: false, members: [], createdBy: 'system', createdAt: serverTimestamp()
//                 }, { merge: true }).catch(() => { });

//                 accessible.unshift({
//                     id: `${effectiveCohortId}_general`,
//                     name: 'general',
//                     isPrivate: false,
//                     isDirect: false,
//                     members: [],
//                     createdBy: 'system',
//                 });
//             }

//             clearTimeout(watchdog);
//             accessible.sort((a, b) => collator.compare(a.name, b.name));
//             const dedupByName = new Map<string, Channel>();
//             accessible.forEach(ch => {
//                 const key = ch.isDirect ? ch.id : ch.name.trim().toLowerCase();
//                 const prev = dedupByName.get(key);
//                 if (!prev || ch.id === `${effectiveCohortId}_general`) {
//                     dedupByName.set(key, ch);
//                 }
//             });
//             const finalChannels = Array.from(dedupByName.values()).sort((a, b) => collator.compare(a.name, b.name));
//             setChannels(finalChannels);
//             setChannelsStatus('ready');

//             const current = activeChannelRef.current;
//             if (!accessible.some(c => c.id === current) && !current.startsWith('dm_') && !urlDmRef.current) {
//                 const general = accessible.find(c => c.name === 'general');
//                 setActiveChannel(general ? general.id : (accessible[0]?.id || ''));
//             }
//             urlChannelRef.current = '';
//         };

//         const onErr = (err: any) => {
//             if (cancelled) return;
//             clearTimeout(watchdog);
//             console.error('[CommunityHub] channels failed:', err?.message);
//             setChannelsStatus('error');
//         };

//         const unsubPublic = onSnapshot(
//             query(
//                 collection(db, 'community_channels'),
//                 where('cohortId', '==', effectiveCohortId),
//                 where('isPrivate', '==', false)
//             ),
//             snap => {
//                 publicMap.clear();
//                 snap.docs.forEach(d => publicMap.set(d.id, { id: d.id, ...d.data() } as Channel));
//                 publicLoaded = true;
//                 reconcile();
//             },
//             onErr
//         );

//         const unsubMember = onSnapshot(
//             query(
//                 collection(db, 'community_channels'),
//                 where('cohortId', '==', effectiveCohortId),
//                 where('members', 'array-contains', user.uid)
//             ),
//             snap => {
//                 memberMap.clear();
//                 snap.docs.forEach(d => memberMap.set(d.id, { id: d.id, ...d.data() } as Channel));
//                 memberLoaded = true;
//                 reconcile();
//             },
//             onErr
//         );

//         return () => {
//             cancelled = true;
//             clearTimeout(watchdog);
//             unsubPublic();
//             unsubMember();
//         };
//     }, [effectiveCohortId, user.uid, isStaff, channelsRetryNonce]);

//     // Cohort staff
//     useEffect(() => {
//         if (!effectiveCohortId) return;
//         const cached = staffCache.get(effectiveCohortId);
//         if (cached && Date.now() - cached.at < ROSTER_TTL_MS) return;
//         let cancelled = false;
//         loadStaff(effectiveCohortId)
//             .then(staff => {
//                 if (cancelled) return;
//                 staffCache.set(effectiveCohortId, { staff, at: Date.now() });
//                 setCohortStaff(staff);
//             })
//             .catch(err => console.warn('[CommunityHub] staff fetch failed:', err?.message))
//             .finally(() => { if (!cancelled) setStaffLoaded(true); });
//         return () => { cancelled = true; };
//     }, [effectiveCohortId]);

//     // Active channel messages
//     useEffect(() => {
//         if (!effectiveCohortId || !activeChannel) {
//             setLiveMessages([]);
//             setOlderMessages([]);
//             setHasMoreHistory(false);
//             oldestCursorRef.current = null;
//             setUnreadIds(new Set());
//             setInitialUnreadId(null);
//             return;
//         }
//         let cancelled = false;
//         setFeedStatus('loading');
//         setLiveMessages([]);
//         setOlderMessages([]);
//         setHasMoreHistory(false);
//         oldestCursorRef.current = null;
//         loadingOlderLockRef.current = false;
//         scrollRestoreRef.current = null;
//         setUnreadIds(new Set());
//         setInitialUnreadId(null);
//         setUnreadAboveCount(0);
//         setUnreadBelowCount(0);
//         initialScrollPendingRef.current = true;
//         prevLastIdRef.current = null;
//         nearBottomRef.current = true;
//         setShowJump(false);

//         const watchdog = setTimeout(() => {
//             if (!cancelled) setFeedStatus(prev => (prev === 'loading' ? 'timeout' : prev));
//         }, LOAD_TIMEOUT_MS);

//         const q = query(
//             collection(db, 'community_messages'),
//             where('cohortId', '==', effectiveCohortId),
//             where('channelId', '==', activeChannel),
//             orderBy('createdAt', 'desc'),
//             limit(PAGE_SIZE)
//         );

//         let firstSnapshot = true;
//         const unsub = onSnapshot(q, snapshot => {
//             if (cancelled) return;
//             clearTimeout(watchdog);
//             const lastRead = getLastReadTimestamp(activeChannel);
//             const docs = snapshot.docs;
//             const chronological = (docs.map(d => ({ id: d.id, ...d.data() })) as ChatMessage[]).reverse();

//             if (firstSnapshot) {
//                 oldestCursorRef.current = docs.length > 0 ? docs[docs.length - 1] : null;
//                 setHasMoreHistory(docs.length === PAGE_SIZE);
//             }

//             const unread = new Set<string>();
//             let firstUnread: string | null = null;
//             chronological.forEach(m => {
//                 if (m.senderId !== user.uid && getMsgTimeMs(m) > lastRead) {
//                     unread.add(m.id);
//                     if (!firstUnread) firstUnread = m.id;
//                 }
//             });

//             setLiveMessages(chronological);
//             setUnreadIds(unread);
//             if (firstSnapshot) setInitialUnreadId(firstUnread);
//             setFeedStatus('ready');
//             if (firstSnapshot) { setBgEnabled(true); firstSnapshot = false; }
//         }, err => {
//             if (cancelled) return;
//             clearTimeout(watchdog);
//             console.error('[CommunityHub] messages failed:', err?.message);
//             setFeedStatus('error');
//         });

//         return () => { cancelled = true; clearTimeout(watchdog); unsub(); };
//         // eslint-disable-next-line react-hooks/exhaustive-deps
//     }, [effectiveCohortId, activeChannel, feedRetryNonce]);

//     const loadOlderMessages = useCallback(async () => {
//         if (
//             !effectiveCohortId ||
//             !activeChannel ||
//             !hasMoreHistory ||
//             !oldestCursorRef.current ||
//             loadingOlderLockRef.current
//         ) return;

//         loadingOlderLockRef.current = true;
//         setIsLoadingOlder(true);

//         try {
//             const q = query(
//                 collection(db, 'community_messages'),
//                 where('cohortId', '==', effectiveCohortId),
//                 where('channelId', '==', activeChannel),
//                 orderBy('createdAt', 'desc'),
//                 startAfter(oldestCursorRef.current),
//                 limit(PAGE_SIZE)
//             );
//             const snap = await getDocs(q);
//             const docs = snap.docs;

//             if (docs.length > 0) {
//                 oldestCursorRef.current = docs[docs.length - 1];
//                 const olderBatch = (docs.map(d => ({ id: d.id, ...d.data() })) as ChatMessage[]).reverse();

//                 const el = feedContainerRef.current;
//                 if (el) {
//                     scrollRestoreRef.current = { prevHeight: el.scrollHeight, prevTop: el.scrollTop };
//                 }
//                 setOlderMessages(prev => [...olderBatch, ...prev]);
//             }
//             setHasMoreHistory(docs.length === PAGE_SIZE);
//         } catch (err) {
//             console.error('[CommunityHub] failed to load older messages:', err);
//         } finally {
//             loadingOlderLockRef.current = false;
//             setIsLoadingOlder(false);
//         }
//     }, [effectiveCohortId, activeChannel, hasMoreHistory]);

//     useLayoutEffect(() => {
//         const pending = scrollRestoreRef.current;
//         const el = feedContainerRef.current;
//         if (pending && el) {
//             const delta = el.scrollHeight - pending.prevHeight;
//             el.scrollTop = pending.prevTop + delta;
//             scrollRestoreRef.current = null;
//         }
//     }, [olderMessages]);

//     useLayoutEffect(() => {
//         if (feedStatus !== 'ready') return;
//         const last = messages[messages.length - 1];
//         if (initialScrollPendingRef.current) {
//             scrollToBottom(false);
//             initialScrollPendingRef.current = false;
//         } else if (last && last.id !== prevLastIdRef.current && (nearBottomRef.current || last.senderId === user.uid)) {
//             scrollToBottom(true);
//         }
//         prevLastIdRef.current = last?.id ?? null;
//     }, [messages, feedStatus, scrollToBottom, user.uid]);

//     // Real-time POPIA-safe Roster Listener
//     useEffect(() => {
//         if (!effectiveCohortId) return;
//         let cancelled = false;
//         const cached = rosterCache.get(effectiveCohortId);
//         if (!cached) setRosterStatus('loading');

//         const membersMap = new Map<string, Person>();
//         let pendingSources = 4;
//         const markSourceDone = () => {
//             if (pendingSources > 0) pendingSources -= 1;
//         };

//         const publishRoster = async () => {
//             if (cancelled) return;
//             const candidateIds = Array.from(membersMap.keys()).filter(uid => uid !== user.uid);

//             if (candidateIds.length > 0) {
//                 try {
//                     const profiles = await getProfiles(candidateIds);
//                     if (cancelled) return;
//                     candidateIds.forEach(uid => {
//                         const existing = membersMap.get(uid)!;
//                         const prof = profiles.get(uid);
//                         membersMap.set(uid, {
//                             ...existing,
//                             fullName: safeName(prof?.name || existing.fullName, uid),
//                             role: prof?.role || existing.role || 'learner',
//                             photoURL: prof?.photoURL || existing.photoURL,
//                             bio: prof?.bio || existing.bio,
//                             email: prof?.email || existing.email,
//                         });
//                     });
//                 } catch { }
//             }

//             const finalList = Array.from(membersMap.values())
//                 .filter(p => p.uid !== user.uid)
//                 .sort((a, b) => collator.compare(a.fullName, b.fullName));

//             if (finalList.length > 0 || pendingSources === 0) {
//                 const at = Date.now();
//                 rosterCache.set(effectiveCohortId, { members: finalList, at });
//                 rosterLoadedAtRef.current = at;
//                 setCohortUsers(finalList);
//                 setRosterStatus('ready');
//                 setRosterPartial(false);
//             }
//         };

//         if (user.uid && myName) {
//             getDoc(doc(db, 'users', user.uid))
//                 .then(selfProfileSnap => {
//                     if (cancelled) return;
//                     const selfData = selfProfileSnap.exists() ? selfProfileSnap.data() : {};
//                     const safePhoto = isSafeHttpUrl(selfData?.photoURL) ? selfData.photoURL : null;
//                     const safeBio = selfData?.bio ? redactDigits(String(selfData.bio)).slice(0, 280) : '';
//                     const linkedLearnerId = String(selfData?.learnerId || selfData?.idNumber || '').trim();
//                     const userCohortIds = Array.from(new Set([
//                         effectiveCohortId,
//                         ...(Array.isArray(selfData?.cohortIds) ? selfData.cohortIds : []),
//                         ...(selfData?.cohortId ? [selfData.cohortId] : []),
//                         ...cohorts.map(c => c.id),
//                     ].filter(Boolean)));

//                     const projectionPayload = {
//                         displayName: myName,
//                         role: user.role || 'learner',
//                         cohortIds: userCohortIds,
//                         ...(safePhoto ? { photoURL: safePhoto } : {}),
//                         ...(safeBio ? { bio: safeBio } : {}),
//                         ...(linkedLearnerId ? { learnerId: linkedLearnerId } : {}),
//                         updatedAt: serverTimestamp(),
//                     };

//                     setDoc(doc(db, 'publicProfiles', user.uid), projectionPayload, { merge: true }).catch(() => { });
//                     setDoc(doc(db, 'cohort_roster', effectiveCohortId, 'members', user.uid), projectionPayload, { merge: true }).catch(() => { });
//                 })
//                 .catch(() => { });
//         }

//         const unsubRoster = onSnapshot(
//             collection(db, 'cohort_roster', effectiveCohortId, 'members'),
//             snap => {
//                 snap.docs.forEach(d => {
//                     if (d.id === user.uid) return;
//                     const data = d.data();
//                     membersMap.set(d.id, {
//                         uid: d.id,
//                         fullName: safeName(data.displayName || data.fullName || data.name, d.id),
//                         role: String(data.role || 'learner'),
//                         photoURL: isSafeHttpUrl(data.photoURL) ? data.photoURL : undefined,
//                         bio: data.bio ? redactDigits(String(data.bio)) : undefined,
//                     });
//                 });
//                 markSourceDone();
//                 publishRoster();
//             },
//             () => {
//                 markSourceDone();
//                 publishRoster();
//             }
//         );

//         const unsubPublicCohort = onSnapshot(
//             query(collection(db, 'publicProfiles'), where('cohortIds', 'array-contains', effectiveCohortId)),
//             snap => {
//                 snap.docs.forEach(d => {
//                     if (d.id === user.uid) return;
//                     const pData = d.data();
//                     membersMap.set(d.id, {
//                         uid: d.id,
//                         fullName: safeName(pData.displayName || pData.fullName, d.id),
//                         role: String(pData.role || 'learner'),
//                         photoURL: isSafeHttpUrl(pData.photoURL) ? pData.photoURL : undefined,
//                         bio: pData.bio ? redactDigits(String(pData.bio)) : undefined,
//                     });
//                 });
//                 markSourceDone();
//                 publishRoster();
//             },
//             () => {
//                 markSourceDone();
//                 publishRoster();
//             }
//         );

//         const unsubEnrollments = onSnapshot(
//             query(collection(db, 'enrollments'), where('cohortId', '==', effectiveCohortId)),
//             async snap => {
//                 const pendingGovIds: string[] = [];
//                 const pendingMeta = new Map<string, string>();

//                 snap.docs.forEach(d => {
//                     const eData = d.data();
//                     const status = String(eData.status || '').toLowerCase();
//                     if (status.includes('drop') || status.includes('withdrawn')) return;

//                     const rawAuthUid = String(eData.authUid || '').trim();
//                     const rawLearnerId = String(eData.learnerId || '').trim();
//                     const storedName = String(eData.fullName || eData.learnerName || eData.name || '').trim();

//                     if (rawAuthUid && !looksLikeGovId(rawAuthUid)) {
//                         if (rawAuthUid === user.uid) return;
//                         membersMap.set(rawAuthUid, {
//                             uid: rawAuthUid,
//                             fullName: safeName(storedName, rawAuthUid),
//                             role: 'learner',
//                         });
//                     } else if (rawLearnerId && rawLearnerId !== user.uid) {
//                         pendingGovIds.push(rawLearnerId);
//                         if (storedName) pendingMeta.set(rawLearnerId, storedName);
//                     }
//                 });

//                 if (pendingGovIds.length > 0) {
//                     const pubSnaps = await Promise.all(
//                         chunk(Array.from(new Set(pendingGovIds)), 30).map(idChunk =>
//                             getDocs(query(collection(db, 'publicProfiles'), where('learnerId', 'in', idChunk))).catch(() => null)
//                         )
//                     );
//                     pubSnaps.forEach(s => s?.docs.forEach(d => {
//                         if (d.id === user.uid) return;
//                         const pData = d.data();
//                         const lId = String(pData.learnerId || '').trim();
//                         membersMap.set(d.id, {
//                             uid: d.id,
//                             fullName: safeName(pData.displayName || pData.fullName || pendingMeta.get(lId), d.id),
//                             role: String(pData.role || 'learner'),
//                             photoURL: isSafeHttpUrl(pData.photoURL) ? pData.photoURL : undefined,
//                             bio: pData.bio ? redactDigits(String(pData.bio)) : undefined,
//                         });
//                     }));
//                 }

//                 markSourceDone();
//                 publishRoster();
//             },
//             () => {
//                 markSourceDone();
//                 publishRoster();
//             }
//         );

//         const unsubCohort = onSnapshot(
//             doc(db, 'cohorts', effectiveCohortId),
//             async snap => {
//                 try {
//                     const govIds = new Set<string>();
//                     if (snap.exists()) {
//                         const cData = snap.data();

//                         const rawIds: string[] = Array.isArray(cData.learnerIds) ? cData.learnerIds : [];
//                         rawIds.forEach(rawId => {
//                             const val = String(rawId || '').trim();
//                             if (!val || val === user.uid) return;
//                             if (looksLikeGovId(val)) {
//                                 govIds.add(val);
//                             } else if (!membersMap.has(val)) {
//                                 membersMap.set(val, { uid: val, fullName: safeName('', val), role: 'learner' });
//                             }
//                         });

//                         [
//                             { id: cData.facilitatorId, role: 'facilitator' },
//                             { id: cData.supportFacilitatorId, role: 'facilitator' },
//                             { id: cData.assessorId, role: 'assessor' },
//                             { id: cData.moderatorId, role: 'moderator' },
//                         ].forEach(({ id, role }) => {
//                             const uid = String(id || '').trim();
//                             if (!uid || uid === user.uid || membersMap.has(uid)) return;
//                             membersMap.set(uid, { uid, fullName: safeName('', uid), role });
//                         });
//                     }

//                     if (govIds.size > 0) {
//                         const pubMatches = await Promise.all(
//                             chunk(Array.from(govIds), 30).map(idChunk =>
//                                 getDocs(query(collection(db, 'publicProfiles'), where('learnerId', 'in', idChunk))).catch(() => null)
//                             )
//                         );
//                         let matchedCount = 0;
//                         pubMatches.forEach(s => s?.docs.forEach(d => {
//                             matchedCount++;
//                             if (d.id === user.uid) return;
//                             const pData = d.data();
//                             membersMap.set(d.id, {
//                                 uid: d.id,
//                                 fullName: safeName(pData.displayName || pData.fullName, d.id),
//                                 role: String(pData.role || 'learner'),
//                                 photoURL: isSafeHttpUrl(pData.photoURL) ? pData.photoURL : undefined,
//                                 bio: pData.bio ? redactDigits(String(pData.bio)) : undefined,
//                             });
//                         }));

//                         if (matchedCount < govIds.size && !syncedCohortsRef.current.has(effectiveCohortId)) {
//                             syncedCohortsRef.current.add(effectiveCohortId);
//                             const syncFn = httpsCallable(getFunctions(), 'syncCohortRoster');
//                             syncFn({ cohortId: effectiveCohortId }).catch(() => {
//                                 syncedCohortsRef.current.delete(effectiveCohortId);
//                             });
//                         }
//                     }
//                 } finally {
//                     markSourceDone();
//                     publishRoster();
//                 }
//             },
//             () => {
//                 markSourceDone();
//                 publishRoster();
//             }
//         );

//         return () => {
//             cancelled = true;
//             unsubRoster();
//             unsubPublicCohort();
//             unsubEnrollments();
//             unsubCohort();
//         };
//     }, [effectiveCohortId, user.uid, user.role, myName, isStaff, cohorts, rosterRetryNonce]);

//     useEffect(() => {
//         const onVis = () => {
//             if (document.visibilityState === 'visible' && rosterLoadedAtRef.current && Date.now() - rosterLoadedAtRef.current > ROSTER_TTL_MS) {
//                 setRosterRetryNonce(n => n + 1);
//             }
//         };
//         document.addEventListener('visibilitychange', onVis);
//         return () => document.removeEventListener('visibilitychange', onVis);
//     }, []);

//     const openDirectMessage = useCallback((target: Person) => {
//         urlChannelRef.current = '';
//         const dmId = getDmChannelId(target.uid);
//         if (!dmCreatedRef.current.has(dmId) && !channelsRef.current.some(c => c.id === dmId)) {
//             dmCreatedRef.current.add(dmId);
//             setDoc(doc(db, 'community_channels', dmId), {
//                 cohortId: effectiveCohortId, name: target.fullName, isPrivate: true, isDirect: true,
//                 members: [user.uid, target.uid], createdBy: user.uid, createdAt: serverTimestamp()
//             }, { merge: true }).catch(err => {
//                 dmCreatedRef.current.delete(dmId);
//                 console.error('[CommunityHub] failed to establish DM channel:', err);
//             });
//         }
//         setActiveDmUser(target);
//         setActiveChannel(dmId);
//         setInspectedPerson(target);
//         setReplyingTo(null);
//     }, [effectiveCohortId, user.uid, getDmChannelId]);

//     useEffect(() => {
//         const wantUid = urlDmRef.current;
//         if (!wantUid || rosterStatus === 'loading' || !staffLoaded) return;
//         urlDmRef.current = '';
//         const person = rosterStatus === 'ready' ? [...cohortStaff, ...cohortUsers].find(p => p.uid === wantUid) : undefined;
//         if (person) {
//             openDirectMessage(person);
//         } else {
//             writeHubUrlParams({ dm: '' });
//             setActiveChannel(urlChannelRef.current || `${effectiveCohortId}_general`);
//         }
//     }, [rosterStatus, staffLoaded, cohortUsers, cohortStaff, openDirectMessage, effectiveCohortId]);

//     useEffect(() => {
//         const container = feedContainerRef.current;
//         if (!container || !activeChannel || messages.length === 0) return;
//         const observer = new IntersectionObserver(entries => {
//             const batch: string[] = [];
//             entries.forEach(e => {
//                 if (e.isIntersecting) {
//                     const id = e.target.getAttribute('data-msg-id');
//                     if (id) batch.push(id);
//                 }
//             });
//             if (batch.length > 0) {
//                 setUnreadIds(prev => {
//                     const next = new Set(prev);
//                     let changed = false;
//                     batch.forEach(id => { if (next.delete(id)) changed = true; });
//                     return changed ? next : prev;
//                 });
//                 setLastReadTimestamp(activeChannel, Date.now());
//             }
//         }, { root: container, threshold: 0.1 });
//         messageElementsRef.current.forEach(el => observer.observe(el));
//         return () => observer.disconnect();
//     }, [messages, activeChannel, setLastReadTimestamp]);

//     const updateUnreadScrollPositions = useCallback(() => {
//         const container = feedContainerRef.current;
//         if (!container || unreadIds.size === 0) {
//             setUnreadAboveCount(0);
//             setUnreadBelowCount(0);
//             return;
//         }
//         const rect = container.getBoundingClientRect();
//         let above = 0, below = 0;
//         unreadIds.forEach(id => {
//             const el = messageElementsRef.current.get(id);
//             if (!el) return;
//             const r = el.getBoundingClientRect();
//             if (r.bottom < rect.top + 10) above++;
//             else if (r.top > rect.bottom - 10) below++;
//         });
//         setUnreadAboveCount(above);
//         setUnreadBelowCount(below);
//     }, [unreadIds]);

//     useEffect(() => { updateUnreadScrollPositions(); }, [unreadIds, messages, updateUnreadScrollPositions]);

//     const handleFeedScroll = useCallback(() => {
//         const el = feedContainerRef.current;
//         if (el) {
//             const near = el.scrollHeight - el.scrollTop - el.clientHeight < 120;
//             nearBottomRef.current = near;
//             setShowJump(prev => (prev === !near ? prev : !near));

//             if (el.scrollTop < 80 && hasMoreHistory && !loadingOlderLockRef.current) {
//                 loadOlderMessages();
//             }
//         }
//         if (scrollRafRef.current != null) return;
//         scrollRafRef.current = requestAnimationFrame(() => {
//             scrollRafRef.current = null;
//             updateUnreadScrollPositions();
//         });
//     }, [updateUnreadScrollPositions, hasMoreHistory, loadOlderMessages]);

//     useEffect(() => () => {
//         if (scrollRafRef.current != null) cancelAnimationFrame(scrollRafRef.current);
//         messageElementsRef.current.clear();
//     }, []);

//     /* ============================================================
//        STABLE CALLBACKS
//        ============================================================ */

//     const registerEl = useCallback((id: string, el: HTMLDivElement | null) => {
//         if (el) messageElementsRef.current.set(id, el);
//         else messageElementsRef.current.delete(id);
//     }, []);

//     const toggleReaction = useCallback(async (messageId: string, emoji: string, hasReacted: boolean) => {
//         try {
//             await updateDoc(doc(db, 'community_messages', messageId), {
//                 [`reactions.${emoji}`]: hasReacted ? arrayRemove(user.uid) : arrayUnion(user.uid)
//             });
//         } catch (err) {
//             console.error('[CommunityHub] failed to toggle reaction:', err);
//         }
//     }, [user.uid]);

//     const handleReply = useCallback((msg: ChatMessage) => {
//         setReplyingTo(msg);
//         editorRef.current?.focus();
//     }, []);
//     const handleForward = useCallback((msg: ChatMessage) => setForwardingMsg(msg), []);
//     const handleDeleteMessage = useCallback(async (messageId: string) => {
//         try { await deleteDoc(doc(db, 'community_messages', messageId)); }
//         catch (err) { console.error('[CommunityHub] failed to delete message:', err); }
//     }, []);
//     const handlePreview = useCallback((att: AttachmentItem) => setPreviewFile(att), []);
//     const handleOpenCode = useCallback((code: string, language: string, lineCount: number) => {
//         setActiveCodeModal({ code, language, lineCount });
//     }, []);
//     const closeCodeModal = useCallback(() => setActiveCodeModal(null), []);
//     const closePreview = useCallback(() => setPreviewFile(null), []);

//     const handleInspectProfileByUid = useCallback((uid: string, fallbackName: string, fallbackRole: string) => {
//         const existing = personByUid.get(uid);
//         if (existing) {
//             setInspectedPerson({ ...existing, cohortName: activeCohortName });
//             return;
//         }
//         setInspectedPerson({
//             uid,
//             fullName: safeName(fallbackName, uid),
//             role: fallbackRole || 'learner',
//             cohortName: activeCohortName,
//         });
//         getProfiles([uid]).then(map => {
//             const prof = map.get(uid);
//             if (prof) {
//                 setInspectedPerson(prev => (prev && prev.uid === uid ? {
//                     ...prev,
//                     fullName: safeName(prof.name || prev.fullName, uid),
//                     role: prof.role || prev.role,
//                     photoURL: prof.photoURL,
//                     bio: prof.bio,
//                     email: prof.email,
//                 } : prev));
//             }
//         }).catch(() => { });
//     }, [personByUid, activeCohortName]);

//     const handleInspectPerson = useCallback((p: Person) => {
//         setInspectedPerson({ ...p, cohortName: activeCohortName });
//     }, [activeCohortName]);

//     const handleCohortSelect = useCallback((next: string) => {
//         if (!next || next === effectiveCohortId) return;
//         urlCohortRef.current = '';
//         setLocalCohortId(next);
//         urlChannelRef.current = '';
//         urlDmRef.current = '';
//         try { onCohortChange?.(next); } catch (err) { console.error('[CommunityHub] onCohortChange threw:', err); }
//     }, [effectiveCohortId, onCohortChange]);

//     /* ============================================================
//        ACTIONS
//        ============================================================ */

//     const scrollToFirstUnread = () => {
//         const target = initialUnreadId || Array.from(unreadIds)[0];
//         if (target) messageElementsRef.current.get(target)?.scrollIntoView({ behavior: 'smooth', block: 'center' });
//     };

//     const openChannel = (id: string) => {
//         urlDmRef.current = '';
//         setActiveDmUser(null);
//         setActiveChannel(id);
//         setReplyingTo(null);
//     };

//     const executeForward = async (destinationChannelId: string) => {
//         if (!forwardingMsg) return;
//         try {
//             await addDoc(collection(db, 'community_messages'), {
//                 cohortId: effectiveCohortId,
//                 channelId: destinationChannelId,
//                 text: forwardingMsg.text,
//                 senderId: user.uid,
//                 senderName: myName,
//                 senderRole: user.role || 'learner',
//                 createdAt: serverTimestamp(),
//                 attachments: forwardingMsg.attachments || [],
//                 mentions: [],
//                 forwardedFrom: {
//                     channelName: activeDmUser ? 'a direct message' : (activeChannelData?.name || 'chat'),
//                     originalSender: safeName(forwardingMsg.senderName, forwardingMsg.senderId)
//                 }
//             });
//         } catch (err) {
//             console.error('[CommunityHub] failed to forward message:', err);
//         } finally {
//             setForwardingMsg(null);
//         }
//     };

//     const toggleMember = async (memberId: string, isCurrentlyMember: boolean) => {
//         if (!activeChannel) return;
//         setUpdatingMemberId(memberId);
//         try {
//             await updateDoc(doc(db, 'community_channels', activeChannel), {
//                 members: isCurrentlyMember ? arrayRemove(memberId) : arrayUnion(memberId)
//             });
//         } catch (err) {
//             console.error('[CommunityHub] failed to update members:', err);
//         } finally {
//             setUpdatingMemberId(null);
//         }
//     };

//     const handleFileSelect = (e: React.ChangeEvent<HTMLInputElement>) => {
//         const file = e.target.files?.[0];
//         setAttachmentError(null);
//         if (!file) return;
//         const ext = (file.name.split('.').pop() || '').toLowerCase();
//         if (BLOCKED_EXTENSIONS.has(ext)) {
//             setAttachmentError(`.${ext} files can’t be shared here.`);
//             if (fileInputRef.current) fileInputRef.current.value = '';
//             return;
//         }
//         if (file.size > MAX_ATTACHMENT_SIZE_BYTES) {
//             setAttachmentError(`File size exceeds 10MB limit (${formatBytes(file.size)})`);
//             if (fileInputRef.current) fileInputRef.current.value = '';
//             return;
//         }
//         setStagedAttachment(file);
//     };

//     /* ── WYSIWYG composer ── */
//     const isSelectionInTag = (tagName: string): boolean => {
//         const sel = window.getSelection();
//         if (!sel || sel.rangeCount === 0) return false;
//         let node: Node | null = sel.anchorNode;
//         while (node && node !== editorRef.current) {
//             if (node.nodeType === Node.ELEMENT_NODE && (node as HTMLElement).tagName.toLowerCase() === tagName) return true;
//             node = node.parentNode;
//         }
//         return false;
//     };

//     const updateActiveFormats = useCallback(() => {
//         const next = {
//             bold: document.queryCommandState('bold'),
//             italic: document.queryCommandState('italic'),
//             strike: document.queryCommandState('strikeThrough'),
//             ul: document.queryCommandState('insertUnorderedList'),
//             ol: document.queryCommandState('insertOrderedList'),
//             quote: isSelectionInTag('blockquote'),
//             code: isSelectionInTag('code'),
//             codeBlock: isSelectionInTag('pre'),
//         };
//         setActiveFormats(prev =>
//             prev.bold === next.bold && prev.italic === next.italic && prev.strike === next.strike &&
//                 prev.ul === next.ul && prev.ol === next.ol && prev.quote === next.quote &&
//                 prev.code === next.code && prev.codeBlock === next.codeBlock
//                 ? prev : next
//         );
//     }, []);

//     const draftUrlTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
//     useEffect(() => () => { if (draftUrlTimerRef.current) clearTimeout(draftUrlTimerRef.current); }, []);

//     const syncEditorState = useCallback(() => {
//         const el = editorRef.current;
//         if (!el) return;
//         if (el.innerHTML === '<br>') el.innerHTML = '';
//         const rawText = el.textContent || '';
//         setHasDraft(!!rawText.trim());
//         updateActiveFormats();

//         if (draftUrlTimerRef.current) clearTimeout(draftUrlTimerRef.current);
//         draftUrlTimerRef.current = setTimeout(() => {
//             const md = editorRef.current ? htmlToMarkdown(editorRef.current) : rawText;
//             const found = extractUrls(md).find(u => !dismissedPreviewUrls.has(u)) || null;
//             setDraftPreviewUrl(found);
//         }, 350);

//         const sel = window.getSelection();
//         if (sel && sel.rangeCount > 0 && sel.isCollapsed) {
//             const range = sel.getRangeAt(0);
//             if (range.startContainer.nodeType === Node.TEXT_NODE) {
//                 const textNode = range.startContainer as Text;
//                 const beforeCaret = (textNode.textContent || '').slice(0, range.startOffset);
//                 const match = beforeCaret.match(/@([a-zA-Z0-9_\s]*)$/);
//                 if (match) {
//                     setMentionSearch(match[1]);
//                     mentionRangeRef.current = { node: textNode, start: range.startOffset - match[0].length, end: range.startOffset };
//                     setMentionSelectedIdx(0);
//                     return;
//                 }
//             }
//         }
//         setMentionSearch(null);
//         mentionRangeRef.current = null;
//     }, [updateActiveFormats, dismissedPreviewUrls]);

//     const unwrapPre = (preEl: HTMLElement) => {
//         const parent = preEl.parentNode;
//         if (!parent) return;
//         const text = (preEl.innerText || preEl.textContent || '').replace(/\u00A0/g, ' ').replace(/\n+$/, '');
//         const lines = text.length ? text.split('\n') : [''];
//         const frag = document.createDocumentFragment();
//         const inserted: HTMLElement[] = [];
//         lines.forEach(line => {
//             const d = document.createElement('div');
//             if (line) d.textContent = line;
//             else d.appendChild(document.createElement('br'));
//             frag.appendChild(d);
//             inserted.push(d);
//         });
//         parent.replaceChild(frag, preEl);
//         const sel = window.getSelection();
//         if (sel && inserted.length) {
//             const r = document.createRange();
//             r.setStartBefore(inserted[0]);
//             r.setEndAfter(inserted[inserted.length - 1]);
//             sel.removeAllRanges();
//             sel.addRange(r);
//         }
//     };

//     const applyFormatting = (format: 'bold' | 'italic' | 'strike' | 'ul' | 'ol' | 'quote' | 'link' | 'clear' | 'code') => {
//         const el = editorRef.current;
//         if (!el || !feedReady) return;
//         el.focus();

//         if (format === 'bold' || format === 'italic') {
//             document.execCommand(format, false);
//             syncEditorState();
//             return;
//         }
//         if (format === 'strike') { document.execCommand('strikeThrough', false); syncEditorState(); return; }
//         if (format === 'ul') { document.execCommand('insertUnorderedList', false); syncEditorState(); return; }
//         if (format === 'ol') { document.execCommand('insertOrderedList', false); syncEditorState(); return; }
//         if (format === 'quote') {
//             document.execCommand('formatBlock', false, isSelectionInTag('blockquote') ? 'div' : 'blockquote');
//             syncEditorState();
//             return;
//         }
//         if (format === 'link') {
//             const url = window.prompt('Enter link URL (https://...):', 'https://');
//             if (url && isSafeHttpUrl(url.trim())) {
//                 const sel = window.getSelection();
//                 if (sel && sel.isCollapsed) {
//                     document.execCommand('insertHTML', false, `<a href="${url.trim()}">${url.trim()}</a>`);
//                 } else {
//                     document.execCommand('createLink', false, url.trim());
//                 }
//                 syncEditorState();
//             }
//             return;
//         }
//         if (format === 'clear') {
//             document.execCommand('removeFormat', false);
//             document.execCommand('formatBlock', false, 'div');
//             syncEditorState();
//             return;
//         }

//         const sel = window.getSelection();
//         if (!sel || sel.rangeCount === 0) return;
//         const range = sel.getRangeAt(0);

//         let blockAncestor: Node | null = range.commonAncestorContainer;
//         while (blockAncestor && blockAncestor !== el) {
//             if (blockAncestor.nodeType === Node.ELEMENT_NODE && (blockAncestor as HTMLElement).tagName.toLowerCase() === 'pre') {
//                 unwrapPre(blockAncestor as HTMLElement);
//                 syncEditorState();
//                 return;
//             }
//             blockAncestor = blockAncestor.parentNode;
//         }

//         if (range.toString().includes('\n')) {
//             const preEl = document.createElement('pre');
//             preEl.appendChild(range.extractContents());
//             range.insertNode(preEl);
//             const raw = (preEl.innerText || preEl.textContent || '').replace(/\u00A0/g, ' ');
//             preEl.textContent = raw.replace(/\n+$/, '') || 'code';
//             const newRange = document.createRange();
//             newRange.selectNodeContents(preEl);
//             sel.removeAllRanges();
//             sel.addRange(newRange);
//             syncEditorState();
//             return;
//         }

//         let ancestor: Node | null = range.commonAncestorContainer;
//         while (ancestor && ancestor !== el) {
//             if (ancestor.nodeType === Node.ELEMENT_NODE && (ancestor as HTMLElement).tagName.toLowerCase() === 'code') {
//                 const parent = ancestor.parentNode;
//                 if (parent) {
//                     const textNode = document.createTextNode(ancestor.textContent || '');
//                     parent.replaceChild(textNode, ancestor);
//                     const newRange = document.createRange();
//                     newRange.selectNodeContents(textNode);
//                     sel.removeAllRanges();
//                     sel.addRange(newRange);
//                 }
//                 syncEditorState();
//                 return;
//             }
//             ancestor = ancestor.parentNode;
//         }

//         const codeEl = document.createElement('code');
//         const selectedText = range.toString();
//         codeEl.textContent = selectedText || 'code';
//         range.deleteContents();
//         range.insertNode(codeEl);

//         const newRange = document.createRange();
//         if (selectedText) { newRange.setStartAfter(codeEl); newRange.collapse(true); }
//         else newRange.selectNodeContents(codeEl);
//         sel.removeAllRanges();
//         sel.addRange(newRange);
//         syncEditorState();
//     };

//     const insertMention = (person: { uid: string; fullName: string }) => {
//         const info = mentionRangeRef.current;
//         if (!info) return;
//         const range = document.createRange();
//         range.setStart(info.node, info.start);
//         range.setEnd(info.node, info.end);
//         range.deleteContents();

//         const mentionNode = document.createTextNode(`@${person.fullName} `);
//         range.insertNode(mentionNode);

//         const sel = window.getSelection();
//         if (sel) {
//             const after = document.createRange();
//             after.setStartAfter(mentionNode);
//             after.collapse(true);
//             sel.removeAllRanges();
//             sel.addRange(after);
//         }

//         setMentionSearch(null);
//         mentionRangeRef.current = null;
//         editorRef.current?.focus();
//         syncEditorState();
//     };

//     const handleEditorPaste = (e: React.ClipboardEvent<HTMLDivElement>) => {
//         e.preventDefault();
//         const text = e.clipboardData.getData('text/plain');
//         document.execCommand('insertText', false, text);
//         syncEditorState();
//     };

//     const handleSendMessage = async (e?: React.FormEvent) => {
//         e?.preventDefault();
//         const text = editorRef.current ? htmlToMarkdown(editorRef.current).trim() : '';
//         if ((!text && !stagedAttachment) || !effectiveCohortId || !user.uid || !activeChannel || isSending) return;

//         if (text.length > MAX_MESSAGE_LENGTH) {
//             setAttachmentError(`Message is too long (${text.length}/${MAX_MESSAGE_LENGTH} characters).`);
//             return;
//         }
//         const now = Date.now();
//         if (now - lastSendAtRef.current < MIN_SEND_INTERVAL_MS) return;
//         lastSendAtRef.current = now;

//         setAttachmentError(null);
//         setIsSending(true);
//         try {
//             const uploaded: AttachmentItem[] = [];
//             if (stagedAttachment) {
//                 setIsUploadingAttachment(true);
//                 const fileRef = ref(storage, `community_attachments/${effectiveCohortId}/${activeChannel}/${Date.now()}_${sanitizeFileName(stagedAttachment.name)}`);
//                 const task = uploadBytesResumable(fileRef, stagedAttachment);
//                 const url = await new Promise<string>((resolve, reject) => {
//                     task.on('state_changed',
//                         snap => setUploadProgress(Math.round((snap.bytesTransferred / snap.totalBytes) * 100)),
//                         err => reject(err),
//                         async () => resolve(await getDownloadURL(task.snapshot.ref))
//                     );
//                 });
//                 uploaded.push({ name: stagedAttachment.name, url, size: stagedAttachment.size, type: stagedAttachment.type });
//             }

//             const mentions = allMentionableUsers.filter(u => text.includes(`@${u.fullName}`)).map(u => u.uid);

//             await addDoc(collection(db, 'community_messages'), {
//                 cohortId: effectiveCohortId,
//                 channelId: activeChannel,
//                 text,
//                 senderId: user.uid,
//                 senderName: myName,
//                 senderRole: user.role || 'learner',
//                 createdAt: serverTimestamp(),
//                 attachments: uploaded,
//                 mentions,
//                 replyTo: replyingTo ? {
//                     id: replyingTo.id,
//                     senderName: safeName(replyingTo.senderName, replyingTo.senderId),
//                     text: redactDigits(replyingTo.text).slice(0, 100)
//                 } : null
//             });

//             if (editorRef.current) editorRef.current.innerHTML = '';
//             setHasDraft(false);
//             setDraftPreviewUrl(null);
//             setDismissedPreviewUrls(new Set());
//             setActiveFormats({ bold: false, italic: false, strike: false, ul: false, ol: false, quote: false, code: false, codeBlock: false });
//             setReplyingTo(null);
//             setStagedAttachment(null);
//             setUploadProgress(0);
//             if (fileInputRef.current) fileInputRef.current.value = '';

//             const unique = Array.from(new Set(mentions)).filter(uid => uid !== user.uid);
//             if (unique.length > 0) {
//                 const label = activeDmUser ? 'a direct message' : `#${activeChannelData?.name || 'channel'}`;
//                 const snippet = redactDigits(text);
//                 Promise.all(unique.map(uid =>
//                     addDoc(collection(db, 'notifications'), {
//                         userId: uid,
//                         recipientId: uid,
//                         title: `${myName} mentioned you`,
//                         message: `${myName} mentioned you in ${label}: "${snippet.slice(0, 90)}${snippet.length > 90 ? '...' : ''}"`,
//                         type: 'community_mention',
//                         channelId: activeChannel,
//                         cohortId: effectiveCohortId,
//                         read: false,
//                         senderId: user.uid,
//                         senderName: myName,
//                         createdAt: serverTimestamp()
//                     })
//                 )).catch(err => console.warn('[CommunityHub] mention notification failed:', err?.message));
//             }
//         } catch (err) {
//             console.error('[CommunityHub] send failed:', err);
//             setAttachmentError('Message failed to send. Please try again.');
//         } finally {
//             setIsUploadingAttachment(false);
//             setIsSending(false);
//         }
//     };

//     const handleEditorKeyDown = (e: React.KeyboardEvent<HTMLDivElement>) => {
//         if (mentionSearch !== null && filteredMentionUsers.length > 0) {
//             if (e.key === 'ArrowDown') { e.preventDefault(); setMentionSelectedIdx(p => (p + 1) % filteredMentionUsers.length); return; }
//             if (e.key === 'ArrowUp') { e.preventDefault(); setMentionSelectedIdx(p => (p - 1 + filteredMentionUsers.length) % filteredMentionUsers.length); return; }
//             if (e.key === 'Enter' || e.key === 'Tab') { e.preventDefault(); insertMention(filteredMentionUsers[mentionSelectedIdx]); return; }
//             if (e.key === 'Escape') { e.preventDefault(); setMentionSearch(null); return; }
//         }
//         if ((e.ctrlKey || e.metaKey) && !e.shiftKey && !e.altKey) {
//             const k = e.key.toLowerCase();
//             if (k === 'b') { e.preventDefault(); applyFormatting('bold'); return; }
//             if (k === 'i') { e.preventDefault(); applyFormatting('italic'); return; }
//             if (k === 'e') { e.preventDefault(); applyFormatting('code'); return; }
//         }
//         if (e.key === 'Enter' && !e.shiftKey && isSelectionInTag('pre')) {
//             e.preventDefault();
//             if (!document.execCommand('insertLineBreak')) document.execCommand('insertHTML', false, '<br>');
//             syncEditorState();
//             return;
//         }
//         if (e.key === 'Enter' && !e.shiftKey && (isSelectionInTag('li') || isSelectionInTag('blockquote'))) {
//             setTimeout(syncEditorState, 0);
//             return;
//         }
//         if (e.key === 'Enter' && !e.shiftKey) {
//             e.preventDefault();
//             handleSendMessage();
//         }
//     };

//     const handleCreateChannel = async (e: React.FormEvent) => {
//         e.preventDefault();
//         const name = newChannelName.trim().toLowerCase().replace(/[^a-z0-9\s-]/g, '').replace(/\s+/g, '-');
//         if (!name || !effectiveCohortId) return;
//         setIsCreatingChannel(true);
//         try {
//             const docRef = await addDoc(collection(db, 'community_channels'), {
//                 cohortId: effectiveCohortId,
//                 name,
//                 isPrivate: isNewChannelPrivate,
//                 isDirect: false,
//                 members: isNewChannelPrivate ? Array.from(new Set([user.uid, ...selectedMembers])) : [],
//                 createdBy: user.uid,
//                 createdAt: serverTimestamp()
//             });
//             setShowCreateModal(false);
//             setNewChannelName('');
//             setIsNewChannelPrivate(false);
//             setSelectedMembers([]);
//             openChannel(docRef.id);
//         } catch (err) {
//             console.error('[CommunityHub] failed to create channel:', err);
//         } finally {
//             setIsCreatingChannel(false);
//         }
//     };

//     const handleSendSnippet = async (e: React.FormEvent) => {
//         e.preventDefault();
//         const code = snippetCode.trim();
//         if (!code || !effectiveCohortId || !user.uid || !activeChannel) return;
//         if (code.length > MAX_MESSAGE_LENGTH * 4) { setAttachmentError('Snippet is too large.'); return; }
//         setIsSending(true);
//         try {
//             const fenced = `\`\`\`${snippetLanguage}\n${code}\n\`\`\``;
//             await addDoc(collection(db, 'community_messages'), {
//                 cohortId: effectiveCohortId,
//                 channelId: activeChannel,
//                 text: snippetComment.trim() ? `${snippetComment.trim()}\n\n${fenced}` : fenced,
//                 senderId: user.uid,
//                 senderName: myName,
//                 senderRole: user.role || 'learner',
//                 createdAt: serverTimestamp(),
//                 attachments: [],
//                 mentions: []
//             });
//             setShowSnippetModal(false);
//             setSnippetCode('');
//             setSnippetComment('');
//         } catch (err) {
//             console.error('[CommunityHub] failed to send snippet:', err);
//         } finally {
//             setIsSending(false);
//         }
//     };

//     /* ============================================================
//        RENDER DERIVATIONS
//        ============================================================ */

//     const activeTitle = activeDmUser
//         ? activeDmUser.fullName
//         : (activeChannelData?.name || (activeChannel.endsWith('_general') ? 'general' : ''));
//     const canManageMembers = !!activeChannelData && activeChannelData.isPrivate && !activeChannelData.isDirect &&
//         (isStaff || activeChannelData.createdBy === user.uid);

//     const retryFeed = () => setFeedRetryNonce(n => n + 1);

//     const memberList = useMemo(() => {
//         const inChannel = new Set(activeChannelData?.members || []);
//         const q = memberSearchQuery.trim().toLowerCase();
//         return allMentionableUsers
//             .filter(u => !q || u.fullName.toLowerCase().includes(q))
//             .filter(u => memberFilterTab === 'all' ? true : memberFilterTab === 'in_channel' ? inChannel.has(u.uid) : !inChannel.has(u.uid));
//     }, [allMentionableUsers, activeChannelData, memberSearchQuery, memberFilterTab]);

//     const staffDmUsers = useMemo(
//         () => filteredDmUsers.filter(u => getPenRoleKey(u.role) !== 'learner'),
//         [filteredDmUsers]
//     );
//     const learnerDmUsers = useMemo(
//         () => filteredDmUsers.filter(u => getPenRoleKey(u.role) === 'learner'),
//         [filteredDmUsers]
//     );
//     const visibleLearnerDmUsers = learnerDmUsers.slice(0, dmVisibleCount);

//     const feedItems = useMemo(() => {
//         const out: Array<{ msg: ChatMessage; grouped: boolean; dateLabel: string | null }> = [];
//         let prev: ChatMessage | null = null;
//         let prevDay = '';
//         messages.forEach(m => {
//             const ms = getMsgTimeMs(m);
//             const dayKey = new Date(ms).toDateString();
//             const dateLabel = dayKey !== prevDay ? formatDayLabel(ms) : null;
//             const grouped = !!prev && !dateLabel && prev.senderId === m.senderId &&
//                 ms - getMsgTimeMs(prev) < GROUP_WINDOW_MS && !m.replyTo && !m.forwardedFrom;
//             out.push({ msg: m, grouped, dateLabel });
//             prev = m;
//             prevDay = dayKey;
//         });
//         return out;
//     }, [messages]);

//     const headerSub = activeDmUser
//         ? (onlineUserIds.has(activeDmUser.uid) ? 'Active now' : 'Offline')
//         : activeChannelData?.isPrivate
//             ? `Private · ${activeChannelData.members?.length || 0} member${(activeChannelData.members?.length || 0) === 1 ? '' : 's'}`
//             : `Everyone in ${activeCohortName}`;

//     const drawerPerson = inspectedPerson || activeDmUser || personByUid.get(user.uid) || {
//         uid: user.uid, fullName: myName, role: user.role || 'learner', cohortName: activeCohortName,
//     };

//     const toolbarGroups: Array<Array<{ key: 'bold' | 'italic' | 'strike' | 'link' | 'ul' | 'ol' | 'quote' | 'code' | 'clear'; title: string; icon: React.ReactNode; on: boolean }>> = [
//         [
//             { key: 'bold', title: 'Bold (Ctrl+B)', icon: <Bold size={14} />, on: activeFormats.bold },
//             { key: 'italic', title: 'Italic (Ctrl+I)', icon: <Italic size={14} />, on: activeFormats.italic },
//             { key: 'strike', title: 'Strikethrough', icon: <Strikethrough size={14} />, on: activeFormats.strike },
//             { key: 'link', title: 'Insert link', icon: <Link2 size={14} />, on: false },
//         ],
//         [
//             { key: 'ul', title: 'Bulleted list', icon: <List size={14} />, on: activeFormats.ul },
//             { key: 'ol', title: 'Numbered list', icon: <ListOrdered size={14} />, on: activeFormats.ol },
//             { key: 'quote', title: 'Blockquote', icon: <Quote size={14} />, on: activeFormats.quote },
//             { key: 'code', title: 'Inline code / code block (Ctrl+E)', icon: <Code size={14} />, on: activeFormats.code || activeFormats.codeBlock },
//             { key: 'clear', title: 'Clear formatting', icon: <RemoveFormatting size={14} />, on: false },
//         ],
//     ];

//     /* ============================================================
//        RENDER
//        ============================================================ */

//     const hubContent = (
//         <div className={`mlab-hub-root${isChatFullscreen ? ' is-full' : ''}`}>

//             {/* ── HERO HEADER (Layer 1 — hidden in full screen) ── */}
//             {!isChatFullscreen && (
//                 <header className="ch-hero">
//                     <div className="ch-hero__left">
//                         <div className="ch-hero__icon"><Users size={24} /></div>
//                         <div>
//                             <span className="ch-hero__eyebrow">Cohort Collaboration · Real-Time Workspace</span>
//                             <h1 className="ch-hero__title">Community Hub</h1>
//                             <p className="ch-hero__sub">
//                                 Connect with your facilitators, assessors, and cohort peers across public channels and direct messages.
//                             </p>
//                         </div>
//                     </div>

//                     <div className="ch-hero__right">
//                         <div className="ch-hero__pills">
//                             <span className="ch-pill">
//                                 <Users size={12} />
//                                 {rosterReady ? <>{cohortMemberCount} Members</> : <KpiSkeleton width="76px" />}
//                             </span>
//                             <span className="ch-pill is-ok">
//                                 <span className="ch-dot" />
//                                 {rosterReady ? <>{cohortOnlineCount} Online Now</> : <KpiSkeleton width="76px" />}
//                             </span>
//                             <span className="ch-pill">
//                                 <Hash size={12} />
//                                 {channelsStatus === 'ready' ? <>{visibleChannels.length} Channels</> : <KpiSkeleton width="66px" />}
//                             </span>
//                             {cohorts.length > 0 && <CohortSelect cohorts={cohorts} value={effectiveCohortId} onChange={handleCohortSelect} />}
//                         </div>
//                     </div>
//                 </header>
//             )}

//             {/* ── FULL-SCREEN WORKSPACE BAR ── */}
//             {isChatFullscreen && (
//                 <div className="lfm-header hub-bar" style={{ flexWrap: 'wrap' }}>
//                     <h2 className="lfm-header__title"><Users size={18} /> Community Hub</h2>
//                     <span className="hub-chip" style={{ border: 'none', background: 'transparent', padding: 0, textTransform: 'none', letterSpacing: 0, fontFamily: 'var(--font-body)', fontWeight: 400, color: 'rgba(255,255,255,0.82)' }}>
//                         {rosterReady ? <>{cohortMemberCount} Members</> : <KpiSkeleton width="80px" />}
//                         <span>•</span>
//                         <span className="ch-dot" />
//                         <strong style={{ color: '#d9f99d' }}>{rosterReady ? `${cohortOnlineCount} Online` : '…'}</strong>
//                     </span>
//                     <div className="hub-bar-actions" style={{ marginLeft: 'auto' }}>
//                         {cohorts.length > 0 && <CohortSelect cohorts={cohorts} value={effectiveCohortId} onChange={handleCohortSelect} />}
//                         <button type="button" className="lfm-btn lfm-btn--green lfm-btn--sm" onClick={() => setIsChatFullscreen(false)} title="Exit full screen (Esc)">
//                             <Minimize2 size={13} /> Exit Full Screen
//                         </button>
//                     </div>
//                 </div>
//             )}

//             {/* ── LAYER 2 · 3-COLUMN WORKSPACE (floats over hero bottom edge) ── */}
//             <div className="ch-workspace">

//                 {/* ── COLUMN 1: SIDEBAR ── */}
//                 <aside className="ch-side">
//                     <div style={{ padding: '1rem 0.85rem 0.5rem' }}>
//                         <div className="lfm-section-hdr" style={{ justifyContent: 'space-between' }}>
//                             <button type="button" className={`hub-collapse ${channelsCollapsed ? 'collapsed' : ''}`} onClick={() => setChannelsCollapsed(v => !v)} aria-expanded={!channelsCollapsed}><ChevronDown size={12} className="hub-chev" /><Hash size={13} /> Channels</button>
//                             <button type="button" className="hub-add-btn" onClick={() => setShowCreateModal(true)} title="Create channel" aria-label="Create channel">
//                                 <Plus size={14} strokeWidth={2.75} />
//                             </button>
//                         </div>
//                         <div style={{ maxHeight: 200, overflowY: 'auto', display: channelsCollapsed ? 'none' : undefined }}>
//                             <LoadGate
//                                 status={channelsStatus}
//                                 onRetry={() => setChannelsRetryNonce(n => n + 1)}
//                                 errorLabel="channels"
//                                 skeleton={<>{[0, 1, 2].map(i => <ChannelSkeletonItem key={i} />)}</>}
//                             >
//                                 {visibleChannels.map(c => {
//                                     const active = c.id === activeChannel && !activeDmUser;
//                                     const unread = unreadByChannel[c.id] || 0;
//                                     return (
//                                         <button key={c.id} type="button" onClick={() => openChannel(c.id)} aria-current={active ? 'true' : undefined}
//                                             className={`hub-nav-item ${active ? 'active' : ''} ${unread ? 'unread' : ''}`}>
//                                             {c.isPrivate ? <Lock size={14} /> : <Hash size={14} />}
//                                             <span className="hub-nav-label">{c.name}</span>
//                                             {unread > 0 && !active && <span className="hub-badge">{unread > 99 ? '99+' : unread}</span>}
//                                         </button>
//                                     );
//                                 })}
//                             </LoadGate>
//                         </div>
//                     </div>

//                     <div style={{ padding: '0.5rem 0.85rem 0', display: 'flex', flexDirection: 'column', flex: 1, minHeight: 0 }}>
//                         <div className="lfm-section-hdr"><button type="button" className={`hub-collapse ${dmsCollapsed ? 'collapsed' : ''}`} onClick={() => setDmsCollapsed(v => !v)} aria-expanded={!dmsCollapsed}><ChevronDown size={12} className="hub-chev" /><MessageSquare size={13} /> Direct Messages</button></div>
//                         {rosterReady && !dmsCollapsed && (
//                             <div className="hub-search">
//                                 <Search size={13} />
//                                 <input className="lfm-input mlab-hub-input" aria-label="Search members" value={dmSearch} maxLength={60} onChange={e => setDmSearch(e.target.value)} placeholder="Search members…" />
//                             </div>
//                         )}
//                         {rosterReady && rosterPartial && !dmsCollapsed && (
//                             <button type="button" className="lfm-btn lfm-btn--ghost lfm-btn--sm lfm-btn--block" onClick={() => setRosterRetryNonce(n => n + 1)} style={{ marginBottom: 8 }}>
//                                 <RefreshCw size={12} /> Some names still loading — retry
//                             </button>
//                         )}
//                         <div style={{ flex: 1, overflowY: 'auto', paddingBottom: 12, display: dmsCollapsed ? 'none' : undefined }}>
//                             <LoadGate
//                                 status={rosterStatus}
//                                 onRetry={() => setRosterRetryNonce(n => n + 1)}
//                                 errorLabel="the member list"
//                                 skeleton={<>{Array.from({ length: 8 }).map((_, i) => <DmSkeletonItem key={i} />)}</>}
//                             >
//                                 {filteredDmUsers.length === 0 ? (
//                                     <p style={{ fontSize: '0.78rem', color: 'var(--ch-muted)', padding: 8 }}>No members found.</p>
//                                 ) : (
//                                     <>
//                                         {staffDmUsers.length > 0 && (
//                                             <>
//                                                 <div className="hub-sub-divider">Cohort Team ({staffDmUsers.length})</div>
//                                                 {staffDmUsers.map(u => {
//                                                     const dmId = getDmChannelId(u.uid);
//                                                     return (
//                                                         <DmRow
//                                                             key={u.uid}
//                                                             person={u}
//                                                             dmId={dmId}
//                                                             active={activeChannel === dmId}
//                                                             online={onlineUserIds.has(u.uid)}
//                                                             unread={unreadByChannel[dmId] || 0}
//                                                             onOpen={openDirectMessage}
//                                                             onInspect={handleInspectPerson}
//                                                         />
//                                                     );
//                                                 })}
//                                             </>
//                                         )}

//                                         {learnerDmUsers.length > 0 && (
//                                             <>
//                                                 <div className="hub-sub-divider">Peers ({learnerDmUsers.length})</div>
//                                                 {visibleLearnerDmUsers.map(u => {
//                                                     const dmId = getDmChannelId(u.uid);
//                                                     return (
//                                                         <DmRow
//                                                             key={u.uid}
//                                                             person={u}
//                                                             dmId={dmId}
//                                                             active={activeChannel === dmId}
//                                                             online={onlineUserIds.has(u.uid)}
//                                                             unread={unreadByChannel[dmId] || 0}
//                                                             onOpen={openDirectMessage}
//                                                             onInspect={handleInspectPerson}
//                                                         />
//                                                     );
//                                                 })}
//                                             </>
//                                         )}

//                                         {learnerDmUsers.length > dmVisibleCount && (
//                                             <button type="button" className="lfm-btn lfm-btn--ghost lfm-btn--sm lfm-btn--block" onClick={() => setDmVisibleCount(c => c + DM_PAGE_SIZE)} style={{ marginTop: 6 }}>
//                                                 Show more ({learnerDmUsers.length - dmVisibleCount} remaining)
//                                             </button>
//                                         )}
//                                     </>
//                                 )}
//                             </LoadGate>
//                         </div>
//                     </div>
//                 </aside>

//                 {/* ── COLUMN 2: CHAT ── */}
//                 <section className="ch-main">
//                     <div className="lfm-header hub-bar">
//                         <h2 className="lfm-header__title">
//                             {!activeTitle ? (
//                                 <SkeletonBlock width="140px" height="16px" />
//                             ) : (
//                                 <>
//                                     {activeDmUser ? <MessageSquare size={16} /> : activeChannelData?.isPrivate ? <Lock size={16} /> : <Hash size={16} />}
//                                     <span style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{activeTitle}</span>
//                                     <span
//                                         className="hub-bar-sub"
//                                         style={activeDmUser && onlineUserIds.has(activeDmUser.uid) ? { color: 'var(--ch-accent)', fontWeight: 700 } : undefined}
//                                     >
//                                         {headerSub}
//                                     </span>
//                                 </>
//                             )}
//                         </h2>
//                         <div className="hub-bar-actions">
//                             {canManageMembers && rosterReady && (
//                                 <button type="button" className="lfm-btn lfm-btn--ghost lfm-btn--sm" onClick={() => setShowManageMembersModal(true)}>
//                                     <UserPlus size={13} /> Manage members
//                                 </button>
//                             )}
//                             <button
//                                 type="button"
//                                 className={`lfm-btn lfm-btn--sm ${inspectedPerson ? 'lfm-btn--green' : 'lfm-btn--ghost'}`}
//                                 onClick={() => setInspectedPerson(prev => (prev ? null : drawerPerson))}
//                                 title={inspectedPerson ? 'Hide profile panel' : 'View member profile'}
//                             >
//                                 <UserIcon size={13} /> Profile
//                             </button>
//                             {!isChatFullscreen && (
//                                 <button type="button" className="lfm-btn lfm-btn--green lfm-btn--sm" onClick={() => setIsChatFullscreen(true)}
//                                     title="Expand workspace to full screen" aria-label="Expand workspace to full screen">
//                                     <Maximize2 size={13} /> Full Screen
//                                 </button>
//                             )}
//                         </div>
//                     </div>

//                     {/* Feed */}
//                     <div style={{ position: 'relative', flex: 1, minHeight: 0 }}>
//                         {unreadAboveCount > 0 && (
//                             <button type="button" className="hub-float-btn" onClick={scrollToFirstUnread} style={{ top: 10 }}>
//                                 <ChevronUp size={12} /> {unreadAboveCount} unread above
//                             </button>
//                         )}
//                         {unreadBelowCount > 0 && (
//                             <button type="button" className="hub-float-btn" onClick={() => scrollToBottom()} style={{ bottom: 10 }}>
//                                 <ChevronDown size={12} /> {unreadBelowCount} unread below
//                             </button>
//                         )}
//                         {showJump && unreadBelowCount === 0 && (
//                             <button
//                                 type="button"
//                                 className="hub-jump"
//                                 onClick={() => scrollToBottom()}
//                                 aria-label="Jump to latest message"
//                                 title="Jump to latest"
//                             >
//                                 <ArrowDown size={16} strokeWidth={2.75} style={{ width: 16, height: 16, flexShrink: 0 }} />
//                             </button>
//                         )}

//                         <div ref={feedContainerRef} onScroll={handleFeedScroll} role="log" aria-live="polite" aria-label="Messages" className="hub-feed">
//                             <LoadGate
//                                 status={feedStatus}
//                                 onRetry={retryFeed}
//                                 errorLabel="messages"
//                                 skeleton={
//                                     <>
//                                         <MessageSkeletonRow widthVariance={1} />
//                                         <MessageSkeletonRow isOwn widthVariance={0.8} />
//                                         <MessageSkeletonRow widthVariance={1.15} />
//                                         <MessageSkeletonRow isOwn widthVariance={0.9} />
//                                     </>
//                                 }
//                             >
//                                 {messages.length === 0 ? (
//                                     <div className="hub-empty">
//                                         <div className="hub-empty-icon"><MessageSquare size={26} /></div>
//                                         <strong>{activeDmUser ? `Start a conversation with ${activeDmUser.fullName}` : `Welcome to #${activeTitle || 'general'}`}</strong>
//                                         <span>Be the first to start the conversation.</span>
//                                     </div>
//                                 ) : (
//                                     <>
//                                         {hasMoreHistory ? (
//                                             <div style={{ display: 'flex', justifyContent: 'center', padding: '12px 0' }}>
//                                                 <button
//                                                     type="button"
//                                                     className="lfm-btn lfm-btn--ghost lfm-btn--sm"
//                                                     onClick={loadOlderMessages}
//                                                     disabled={isLoadingOlder}
//                                                 >
//                                                     {isLoadingOlder ? (
//                                                         <><Loader2 size={12} className="lfm-spin" /> Loading older messages…</>
//                                                     ) : (
//                                                         <><ChevronUp size={12} /> Load older messages</>
//                                                     )}
//                                                 </button>
//                                             </div>
//                                         ) : messages.length >= PAGE_SIZE && (
//                                             <div className="hub-date-sep"><span>Beginning of conversation</span></div>
//                                         )}
//                                         {feedItems.map(({ msg: m, grouped, dateLabel }) => (
//                                             <React.Fragment key={m.id}>
//                                                 {dateLabel && <div className="hub-date-sep"><span>{dateLabel}</span></div>}
//                                                 <MessageRow
//                                                     msg={m}
//                                                     isOwn={m.senderId === user.uid}
//                                                     grouped={grouped}
//                                                     canDelete={m.senderId === user.uid || isStaff}
//                                                     showNewDivider={initialUnreadId === m.id && unreadIds.size > 0}
//                                                     myUid={user.uid}
//                                                     myName={myName}
//                                                     nameByUid={nameByUid}
//                                                     photoByUid={photoByUid}
//                                                     registerEl={registerEl}
//                                                     onToggleReaction={toggleReaction}
//                                                     onReply={handleReply}
//                                                     onForward={handleForward}
//                                                     onDelete={handleDeleteMessage}
//                                                     onPreview={handlePreview}
//                                                     onOpenCode={handleOpenCode}
//                                                     onInspectProfile={handleInspectProfileByUid}
//                                                 />
//                                             </React.Fragment>
//                                         ))}
//                                     </>
//                                 )}
//                             </LoadGate>
//                         </div>
//                     </div>

//                     {/* Composer */}
//                     <div className="hub-composer">
//                         {mentionSearch !== null && filteredMentionUsers.length > 0 && (
//                             <div role="listbox" className="hub-popover" style={{ position: 'absolute', bottom: '100%', left: 20, right: 20, maxHeight: 220, overflowY: 'auto' }}>
//                                 {filteredMentionUsers.map((u, i) => (
//                                     <button key={u.uid} type="button" role="option" aria-selected={i === mentionSelectedIdx}
//                                         className={`hub-popover-item ${i === mentionSelectedIdx ? 'active' : ''}`}
//                                         onMouseDown={e => { e.preventDefault(); insertMention(u); }}>
//                                         <AtSign size={13} color="var(--ch-accent-deep)" /> <span style={{ flex: 1, fontWeight: 700 }}>{u.fullName}</span> {getRoleBadge(u.role)}
//                                     </button>
//                                 ))}
//                             </div>
//                         )}

//                         {replyingTo && (
//                             <div className="lfm-flags-panel" style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', marginBottom: 8, padding: '0.5rem 0.85rem', fontSize: '0.78rem', color: 'var(--ch-ink)' }}>
//                                 <span style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
//                                     Replying to <strong>{safeName(replyingTo.senderName, replyingTo.senderId)}</strong>: {redactDigits(replyingTo.text).slice(0, 80)}
//                                 </span>
//                                 <button type="button" className="lfm-close-btn" onClick={() => setReplyingTo(null)} aria-label="Cancel reply" style={{ color: 'var(--ch-muted)' }}><X size={14} /></button>
//                             </div>
//                         )}

//                         {stagedAttachment && (
//                             <div className="lfm-flags-panel" style={{ flexDirection: 'row', alignItems: 'center', gap: 8, marginBottom: 8, padding: '0.5rem 0.85rem', fontSize: '0.78rem', borderLeftColor: 'var(--ch-accent)' }}>
//                                 <FileText size={14} color="var(--ch-ink)" />
//                                 <span style={{ flex: 1, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', color: 'var(--ch-ink)' }}>{stagedAttachment.name} ({formatBytes(stagedAttachment.size)})</span>
//                                 {isUploadingAttachment && <span style={{ fontFamily: 'var(--font-heading)', fontWeight: 700, color: 'var(--ch-ink)' }}>{uploadProgress}%</span>}
//                                 {!isUploadingAttachment && (
//                                     <button type="button" className="lfm-close-btn" onClick={() => { setStagedAttachment(null); if (fileInputRef.current) fileInputRef.current.value = ''; }} aria-label="Remove attachment" style={{ color: 'var(--ch-muted)' }}><X size={14} /></button>
//                                 )}
//                             </div>
//                         )}
//                         {attachmentError && (
//                             <div role="alert" className="lfm-error-banner" style={{ marginBottom: 8, padding: '0.5rem 0.85rem', fontSize: '0.78rem' }}>
//                                 <AlertCircle size={14} /><span>{attachmentError}</span>
//                             </div>
//                         )}

//                         {draftPreviewUrl && (
//                             <div style={{ marginBottom: 8 }}>
//                                 <LinkPreviewCard
//                                     url={draftPreviewUrl}
//                                     compact
//                                     onDismiss={() => {
//                                         setDismissedPreviewUrls(prev => new Set(prev).add(draftPreviewUrl));
//                                         setDraftPreviewUrl(null);
//                                     }}
//                                 />
//                             </div>
//                         )}

//                         <div className="hub-editor-frame">
//                             {showEmojiPopover && (
//                                 <div className="hub-popover" style={{ position: 'absolute', bottom: 'calc(100% + 6px)', left: 10, padding: '6px 8px', display: 'flex', flexWrap: 'wrap', gap: 4, maxWidth: 280 }}>
//                                     {PICKER_EMOJIS.map(emo => (
//                                         <button key={emo} type="button" className="hub-emoji-btn" onMouseDown={e => e.preventDefault()}
//                                             onClick={() => {
//                                                 editorRef.current?.focus();
//                                                 document.execCommand('insertText', false, emo);
//                                                 syncEditorState();
//                                                 setShowEmojiPopover(false);
//                                             }}>
//                                             {emo}
//                                         </button>
//                                     ))}
//                                 </div>
//                             )}

//                             <div className="hub-toolbar">
//                                 {toolbarGroups.map((group, gi) => (
//                                     <React.Fragment key={gi}>
//                                         {gi > 0 && <span className="hub-toolbar-sep" />}
//                                         {group.map(b => (
//                                             <button key={b.key} type="button" className={`hub-tool ${b.on ? 'active' : ''}`}
//                                                 title={b.title} aria-label={b.title} aria-pressed={b.on} disabled={!feedReady}
//                                                 onMouseDown={e => e.preventDefault()} onClick={() => applyFormatting(b.key)}>
//                                                 {b.icon}
//                                             </button>
//                                         ))}
//                                     </React.Fragment>
//                                 ))}

//                                 <span className="hub-toolbar-sep" />

//                                 <button type="button" className="hub-tool" title="Mention someone (@)" aria-label="Mention someone" disabled={!feedReady}
//                                     onMouseDown={e => e.preventDefault()}
//                                     onClick={() => { editorRef.current?.focus(); document.execCommand('insertText', false, '@'); syncEditorState(); }}>
//                                     <AtSign size={14} />
//                                 </button>
//                                 <button type="button" className={`hub-tool ${showEmojiPopover ? 'active' : ''}`} title="Insert emoji" aria-label="Insert emoji" disabled={!feedReady}
//                                     onMouseDown={e => e.preventDefault()} onClick={() => setShowEmojiPopover(p => !p)}>
//                                     <Smile size={14} />
//                                 </button>

//                                 <button type="button" className="lfm-btn lfm-btn--primary lfm-btn--sm" onClick={() => setShowSnippetModal(true)} disabled={!feedReady} style={{ marginLeft: 6, padding: '0.25rem 0.7rem' }}>
//                                     <Terminal size={12} color="var(--ch-accent)" /> Snippet
//                                 </button>
//                             </div>

//                             <div className="hub-editor-row">
//                                 <input ref={fileInputRef} type="file" onChange={handleFileSelect} style={{ display: 'none' }} />
//                                 <button type="button" className="hub-tool" onClick={() => fileInputRef.current?.click()} disabled={!feedReady} aria-label="Attach file" style={{ padding: 6 }}><Paperclip size={18} /></button>
//                                 <div
//                                     ref={editorRef}
//                                     role="textbox"
//                                     aria-label="Message"
//                                     aria-multiline="true"
//                                     contentEditable={feedReady}
//                                     suppressContentEditableWarning
//                                     className="mlab-composer-editor"
//                                     data-placeholder={`Message ${activeDmUser ? activeDmUser.fullName : '#' + (activeTitle || 'general')} (type @ to mention)...`}
//                                     onInput={syncEditorState}
//                                     onKeyDown={handleEditorKeyDown}
//                                     onKeyUp={updateActiveFormats}
//                                     onMouseUp={updateActiveFormats}
//                                     onPaste={handleEditorPaste}
//                                 />
//                                 <button type="button" className="lfm-btn lfm-btn--green" onClick={() => handleSendMessage()}
//                                     disabled={isSending || !feedReady || (!hasDraft && !stagedAttachment)} aria-label="Send">
//                                     {isSending ? <Loader2 size={15} className="lfm-spin" /> : <><Send size={14} /> Send</>}
//                                 </button>
//                             </div>
//                         </div>
//                         <div className="hub-hint">
//                             Return to send • Shift + Return for new line • Ctrl+B / I / E to format • Click a name or avatar to view a profile
//                         </div>
//                     </div>
//                 </section>

//                 {/* ── COLUMN 3: PROFILE DRAWER ── */}
//                 {inspectedPerson && (
//                     <ProfileInspectorDrawer
//                         person={inspectedPerson}
//                         isOnline={onlineUserIds.has(inspectedPerson.uid)}
//                         cohortName={activeCohortName}
//                         isSelf={inspectedPerson.uid === user.uid}
//                         canSeeEmail={isStaff}
//                         onClose={() => setInspectedPerson(null)}
//                         onMessageUser={openDirectMessage}
//                     />
//                 )}
//             </div>

//             {/* ── CREATE CHANNEL MODAL ── */}
//             {showCreateModal && (
//                 <ModalShell
//                     title={<><Hash size={16} /> Create Channel</>}
//                     onClose={() => setShowCreateModal(false)}
//                     footer={
//                         <>
//                             <button type="button" className="lfm-btn lfm-btn--ghost" onClick={() => setShowCreateModal(false)}>Cancel</button>
//                             <button type="submit" form="hub-create-channel-form" className="lfm-btn lfm-btn--primary" disabled={isCreatingChannel || !newChannelName.trim()}>
//                                 {isCreatingChannel ? <><Loader2 size={13} className="lfm-spin" /> Creating…</> : <><Plus size={13} /> Create Channel</>}
//                             </button>
//                         </>
//                     }
//                 >
//                     <form id="hub-create-channel-form" onSubmit={handleCreateChannel} noValidate style={{ display: 'flex', flexDirection: 'column', gap: '1.25rem' }}>
//                         <div>
//                             <div className="lfm-section-hdr"><Hash size={13} /> Channel Details</div>
//                             <div className="lfm-fg">
//                                 <label htmlFor="hub-new-channel">Channel Name *</label>
//                                 <input id="hub-new-channel" autoFocus className="lfm-input mlab-hub-input" value={newChannelName} onChange={e => setNewChannelName(e.target.value)} placeholder="e.g. project-help" maxLength={40} />
//                             </div>
//                         </div>
//                         <div className="lfm-flags-panel">
//                             <label className="lfm-checkbox-row">
//                                 <input type="checkbox" checked={isNewChannelPrivate} onChange={e => setIsNewChannelPrivate(e.target.checked)} />
//                                 <Lock size={13} /> Make private (invite only)
//                             </label>
//                         </div>
//                         {isNewChannelPrivate && (
//                             <div>
//                                 <div className="lfm-section-hdr"><Users size={13} /> Invite Members</div>
//                                 <div className="hub-pick-panel">
//                                     <LoadGate status={rosterStatus} onRetry={() => setRosterRetryNonce(n => n + 1)} errorLabel="the member list"
//                                         skeleton={<>{[0, 1, 2, 3].map(i => <MemberRowSkeleton key={i} />)}</>}>
//                                         {allMentionableUsers.map(u => (
//                                             <label key={u.uid} className="lfm-checkbox-row" style={{ padding: '5px 4px' }}>
//                                                 <input type="checkbox" checked={selectedMembers.includes(u.uid)}
//                                                     onChange={e => setSelectedMembers(p => e.target.checked ? [...p, u.uid] : p.filter(x => x !== u.uid))} />
//                                                 {u.fullName}
//                                             </label>
//                                         ))}
//                                     </LoadGate>
//                                 </div>
//                             </div>
//                         )}
//                     </form>
//                 </ModalShell>
//             )}

//             {/* ── MANAGE MEMBERS MODAL ── */}
//             {showManageMembersModal && (
//                 <ModalShell
//                     title={<><Users size={16} /> Manage Members · #{activeChannelData?.name}</>}
//                     onClose={() => setShowManageMembersModal(false)}
//                     width={580}
//                     height={600}
//                     footer={<button type="button" className="lfm-btn lfm-btn--ghost" onClick={() => setShowManageMembersModal(false)}>Done</button>}
//                 >
//                     <div className="lfm-fg" style={{ flexShrink: 0 }}>
//                         <label>Filter Roster</label>
//                         <input className="lfm-input mlab-hub-input" aria-label="Search members" value={memberSearchQuery} onChange={e => setMemberSearchQuery(e.target.value)} placeholder="Search members…" />
//                     </div>
//                     <div className="lfm-tabs" style={{ flexShrink: 0 }}>
//                         {(['all', 'in_channel', 'available'] as const).map(t => (
//                             <button key={t} type="button" className={`lfm-tab ${memberFilterTab === t ? 'active' : ''}`} onClick={() => setMemberFilterTab(t)}>
//                                 {t === 'all' ? 'All' : t === 'in_channel' ? 'In Channel' : 'Available'}
//                             </button>
//                         ))}
//                     </div>
//                     <div style={{ flex: 1, minHeight: 0, overflowY: 'auto' }}>
//                         <LoadGate status={rosterStatus} onRetry={() => setRosterRetryNonce(n => n + 1)} errorLabel="the member list"
//                             skeleton={<>{[0, 1, 2, 3, 4].map(i => <MemberRowSkeleton key={i} />)}</>}>
//                             {memberList.length === 0 ? (
//                                 <div className="hub-empty" style={{ minHeight: 200 }}><span>No members match.</span></div>
//                             ) : memberList.slice(0, 200).map(u => {
//                                 const isMember = !!activeChannelData?.members?.includes(u.uid);
//                                 return (
//                                     <div key={u.uid} className="hub-member-row">
//                                         <div style={{ display: 'flex', alignItems: 'center', gap: 10, minWidth: 0 }}>
//                                             <span className="hub-avatar" style={{ width: 32, height: 32, fontSize: '0.72rem' }}>
//                                                 {u.photoURL ? <img src={u.photoURL} alt={u.fullName} /> : initials(u.fullName)}
//                                             </span>
//                                             <div style={{ minWidth: 0 }}>
//                                                 <div className="hub-member-name">{u.fullName}</div>
//                                                 <div className="hub-member-role">{u.role}</div>
//                                             </div>
//                                         </div>
//                                         <button type="button" className="lfm-btn lfm-btn--ghost lfm-btn--sm" disabled={updatingMemberId === u.uid} onClick={() => toggleMember(u.uid, isMember)}
//                                             style={isMember ? { color: '#991b1b', borderColor: '#fecaca' } : { borderColor: 'var(--ch-accent)' }}>
//                                             {updatingMemberId === u.uid ? <Loader2 size={12} className="lfm-spin" /> : isMember ? <UserMinus size={12} /> : <UserPlus size={12} />}
//                                             {isMember ? 'Remove' : 'Add'}
//                                         </button>
//                                     </div>
//                                 );
//                             })}
//                             {memberList.length > 200 && <p style={{ textAlign: 'center', color: 'var(--ch-muted)', fontSize: '0.75rem' }}>Showing 200 of {memberList.length} — refine your search.</p>}
//                         </LoadGate>
//                     </div>
//                 </ModalShell>
//             )}

//             {/* ── FORWARD MODAL ── */}
//             {forwardingMsg && (
//                 <ModalShell
//                     title={<><Share2 size={16} /> Forward Message To…</>}
//                     onClose={() => setForwardingMsg(null)}
//                     width={420}
//                     footer={<button type="button" className="lfm-btn lfm-btn--ghost" onClick={() => setForwardingMsg(null)}>Cancel</button>}
//                 >
//                     <div className="lfm-section-hdr"><Hash size={13} /> Choose a channel</div>
//                     <div>
//                         {visibleChannels.map(c => (
//                             <button key={c.id} type="button" className="hub-list-btn" onClick={() => executeForward(c.id)}>
//                                 {c.isPrivate ? <Lock size={14} color="var(--ch-accent-deep)" /> : <Hash size={14} color="var(--ch-accent-deep)" />} {c.name}
//                             </button>
//                         ))}
//                     </div>
//                 </ModalShell>
//             )}

//             {/* ── SNIPPET MODAL ── */}
//             {showSnippetModal && (
//                 <ModalShell
//                     title={<><Terminal size={16} /> Share Code Snippet</>}
//                     onClose={() => setShowSnippetModal(false)}
//                     width={680}
//                     footer={
//                         <>
//                             <button type="button" className="lfm-btn lfm-btn--ghost" onClick={() => setShowSnippetModal(false)}>Cancel</button>
//                             <button type="submit" form="hub-snippet-form" className="lfm-btn lfm-btn--primary" disabled={isSending || !snippetCode.trim()}>
//                                 {isSending ? <><Loader2 size={13} className="lfm-spin" /> Sending…</> : <><Send size={13} /> Send Snippet</>}
//                             </button>
//                         </>
//                     }
//                 >
//                     <form id="hub-snippet-form" onSubmit={handleSendSnippet} noValidate style={{ display: 'flex', flexDirection: 'column', gap: '1rem' }}>
//                         <div className="lfm-grid">
//                             <div className="lfm-fg">
//                                 <label>Language</label>
//                                 <select className="lfm-input lfm-select mlab-hub-input" aria-label="Language" value={snippetLanguage} onChange={e => setSnippetLanguage(e.target.value)}>
//                                     {SNIPPET_LANGUAGES.map(l => <option key={l} value={l}>{l}</option>)}
//                                 </select>
//                             </div>
//                             <div className="lfm-fg">
//                                 <label>Comment (Optional)</label>
//                                 <input className="lfm-input mlab-hub-input" aria-label="Comment" value={snippetComment} onChange={e => setSnippetComment(e.target.value)} placeholder="Add a comment" maxLength={300} />
//                             </div>
//                             <div className="lfm-fg lfm-fg--full">
//                                 <label>Code *</label>
//                                 <textarea className="lfm-input mlab-snippet-code" aria-label="Code" value={snippetCode} onChange={e => setSnippetCode(e.target.value)} rows={12} placeholder="Paste your code here…" spellCheck={false} />
//                             </div>
//                         </div>
//                     </form>
//                 </ModalShell>
//             )}

//             {/* ── CODE VIEW MODAL ── */}
//             {activeCodeModal && (
//                 <ModalShell
//                     title={<><Code size={16} /> {activeCodeModal.language} · {activeCodeModal.lineCount} lines</>}
//                     onClose={closeCodeModal}
//                     width={920}
//                     height={740}
//                 >
//                     <div className="mlab-codeblock" style={{ flex: 1, overflow: 'auto', margin: 0 }}>
//                         <HighlightedCode code={activeCodeModal.code} language={activeCodeModal.language} showLineNumbers padding={14} />
//                     </div>
//                 </ModalShell>
//             )}

//             {/* ── ATTACHMENT PREVIEW MODAL ── */}
//             {previewFile && isSafeHttpUrl(previewFile.url) && (
//                 <ModalShell
//                     title={<><FileText size={16} /> {previewFile.name}</>}
//                     onClose={closePreview}
//                     width={920}
//                     height={740}
//                     footer={
//                         <>
//                             <button type="button" className="lfm-btn lfm-btn--ghost" onClick={closePreview}>Close</button>
//                             <a href={previewFile.url} target="_blank" rel="noopener noreferrer" download className="lfm-btn lfm-btn--primary" style={{ textDecoration: 'none' }}>
//                                 <Download size={13} /> Download
//                             </a>
//                         </>
//                     }
//                 >
//                     {previewFile.type?.startsWith('image/') ? (
//                         <img src={previewFile.url} alt={previewFile.name} style={{ maxWidth: '100%', maxHeight: '100%', display: 'block', margin: '0 auto', objectFit: 'contain' }} />
//                     ) : previewFile.type === 'application/pdf' ? (
//                         <iframe src={previewFile.url} title={previewFile.name} sandbox="allow-same-origin" style={{ width: '100%', flex: 1, minHeight: 480, border: '2px solid var(--mlab-border)' }} />
//                     ) : (
//                         <div className="hub-empty">
//                             <div className="hub-empty-icon"><FileText size={26} /></div>
//                             <strong>No preview available</strong>
//                             <span>{formatBytes(previewFile.size)} — download to open.</span>
//                         </div>
//                     )}
//                 </ModalShell>
//             )}
//         </div>
//     );

//     return isChatFullscreen && typeof document !== 'undefined'
//         ? createPortal(hubContent, document.body)
//         : hubContent;
// };

// export const CommunityHub: React.FC<CommunityHubProps> = props => (
//     <HubErrorBoundary>
//         <CommunityHubInner {...props} />
//     </HubErrorBoundary>
// );

// export default CommunityHub;


// // // src/components/views/ViewPortfolio/CommunityHub.tsx

// // import React, {
// //     useState, useEffect, useLayoutEffect, useRef, useMemo, useCallback, memo, lazy, Suspense
// // } from 'react';
// // import { createPortal } from 'react-dom';
// // import {
// //     collection, query, where, orderBy, limit, startAfter, onSnapshot, addDoc, serverTimestamp,
// //     doc, updateDoc, arrayUnion, arrayRemove, getDocs, getDoc, setDoc, documentId, deleteDoc,
// //     type QueryDocumentSnapshot
// // } from 'firebase/firestore';
// // import { ref, uploadBytesResumable, getDownloadURL } from 'firebase/storage';
// // import { getFunctions, httpsCallable } from 'firebase/functions';
// // import {
// //     Hash, Send, MessageSquare, Loader2, Bot, ShieldCheck, Plus, Lock, X,
// //     Paperclip, Bold, Italic, Strikethrough, List, ListOrdered, Quote, Link2, Smile, RemoveFormatting,
// //     Code, Terminal, Check, Users, Search,
// //     UserPlus, UserMinus, ChevronUp, ChevronDown, FileText, Image as ImageIcon,
// //     Download, AtSign, CornerUpLeft, Share2, Maximize2, Minimize2, RefreshCw, WifiOff,
// //     User as UserIcon, Layers, Mail, AlertCircle, SmilePlus, Trash2, ArrowDown
// // } from 'lucide-react';
// // import ReactMarkdown from 'react-markdown';
// // import { db, storage } from '../../lib/firebase';
// // import '../../components/admin/LearnerFormModal/LearnerFormModal.css';

// // /* ============================================================
// //    TYPES
// //    ============================================================ */

// // export interface CommunityHubProps {
// //     cohortId: string;
// //     user: { uid: string; fullName: string; role: string };
// //     cohorts?: Array<{ id: string; name: string }>;
// //     onCohortChange?: (cohortId: string) => void;
// // }

// // export interface AttachmentItem {
// //     name: string;
// //     url: string;
// //     size: number;
// //     type: string;
// // }

// // export interface LinkPreviewData {
// //     url: string;
// //     title: string;
// //     description?: string;
// //     image?: string;
// //     siteName?: string;
// //     favicon?: string;
// // }

// // interface ChatMessage {
// //     id: string;
// //     text: string;
// //     senderId: string;
// //     channelId: string;
// //     senderName: string;
// //     senderRole: string;
// //     createdAt: any;
// //     attachments?: AttachmentItem[];
// //     mentions?: string[];
// //     reactions?: Record<string, string[]>;
// //     replyTo?: { id: string; senderName: string; text: string } | null;
// //     forwardedFrom?: { channelName: string; originalSender: string };
// // }

// // interface UnreadStub {
// //     channelId: string;
// //     senderId: string;
// //     ms: number;
// // }

// // interface Channel {
// //     id: string;
// //     name: string;
// //     isPrivate: boolean;
// //     isDirect?: boolean;
// //     members: string[];
// //     createdBy: string;
// // }

// // interface Person {
// //     uid: string;
// //     fullName: string;
// //     role: string;
// //     photoURL?: string;
// //     bio?: string;
// //     email?: string;
// //     cohortName?: string;
// // }

// // type LoadStatus = 'loading' | 'ready' | 'error' | 'timeout';

// // /* ============================================================
// //    CONSTANTS
// //    ============================================================ */

// // const MAX_ATTACHMENT_SIZE_BYTES = 10 * 1024 * 1024;
// // const MAX_MESSAGE_LENGTH = 4000;
// // const MIN_SEND_INTERVAL_MS = 600;
// // const LOAD_TIMEOUT_MS = 15000;
// // const ROSTER_TTL_MS = 5 * 60 * 1000;
// // const PROFILE_TTL_MS = 10 * 60 * 1000;
// // const PRESENCE_HEARTBEAT_MS = 3 * 60 * 1000;
// // const PRESENCE_STALE_MS = 8 * 60 * 1000;
// // const PRESENCE_POLL_MS = 45 * 1000;
// // const DM_PAGE_SIZE = 100;
// // const PICKER_EMOJIS = ['👍', '❤️', '😂', '🎉', '🙌', '🔥', '👏', '✅', '💡', '🚀', '👀', '🤔', '💯', '🙏', '⚡', '📌'];
// // const STAFF_ROLES = ['admin', 'assistant_admin', 'facilitator', 'assistant_facilitator', 'assessor', 'moderator', 'mentor', 'staff', 'super_admin'];
// // const BLOCKED_EXTENSIONS = new Set(['exe', 'bat', 'cmd', 'msi', 'scr', 'com', 'vbs', 'ps1', 'jar', 'apk', 'dmg']);
// // const SNIPPET_LANGUAGES = ['html', 'css', 'javascript', 'typescript', 'tsx', 'jsx', 'json', 'python', 'java', 'kotlin', 'dart', 'sql', 'bash', 'text'];

// // const DEBUG = (() => {
// //     try { return typeof window !== 'undefined' && window.localStorage.getItem('mlab_debug') === '1'; }
// //     catch { return false; }
// // })();
// // const dlog = (...args: unknown[]) => { if (DEBUG) console.log('[CommunityHub]', ...args); };

// // /* ============================================================
// //    PRIVACY HELPERS
// //    ============================================================ */

// // const looksSensitive = (value?: string | null): boolean =>
// //     !!value && /\d{9,}/.test(String(value).replace(/[\s\-()]/g, ''));

// // const looksLikeGovId = (value?: string | null): boolean =>
// //     !!value && /^\d{10,}$/.test(String(value).replace(/[\s\-()+]/g, ''));

// // const pseudonymFor = (uid: string): string => {
// //     let h = 5381;
// //     for (let i = 0; i < uid.length; i++) h = ((h << 5) + h) ^ uid.charCodeAt(i);
// //     return `Learner ${(h >>> 0).toString(36).toUpperCase().padStart(4, '0').slice(-4)}`;
// // };

// // const safeName = (name: string | undefined | null, uid: string): string => {
// //     const clean = (name || '').trim();
// //     if (!clean || looksSensitive(clean)) return pseudonymFor(uid || 'unknown');
// //     return clean;
// // };

// // const redactDigits = (text: string): string => (text || '').replace(/\d{9,}/g, '•••');

// // const isSafeHttpUrl = (u?: string): boolean => !!u && /^https?:\/\//i.test(u);

// // /* ============================================================
// //    DATA LAYER (POPIA-compliant real-time & cached lookups)
// //    ============================================================ */

// // const collator = new Intl.Collator(undefined, { sensitivity: 'base' });

// // const withTimeout = <T,>(p: Promise<T>, ms: number): Promise<T> =>
// //     new Promise((resolve, reject) => {
// //         const t = setTimeout(() => reject(new Error('TIMEOUT')), ms);
// //         p.then(v => { clearTimeout(t); resolve(v); }, e => { clearTimeout(t); reject(e); });
// //     });

// // const profileName = (p: any): string =>
// //     p ? (p.displayName || p.fullName || p.name || (p.firstName ? `${p.firstName} ${p.lastName || ''}`.trim() : '')) : '';

// // interface CachedProfile {
// //     name: string;
// //     role: string;
// //     photoURL?: string;
// //     bio?: string;
// //     email?: string;
// //     at: number;
// // }
// // const profileCache = new Map<string, CachedProfile>();
// // const rosterCache = new Map<string, { members: Person[]; at: number }>();
// // const staffCache = new Map<string, { staff: Person[]; at: number }>();

// // const chunk = <T,>(arr: T[], size: number): T[][] => {
// //     const out: T[][] = [];
// //     for (let i = 0; i < arr.length; i += size) out.push(arr.slice(i, i + size));
// //     return out;
// // };

// // const getProfiles = async (ids: string[]): Promise<Map<string, CachedProfile>> => {
// //     const out = new Map<string, CachedProfile>();
// //     const missing: string[] = [];
// //     const now = Date.now();
// //     ids.forEach(id => {
// //         const c = profileCache.get(id);
// //         if (c && now - c.at < PROFILE_TTL_MS) out.set(id, c);
// //         else missing.push(id);
// //     });
// //     if (missing.length > 0) {
// //         const pubSnaps = await Promise.all(
// //             chunk(missing, 30).map(c =>
// //                 getDocs(query(collection(db, 'publicProfiles'), where(documentId(), 'in', c))).catch(() => null)
// //             )
// //         );
// //         const stillMissing = new Set(missing);
// //         pubSnaps.forEach(s => s?.docs.forEach(d => {
// //             const data = d.data();
// //             const rawPhoto = data.photoURL || data.avatarUrl || data.avatar || data.profileImage || '';
// //             const rawBio = data.bio || data.about || data.headline || '';
// //             const p: CachedProfile = {
// //                 name: profileName(data),
// //                 role: String(data.role || ''),
// //                 photoURL: isSafeHttpUrl(rawPhoto) ? rawPhoto : undefined,
// //                 bio: rawBio ? redactDigits(String(rawBio).trim()).slice(0, 280) : undefined,
// //                 at: now,
// //             };
// //             profileCache.set(d.id, p);
// //             out.set(d.id, p);
// //             stillMissing.delete(d.id);
// //         }));

// //         if (stillMissing.size > 0) {
// //             const userSnaps = await Promise.all(
// //                 chunk(Array.from(stillMissing), 30).map(c =>
// //                     getDocs(query(collection(db, 'users'), where(documentId(), 'in', c))).catch(() => null)
// //                 )
// //             );
// //             userSnaps.forEach(s => s?.docs.forEach(d => {
// //                 const data = d.data();
// //                 const rawPhoto = data.photoURL || data.avatarUrl || data.avatar || data.profileImage || '';
// //                 const rawBio = data.bio || data.about || data.headline || '';
// //                 const p: CachedProfile = {
// //                     name: profileName(data),
// //                     role: String(data.role || ''),
// //                     photoURL: isSafeHttpUrl(rawPhoto) ? rawPhoto : undefined,
// //                     bio: rawBio ? redactDigits(String(rawBio).trim()).slice(0, 280) : undefined,
// //                     email: data.email ? String(data.email).trim() : undefined,
// //                     at: now,
// //                 };
// //                 profileCache.set(d.id, p);
// //                 out.set(d.id, p);
// //             }));
// //         }
// //     }
// //     return out;
// // };

// // const timed = async <T,>(label: string, p: Promise<T>, ms: number): Promise<T> => {
// //     const t0 = performance.now();
// //     try {
// //         const v = await withTimeout(p, ms);
// //         dlog(`${label}: ${Math.round(performance.now() - t0)}ms`);
// //         return v;
// //     } catch (e: any) {
// //         console.warn(
// //             `[CommunityHub] ${label} ${e?.message === 'TIMEOUT' ? 'TIMED OUT' : 'FAILED'} after ${Math.round(performance.now() - t0)}ms`,
// //             e?.code || e?.message || ''
// //         );
// //         throw e;
// //     }
// // };

// // const loadStaff = async (cohortId: string): Promise<Person[]> => {
// //     const snap = await getDoc(doc(db, 'cohorts', cohortId));
// //     if (!snap.exists()) return [];
// //     const c = snap.data();
// //     const ids = Array.from(new Set([
// //         c.facilitatorId,
// //         c.supportFacilitatorId,
// //         c.assessorId,
// //         c.moderatorId,
// //     ].filter(Boolean))) as string[];
// //     if (ids.length === 0) return [];
// //     const profiles = await getProfiles(ids);
// //     const roleFor = (id: string) =>
// //         (id === c.facilitatorId || id === c.supportFacilitatorId)
// //             ? 'facilitator'
// //             : id === c.assessorId
// //                 ? 'assessor'
// //                 : 'moderator';
// //     return ids.map(id => {
// //         const p = profiles.get(id);
// //         return {
// //             uid: id,
// //             fullName: safeName(p?.name || 'Staff Member', id),
// //             role: p?.role || roleFor(id),
// //             photoURL: p?.photoURL,
// //             bio: p?.bio,
// //             email: p?.email,
// //         };
// //     });
// // };

// // /* ============================================================
// //    GENERAL HELPERS
// //    ============================================================ */

// // const formatBytes = (bytes: number): string => {
// //     if (!bytes) return '0 Bytes';
// //     const k = 1024;
// //     const sizes = ['Bytes', 'KB', 'MB', 'GB'];
// //     const i = Math.floor(Math.log(bytes) / Math.log(k));
// //     return parseFloat((bytes / Math.pow(k, i)).toFixed(1)) + ' ' + sizes[i];
// // };

// // const timeFmt = new Intl.DateTimeFormat(undefined, { hour: '2-digit', minute: '2-digit' });
// // const formatTime = (ms: number): string => timeFmt.format(new Date(ms));

// // const dayFmt = new Intl.DateTimeFormat(undefined, { weekday: 'long', day: 'numeric', month: 'long' });
// // const formatDayLabel = (ms: number): string => {
// //     const d = new Date(ms);
// //     const today = new Date();
// //     const yesterday = new Date();
// //     yesterday.setDate(today.getDate() - 1);
// //     if (d.toDateString() === today.toDateString()) return 'Today';
// //     if (d.toDateString() === yesterday.toDateString()) return 'Yesterday';
// //     return dayFmt.format(d);
// // };

// // const GROUP_WINDOW_MS = 5 * 60 * 1000;
// // const QUICK_REACTIONS = ['👍', '❤️', '😂'];

// // const joinNames = (names: string[]): string => {
// //     if (names.length <= 1) return names[0] || '';
// //     if (names.length <= 3) return `${names.slice(0, -1).join(', ')} and ${names[names.length - 1]}`;
// //     const rest = names.length - 3;
// //     return `${names.slice(0, 3).join(', ')} and ${rest} other${rest > 1 ? 's' : ''}`;
// // };

// // const extractUrls = (text: string): string[] => {
// //     if (!text || !text.includes('http')) return [];
// //     const stripped = text.replace(/```[\s\S]*?```/g, '').replace(/`[^`]*?`/g, '');
// //     const matches = stripped.match(/(https?:\/\/[^\s]+)/g);
// //     if (!matches) return [];
// //     return Array.from(new Set(matches.map(url => url.replace(/[.,;:!?)]+$/, ''))));
// // };

// // const isLinkOnlyMessage = (text: string, urls: string[]): boolean => {
// //     if (!text || urls.length === 0) return false;
// //     let remainder = text.trim();
// //     urls.forEach(u => {
// //         remainder = remainder.split(u).join('');
// //     });
// //     return remainder.replace(/[\s,;|]+/g, '').length === 0;
// // };

// // const formatShortUrlLabel = (rawUrl: string, maxLen = 46): string => {
// //     if (rawUrl.length <= maxLen) return rawUrl;
// //     try {
// //         const u = new URL(rawUrl);
// //         const clean = `${u.hostname.replace(/^www\./, '')}${u.pathname === '/' ? '' : u.pathname}`;
// //         return clean.length > maxLen ? `${clean.slice(0, maxLen - 1)}…` : `${clean}…`;
// //     } catch {
// //         return `${rawUrl.slice(0, maxLen - 1)}…`;
// //     }
// // };

// // const linkPreviewCache = new Map<string, LinkPreviewData | null>();
// // const linkPreviewInflight = new Map<string, Promise<LinkPreviewData | null>>();

// // const buildFallbackPreview = (rawUrl: string): LinkPreviewData | null => {
// //     if (!isSafeHttpUrl(rawUrl)) return null;
// //     try {
// //         const u = new URL(rawUrl);
// //         const host = u.hostname.replace(/^www\./, '');
// //         const favicon = `https://www.google.com/s2/favicons?domain=${encodeURIComponent(host)}&sz=128`;

// //         const ytMatch =
// //             u.hostname.includes('youtube.com')
// //                 ? u.searchParams.get('v')
// //                 : u.hostname === 'youtu.be'
// //                     ? u.pathname.slice(1).split('/')[0]
// //                     : null;
// //         if (ytMatch) {
// //             return {
// //                 url: rawUrl,
// //                 title: 'YouTube Video',
// //                 description: rawUrl,
// //                 image: `https://img.youtube.com/vi/${ytMatch}/hqdefault.jpg`,
// //                 siteName: 'YouTube',
// //                 favicon,
// //             };
// //         }

// //         const pathLabel = u.pathname && u.pathname !== '/' ? decodeURIComponent(u.pathname) : '';
// //         return {
// //             url: rawUrl,
// //             title: pathLabel ? `${host}${pathLabel}` : host,
// //             siteName: host,
// //             favicon,
// //         };
// //     } catch {
// //         return null;
// //     }
// // };

// // const fetchLinkPreview = async (rawUrl: string): Promise<LinkPreviewData | null> => {
// //     if (!isSafeHttpUrl(rawUrl)) return null;
// //     if (linkPreviewCache.has(rawUrl)) return linkPreviewCache.get(rawUrl) ?? null;
// //     if (linkPreviewInflight.has(rawUrl)) return linkPreviewInflight.get(rawUrl)!;

// //     const task = (async (): Promise<LinkPreviewData | null> => {
// //         const fallback = buildFallbackPreview(rawUrl);
// //         try {
// //             const res = await withTimeout(
// //                 fetch(`https://api.microlink.io/?url=${encodeURIComponent(rawUrl)}`),
// //                 6500
// //             );
// //             if (!res.ok) {
// //                 linkPreviewCache.set(rawUrl, fallback);
// //                 return fallback;
// //             }
// //             const json = await res.json();
// //             const d = json?.data;
// //             if (!d || (!d.title && !d.description && !d.image?.url)) {
// //                 linkPreviewCache.set(rawUrl, fallback);
// //                 return fallback;
// //             }
// //             const imgUrl = isSafeHttpUrl(d.image?.url) ? d.image.url : fallback?.image;
// //             const logoUrl = isSafeHttpUrl(d.logo?.url) ? d.logo.url : fallback?.favicon;
// //             const preview: LinkPreviewData = {
// //                 url: rawUrl,
// //                 title: String(d.title || fallback?.title || rawUrl).slice(0, 140),
// //                 description: d.description ? String(d.description).slice(0, 220) : undefined,
// //                 image: imgUrl,
// //                 siteName: String(d.publisher || fallback?.siteName || '').slice(0, 60),
// //                 favicon: logoUrl,
// //             };
// //             linkPreviewCache.set(rawUrl, preview);
// //             return preview;
// //         } catch {
// //             linkPreviewCache.set(rawUrl, fallback);
// //             return fallback;
// //         } finally {
// //             linkPreviewInflight.delete(rawUrl);
// //         }
// //     })();

// //     linkPreviewInflight.set(rawUrl, task);
// //     return task;
// // };

// // const toMs = (createdAt: any): number => {
// //     if (!createdAt) return Date.now();
// //     if (typeof createdAt.toMillis === 'function') return createdAt.toMillis();
// //     if (createdAt.seconds) return createdAt.seconds * 1000;
// //     const parsed = new Date(createdAt).getTime();
// //     return isNaN(parsed) ? 0 : parsed;
// // };
// // const getMsgTimeMs = (msg: ChatMessage): number => toMs(msg.createdAt);

// // const formatChatText = (text: string, knownNames: string[] = []): string => {
// //     if (!text) return '';
// //     const parts = text.split(/(```[\s\S]*?```)/g);
// //     return parts.map(part => {
// //         if (part.startsWith('```')) return part;
// //         let formatted = part.replace(/\n/g, '  \n');
// //         knownNames.forEach(name => {
// //             const n = name.trim();
// //             if (!n) return;
// //             const escaped = n.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
// //             formatted = formatted.replace(new RegExp(`@${escaped}(?![\\w])`, 'g'), `[@${n}](#mention)`);
// //         });
// //         return formatted;
// //     }).join('');
// // };

// // const initials = (name: string): string =>
// //     name.split(/\s+/).filter(Boolean).slice(0, 2).map(s => s[0]?.toUpperCase() || '').join('') || '?';

// // const sanitizeFileName = (name: string): string => name.replace(/[^\w.\-]+/g, '_').slice(-120);

// // const sameSet = (a: Set<string>, b: Set<string>): boolean => {
// //     if (a.size !== b.size) return false;
// //     for (const v of a) if (!b.has(v)) return false;
// //     return true;
// // };

// // const serializePre = (el: HTMLElement): string => {
// //     let out = '';
// //     el.childNodes.forEach(n => {
// //         if (n.nodeType === Node.TEXT_NODE) {
// //             out += (n.textContent || '').replace(/\u00A0/g, ' ');
// //         } else if (n.nodeType === Node.ELEMENT_NODE) {
// //             const c = n as HTMLElement;
// //             if (c.tagName === 'BR') out += '\n';
// //             else if (c.tagName === 'DIV' || c.tagName === 'P') out += serializePre(c) + '\n';
// //             else out += (c.textContent || '').replace(/\u00A0/g, ' ');
// //         }
// //     });
// //     return out.replace(/\n+$/, '');
// // };

// // const htmlToMarkdown = (root: HTMLElement): string => {
// //     const walk = (node: Node): string => {
// //         if (node.nodeType === Node.TEXT_NODE) return (node.textContent || '').replace(/\u00A0/g, ' ');
// //         if (node.nodeType !== Node.ELEMENT_NODE) return '';
// //         const el = node as HTMLElement;
// //         const tag = el.tagName.toLowerCase();

// //         if (tag === 'ul') {
// //             const items = Array.from(el.children)
// //                 .filter(c => c.tagName.toLowerCase() === 'li')
// //                 .map(li => `- ${Array.from(li.childNodes).map(walk).join('').trim()}`);
// //             return '\n' + items.join('\n') + '\n';
// //         }
// //         if (tag === 'ol') {
// //             const items = Array.from(el.children)
// //                 .filter(c => c.tagName.toLowerCase() === 'li')
// //                 .map((li, idx) => `${idx + 1}. ${Array.from(li.childNodes).map(walk).join('').trim()}`);
// //             return '\n' + items.join('\n') + '\n';
// //         }
// //         if (tag === 'blockquote') {
// //             const lines = Array.from(el.childNodes).map(walk).join('').trim().split('\n');
// //             return '\n' + lines.map(l => `> ${l}`).join('\n') + '\n';
// //         }
// //         if (tag === 'a') {
// //             const href = el.getAttribute('href') || '';
// //             const label = Array.from(el.childNodes).map(walk).join('').trim() || href;
// //             return isSafeHttpUrl(href) ? `[${label}](${href})` : label;
// //         }

// //         const inner = Array.from(el.childNodes).map(walk).join('');
// //         if (tag === 'br') return '\n';
// //         if (tag === 'strong' || tag === 'b') return inner.trim() ? `**${inner}**` : inner;
// //         if (tag === 'em' || tag === 'i') return inner.trim() ? `*${inner}*` : inner;
// //         if (tag === 's' || tag === 'strike' || tag === 'del') return inner.trim() ? `~~${inner}~~` : inner;
// //         if (tag === 'code') return inner.trim() ? `\`${inner}\`` : inner;
// //         if (tag === 'pre') return '\n```\n' + serializePre(el) + '\n```\n';
// //         if (tag === 'div' || tag === 'p') return inner + '\n';
// //         return inner;
// //     };
// //     return Array.from(root.childNodes).map(walk).join('').replace(/\n{3,}/g, '\n\n').trim();
// // };

// // /* ============================================================
// //    URL STATE
// //    ============================================================ */

// // interface HubUrlState { cohort: string; channel: string; dm: string; q: string }

// // const readHubUrlState = (): HubUrlState => {
// //     const empty: HubUrlState = { cohort: '', channel: '', dm: '', q: '' };
// //     if (typeof window === 'undefined') return empty;
// //     try {
// //         const sp = new URLSearchParams(window.location.search);
// //         return {
// //             cohort: sp.get('cohort')?.trim() || '',
// //             channel: sp.get('channel')?.trim() || '',
// //             dm: sp.get('dm')?.trim() || '',
// //             q: sp.get('q')?.trim().slice(0, 60) || '',
// //         };
// //     } catch { return empty; }
// // };

// // const writeHubUrlParams = (patch: Partial<HubUrlState>): void => {
// //     if (typeof window === 'undefined') return;
// //     try {
// //         const url = new URL(window.location.href);
// //         (Object.keys(patch) as Array<keyof HubUrlState>).forEach(key => {
// //             const value = (patch[key] || '').trim();
// //             if (value) url.searchParams.set(key, value);
// //             else url.searchParams.delete(key);
// //         });
// //         window.history.replaceState(null, '', url.toString());
// //     } catch { /* ignore */ }
// // };

// // /* ============================================================
// //    STYLES
// //    ============================================================ */

// // const HubStyles: React.FC = memo(() => (
// //     <style>{`
// //         @keyframes mlab-skeleton-shimmer { 0% { background-position: 200% 0; } 100% { background-position: -200% 0; } }
// //         .mlab-skeleton { background: linear-gradient(90deg, var(--mlab-border) 0%, var(--mlab-bg) 50%, var(--mlab-border) 100%); background-size: 200% 100%; animation: mlab-skeleton-shimmer 1.4s ease-in-out infinite; border-radius: 0; }
// //         @keyframes mlab-fade-in { from { opacity: 0; transform: translateY(2px); } to { opacity: 1; transform: translateY(0); } }
// //         .mlab-fade-in { animation: mlab-fade-in 0.2s ease-out; }
// //         @media (prefers-reduced-motion: reduce) { .mlab-skeleton, .mlab-fade-in, .lfm-spin { animation: none !important; } }

// //         .mlab-hub-input { background-color: var(--mlab-white) !important; color: var(--mlab-blue) !important; }
// //         .mlab-hub-input::placeholder { color: var(--mlab-grey-lt) !important; opacity: 1; }
// //         .mlab-snippet-code { background-color: #0d1117 !important; color: #e6edf3 !important; font-family: Consolas, Monaco, monospace; resize: vertical; }
// //         .mlab-snippet-code::placeholder { color: #8b949e !important; opacity: 1; }
// //         .mlab-hub-root button:focus-visible, .mlab-hub-root select:focus-visible, .mlab-hub-root [contenteditable="true"]:focus-visible { outline: 2px solid var(--mlab-green); outline-offset: 1px; }
// //         .mlab-hub-root .lfm-btn { gap: 0.4rem; }

// //         .lfm-btn--green { background: var(--mlab-green); color: var(--mlab-blue); }
// //         .lfm-btn--green:hover:not(:disabled) { background: var(--mlab-green-dark); }
// //         .lfm-btn--sm { padding: 0.4rem 0.8rem; font-size: 0.66rem; }
// //         .lfm-btn--block { width: 100%; justify-content: center; }

// //         .hub-bar { padding: 0.6rem 1.1rem; min-height: 50px; gap: 0.75rem; }
// //         .hub-bar .lfm-header__title { font-size: 0.85rem; min-width: 0; }
// //         .hub-bar-actions { display: flex; align-items: center; gap: 0.5rem; flex-wrap: wrap; justify-content: flex-end; }

// //         .hub-chip { display: inline-flex; align-items: center; justify-content: center; gap: 6px; font-family: var(--font-heading); font-size: 0.68rem; font-weight: 700; letter-spacing: 0.1em; text-transform: uppercase; padding: 6px 10px; border: 1px solid rgba(255,255,255,0.25); background: rgba(255,255,255,0.08); color: var(--mlab-white); }
// //         .hub-chip svg { color: var(--mlab-green); }
// //         .hub-chip--green { color: var(--mlab-green); }
// //         .hub-cohort { display: inline-flex; align-items: center; gap: 8px; background: var(--mlab-white); border: 2px solid var(--mlab-blue); padding: 0 0 0 10px; font-family: var(--font-heading); font-size: 0.64rem; font-weight: 700; letter-spacing: 0.12em; text-transform: uppercase; color: var(--mlab-grey); margin: 0; }
// //         .hub-cohort select { border: none; border-radius: 0; font-family: var(--font-heading); font-weight: 700; font-size: 0.78rem; letter-spacing: 0.04em; color: var(--mlab-blue); padding: 0.4rem 1.8rem 0.4rem 0.25rem; cursor: pointer; max-width: 260px; appearance: none; outline: none; }

// //         .hub-nav-item { width: 100%; display: flex; align-items: center; gap: 0.5rem; padding: 0.5rem 0.6rem; margin-bottom: 2px; border: none; border-left: 4px solid transparent; background: transparent; color: var(--mlab-blue); font-family: var(--font-body); font-size: 0.82rem; cursor: pointer; text-align: left; border-radius: 0; transition: background 0.15s; }
// //         .hub-nav-item:hover { background: var(--mlab-light-blue); }
// //         .hub-nav-item.unread { font-weight: 700; }
// //         .hub-nav-item.active { background: var(--mlab-blue); color: var(--mlab-white); border-left-color: var(--mlab-green); font-weight: 700; }
// //         .hub-nav-item.active svg { color: var(--mlab-green); }
// //         .hub-nav-label { flex: 1; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
// //         .hub-dm-row { padding: 0.3rem 0.6rem; cursor: default; }
// //         .hub-dm-main { flex: 1; min-width: 0; display: flex; align-items: center; gap: 8px; background: none; border: none; padding: 0; cursor: pointer; color: inherit; text-align: left; font: inherit; }
// //         .hub-dm-info { background: none; border: none; padding: 3px; cursor: pointer; color: var(--mlab-grey); display: flex; flex-shrink: 0; }
// //         .hub-nav-item.active .hub-dm-info { color: rgba(255,255,255,0.75); }
// //         .hub-badge { background: var(--mlab-red); color: #fff; font-family: var(--font-heading); font-size: 0.6rem; font-weight: 700; letter-spacing: 0.04em; padding: 1px 6px; border-radius: 0; }
// //         .hub-add-btn { background: var(--mlab-green); border: none; padding: 2px 5px; cursor: pointer; color: var(--mlab-blue); display: flex; border-radius: 0; }
// //         .hub-add-btn:hover { background: var(--mlab-green-dark); }
// //         .hub-search { position: relative; margin-bottom: 0.6rem; }
// //         .hub-search svg { position: absolute; left: 8px; top: 50%; transform: translateY(-50%); color: var(--mlab-grey); pointer-events: none; }
// //         .hub-search input { padding-left: 26px; font-size: 0.78rem; }

// //         .hub-avatar { position: relative; display: flex; align-items: center; justify-content: center; flex-shrink: 0; overflow: hidden; border-radius: 0; background: var(--mlab-light-blue); color: var(--mlab-blue); border: 1px solid var(--mlab-blue); font-family: var(--font-heading); font-weight: 700; letter-spacing: 0.06em; padding: 0; }
// //         .hub-avatar--own { background: var(--mlab-blue); color: var(--mlab-green); }
// //         .hub-avatar img { width: 100%; height: 100%; object-fit: cover; }
// //         .hub-presence { position: absolute; right: 0; bottom: 0; width: 7px; height: 7px; border: 1px solid var(--mlab-white); background: var(--mlab-grey-lt); }
// //         .hub-presence.on { background: var(--mlab-green); }
// //         .hub-nav-item.active .hub-avatar { background: rgba(255,255,255,0.12); color: var(--mlab-green); border-color: var(--mlab-green); }

// //         .hub-tag { display: inline-flex; align-items: center; gap: 3px; padding: 2px 6px; border-radius: 4px; font-family: var(--font-heading); font-size: 0.6rem; font-weight: 700; letter-spacing: 0.08em; text-transform: uppercase; border: 1px solid var(--mlab-border); background: var(--mlab-bg); color: var(--mlab-grey); }
// //         .hub-tag--facilitator { background: #eff6ff; color: #1d4ed8; border-color: #93c5fd; }
// //         .hub-tag--assessor { background: #fef2f2; color: #b91c1c; border-color: #fca5a5; }
// //         .hub-tag--moderator { background: #f0fdf4; color: #15803d; border-color: #86efac; }
// //         .hub-tag--admin { background: var(--mlab-light-blue); color: var(--mlab-blue); border-color: var(--mlab-blue); }

// //         /* QCTO Pen Role Rings & Row Accents */
// //         .hub-avatar--facilitator { border: 2px solid #1d4ed8 !important; background: #eff6ff !important; color: #1d4ed8 !important; }
// //         .hub-avatar--assessor { border: 2px solid #dc2626 !important; background: #fef2f2 !important; color: #b91c1c !important; }
// //         .hub-avatar--moderator { border: 2px solid #15803d !important; background: #f0fdf4 !important; color: #15803d !important; }

// //         .hub-dm-row--facilitator {  background: rgba(239, 246, 255, 0.55); }
// //         .hub-dm-row--assessor {  background: rgba(254, 242, 242, 0.55); }
// //         .hub-dm-row--moderator {  background: rgba(240, 253, 244, 0.55); }
// //         .hub-dm-row.active { border-left-color: var(--mlab-green) !important; background: var(--mlab-blue) !important; }

// //         .hub-role-pill { font-family: var(--font-heading); font-size: 0.56rem; font-weight: 700; letter-spacing: 0.08em; text-transform: uppercase; padding: 1px 5px; border-radius: 4px; flex-shrink: 0; }
// //         .hub-role-pill--facilitator { background: #dbeafe; color: #1d4ed8; border: 1px solid #93c5fd; }
// //         .hub-role-pill--assessor { background: #fee2e2; color: #b91c1c; border: 1px solid #fca5a5; }
// //         .hub-role-pill--moderator { background: #dcfce7; color: #15803d; border: 1px solid #86efac; }
// //         .hub-nav-item.active .hub-role-pill { background: rgba(255,255,255,0.16); color: var(--mlab-white); border-color: rgba(255,255,255,0.3); }

// //         .hub-sub-divider { font-family: var(--font-heading); font-size: 0.58rem; font-weight: 700; letter-spacing: 0.12em; text-transform: uppercase; color: var(--mlab-grey); padding: 6px 6px 3px; margin-top: 4px; }

// //         /* Chat Bubble Pen Accents for Staff Messages */
// //         .hub-bubble--facilitator { box-shadow: inset 3px 0 0 #1d4ed8, 0 1px 2px rgba(5,46,58,0.05) !important; }
// //         .hub-bubble--assessor { box-shadow: inset 3px 0 0 #dc2626, 0 1px 2px rgba(5,46,58,0.05) !important; }
// //         .hub-bubble--moderator { box-shadow: inset 3px 0 0 #15803d, 0 1px 2px rgba(5,46,58,0.05) !important; }

// //         .hub-msg-row { display: flex; gap: 14px; align-items: flex-end; padding: 6px 0; position: relative; }
// //         .hub-msg-row--own { flex-direction: row-reverse; }
// //         .hub-msg-col { display: flex; flex-direction: column; gap: 4px; max-width: 82%; min-width: 0; align-items: flex-start; }
// //         .hub-msg-row--own .hub-msg-col { align-items: flex-end; }
// //         .hub-msg-head { display: flex; gap: 8px; align-items: center; }
// //         .hub-msg-row--own .hub-msg-head { flex-direction: row-reverse; }
// //         .hub-name-btn { background: none; border: none; padding: 0; cursor: pointer; font-family: var(--font-heading); font-size: 0.76rem; font-weight: 600; letter-spacing: 0.08em; text-transform: uppercase; color: var(--mlab-blue); }
// //         .hub-name-btn:hover { text-decoration: underline; }
// //         .hub-time { font-size: 0.65rem; color: var(--mlab-grey-lt); }
// //         .hub-bubble { position: relative; background: var(--mlab-bg); border: 1px solid var(--mlab-border); border-left: 4px solid var(--mlab-blue); padding: 8px 12px; font-size: 0.85rem; color: var(--mlab-blue); max-width: 100%; overflow-wrap: anywhere; }
// //         .hub-bubble--own { background: var(--mlab-light-blue); border-left: 1px solid var(--mlab-border); border-right: 4px solid var(--mlab-green); }
// //         .hub-meta { font-size: 0.68rem; color: var(--mlab-grey); margin-bottom: 4px; display: flex; align-items: center; gap: 4px; }
// //         .hub-quote { border-left: 3px solid var(--mlab-green); background: var(--mlab-green-bg); padding: 4px 8px; margin-bottom: 6px; font-size: 0.72rem; color: var(--mlab-grey); }
// //         .hub-quote strong { color: var(--mlab-blue); }
// //         .hub-chip-link { display: flex; align-items: center; gap: 6px; font-size: 0.72rem; color: var(--mlab-blue); background: var(--mlab-white); border: 1px solid var(--mlab-border); border-left: 3px solid var(--mlab-green); padding: 4px 8px; text-decoration: none; overflow: hidden; white-space: nowrap; text-overflow: ellipsis; }
// //         .hub-chip-link:hover { background: var(--mlab-light-blue); }

// //         .hub-unfurl { display: flex; align-items: stretch; justify-content: space-between; gap: 12px; background: var(--mlab-white); border: 1px solid var(--mlab-border); border-left: 4px solid var(--mlab-green); border-radius: 8px; padding: 8px 12px; margin-top: 6px; max-width: 460px; box-shadow: 0 1px 3px rgba(5,46,58,0.06); animation: hub-pop-sm 0.18s cubic-bezier(.2,.8,.2,1) both; }
// //         .hub-unfurl-body { flex: 1; min-width: 0; display: flex; flex-direction: column; gap: 3px; }
// //         .hub-unfurl-site { display: flex; align-items: center; gap: 6px; font-family: var(--font-heading); font-size: 0.65rem; font-weight: 700; letter-spacing: 0.08em; text-transform: uppercase; color: var(--mlab-grey); }
// //         .hub-unfurl-dismiss { margin-left: auto; background: none; border: none; color: var(--mlab-grey); cursor: pointer; padding: 2px; display: flex; border-radius: 4px; }
// //         .hub-unfurl-dismiss:hover { background: var(--mlab-light-blue); color: var(--mlab-blue); }
// //         .hub-unfurl-title { font-size: 0.83rem; font-weight: 700; color: #0369a1 !important; text-decoration: none; overflow: hidden; text-overflow: ellipsis; display: -webkit-box; -webkit-line-clamp: 2; -webkit-box-orient: vertical; }
// //         .hub-unfurl-title:hover { text-decoration: underline; }
// //         .hub-unfurl-desc { margin: 0; font-size: 0.76rem; line-height: 1.4; color: var(--mlab-grey) !important; overflow: hidden; text-overflow: ellipsis; display: -webkit-box; -webkit-line-clamp: 2; -webkit-box-orient: vertical; }
// //         .hub-unfurl-media { margin-top: 6px; display: block; border-radius: 6px; overflow: hidden; border: 1px solid var(--mlab-border); max-height: 190px; }
// //         .hub-unfurl-media img { width: 100%; height: 100%; max-height: 190px; object-fit: cover; display: block; }
// //         .hub-unfurl-thumb { width: 72px; height: 56px; flex-shrink: 0; border-radius: 6px; overflow: hidden; border: 1px solid var(--mlab-border); align-self: center; }
// //         .hub-unfurl-thumb img { width: 100%; height: 100%; object-fit: cover; display: block; }
// //         .hub-unfurl-logo { width: 52px; height: 52px; flex-shrink: 0; border-radius: 8px; border: 1px solid var(--mlab-border); background: var(--mlab-bg); display: flex; align-items: center; justify-content: center; padding: 8px; align-self: center; transition: transform 0.15s, border-color 0.15s; }
// //         .hub-unfurl-logo:hover { transform: scale(1.04); border-color: var(--mlab-green); }
// //         .hub-unfurl-logo img { width: 100%; height: 100%; object-fit: contain; display: block; }
// //         .hub-file { display: flex; align-items: center; gap: 8px; background: var(--mlab-white); border: 1px solid var(--mlab-border); border-left: 3px solid var(--mlab-green); padding: 6px 10px; font-size: 0.75rem; color: var(--mlab-blue); }
// //         .hub-file button { background: none; border: none; cursor: pointer; color: var(--mlab-blue); font-weight: 700; text-align: left; padding: 0; font-family: var(--font-body); }
// //         .hub-file a { color: var(--mlab-blue); display: flex; }
// //         .hub-file-size { color: var(--mlab-grey-lt); }
// //         .hub-hover-bar { position: absolute; top: -16px; display: flex; gap: 2px; background: var(--mlab-white); border: 2px solid var(--mlab-blue); padding: 2px; z-index: 5; }
// //         .hub-hover-bar button { background: none; border: none; cursor: pointer; color: var(--mlab-blue); padding: 2px 4px; font-size: 0.9rem; display: flex; align-items: center; }
// //         .hub-hover-bar button:hover { background: var(--mlab-light-blue); }
// //         .hub-reaction { background: var(--mlab-white); color: var(--mlab-blue); border: 1px solid var(--mlab-border); padding: 1px 8px; font-size: 0.72rem; cursor: pointer; border-radius: 0; }
// //         .hub-reaction.mine { background: var(--mlab-green-bg); border-color: var(--mlab-green); }
// //         .hub-divider-new { display: flex; align-items: center; gap: 10px; margin: 10px 0; color: var(--mlab-red); font-family: var(--font-heading); font-size: 0.66rem; font-weight: 700; letter-spacing: 0.16em; }
// //         .hub-divider-new::before, .hub-divider-new::after { content: ""; flex: 1; height: 2px; background: var(--mlab-red); opacity: 0.35; }
// //         .hub-float-btn { position: absolute; left: 50%; transform: translateX(-50%); z-index: 6; background: var(--mlab-blue); color: var(--mlab-white); border: 1px solid var(--mlab-green); padding: 4px 12px; font-family: var(--font-heading); font-size: 0.66rem; font-weight: 700; letter-spacing: 0.1em; text-transform: uppercase; cursor: pointer; display: flex; align-items: center; gap: 4px; border-radius: 0; }
// //         .hub-float-btn svg { color: var(--mlab-green); }
// //         .hub-empty { height: 100%; display: flex; flex-direction: column; align-items: center; justify-content: center; text-align: center; color: var(--mlab-grey); gap: 0.5rem; }
// //         .hub-empty-icon { width: 60px; height: 60px; background: var(--mlab-light-blue); border: 2px solid var(--mlab-blue); border-bottom: 4px solid var(--mlab-green); display: flex; align-items: center; justify-content: center; color: var(--mlab-blue); }
// //         .hub-empty strong { font-family: var(--font-heading); letter-spacing: 0.08em; text-transform: uppercase; font-size: 0.95rem; color: var(--mlab-blue); }
// //         .hub-empty span { font-size: 0.8rem; }

// //         .hub-composer { border-top: 2px solid var(--mlab-border); padding: 0.9rem 1.25rem; background: var(--mlab-bg); position: relative; flex-shrink: 0; }
// //         .hub-editor-frame { border: 2px solid var(--mlab-blue); background: var(--mlab-white); position: relative; }
// //         .hub-toolbar { display: flex; align-items: center; flex-wrap: wrap; gap: 2px; padding: 4px 8px; background: var(--mlab-bg); border-bottom: 1px solid var(--mlab-border); }
// //         .hub-toolbar-sep { width: 1px; height: 16px; background: var(--mlab-border); margin: 0 4px; }
// //         .hub-tool { background: none; border: none; padding: 4px 6px; cursor: pointer; color: var(--mlab-blue); display: inline-flex; align-items: center; border-radius: 0; transition: background 0.15s; }
// //         .hub-tool:hover:not(:disabled) { background: var(--mlab-light-blue); }
// //         .hub-tool.active { background: var(--mlab-blue); color: var(--mlab-green); }
// //         .hub-tool:disabled { opacity: 0.4; cursor: not-allowed; }
// //         .hub-editor-row { display: flex; align-items: flex-end; gap: 8px; padding: 8px 10px; }
// //         .hub-hint { text-align: right; font-size: 0.65rem; color: var(--mlab-grey); margin-top: 6px; }
// //         .hub-popover { background: var(--mlab-white); border: 2px solid var(--mlab-blue); box-shadow: 0 6px 20px rgba(5,46,58,0.18); z-index: 30; }
// //         .hub-popover-item { width: 100%; display: flex; align-items: center; gap: 8px; padding: 8px 12px; border: none; background: var(--mlab-white); color: var(--mlab-blue); cursor: pointer; text-align: left; font-size: 0.82rem; font-family: var(--font-body); border-left: 4px solid transparent; }
// //         .hub-popover-item.active, .hub-popover-item:hover { background: var(--mlab-light-blue); border-left-color: var(--mlab-green); }
// //         .hub-emoji-btn { background: none; border: none; cursor: pointer; font-size: 1.05rem; padding: 3px 5px; }
// //         .hub-emoji-btn:hover { background: var(--mlab-light-blue); }

// //         .hub-member-row { display: flex; justify-content: space-between; align-items: center; gap: 0.75rem; padding: 0.6rem 0.85rem; background: var(--mlab-bg); border: 1px solid var(--mlab-border); border-left: 4px solid var(--mlab-green); margin-bottom: 8px; }
// //         .hub-member-name { font-size: 0.85rem; font-weight: 700; color: var(--mlab-blue); }
// //         .hub-member-role { font-family: var(--font-heading); font-size: 0.62rem; letter-spacing: 0.1em; text-transform: uppercase; color: var(--mlab-grey); }
// //         .hub-list-btn { width: 100%; display: flex; align-items: center; gap: 8px; padding: 0.65rem 0.85rem; border: 1px solid var(--mlab-border); border-left: 4px solid var(--mlab-green); background: var(--mlab-bg); color: var(--mlab-blue); font-weight: 700; cursor: pointer; margin-bottom: 6px; font-size: 0.85rem; text-align: left; border-radius: 0; }
// //         .hub-list-btn:hover { background: var(--mlab-light-blue); }
// //         .hub-pick-panel { max-height: 220px; overflow-y: auto; border: 1px solid var(--mlab-border); background: var(--mlab-bg); padding: 0.5rem; }

// //         .hub-drawer { width: 300px; flex-shrink: 0; border-left: 2px solid var(--mlab-blue); background: var(--mlab-white); display: flex; flex-direction: column; min-height: 0; overflow: hidden; }
// //         .hub-drawer-body { flex: 1; overflow-y: auto; padding: 1.25rem; display: flex; flex-direction: column; gap: 1.1rem; }
// //         .hub-drawer-label { font-family: var(--font-heading); font-size: 0.64rem; font-weight: 600; letter-spacing: 0.12em; text-transform: uppercase; color: var(--mlab-grey); }

// //         .mlab-md, .mlab-md p, .mlab-md li, .mlab-md ul, .mlab-md ol,
// //         .mlab-md h1, .mlab-md h2, .mlab-md h3, .mlab-md h4, .mlab-md h5, .mlab-md h6,
// //         .mlab-md blockquote, .mlab-md strong, .mlab-md em, .mlab-md del, .mlab-md td, .mlab-md th { color: var(--mlab-blue) !important; }
// //         .mlab-md ul, .mlab-md ol { padding-left: 22px !important; margin: 4px 0 !important; }
// //         .mlab-md blockquote { border-left: 3px solid var(--mlab-green) !important; background: var(--mlab-green-bg) !important; color: var(--mlab-grey) !important; margin: 4px 0 !important; padding: 2px 10px !important; }
// //         .mlab-md code { background: var(--mlab-light-blue) !important; color: var(--mlab-blue) !important; padding: 1px 5px !important; border-radius: 0 !important; }
// //         .mlab-md a { color: #0369a1 !important; }
// //         .mlab-md hr { border: none !important; border-top: 1px solid var(--mlab-border) !important; }
// //         .mlab-md table { border-collapse: collapse !important; margin: 6px 0 !important; }
// //         .mlab-md th, .mlab-md td { border: 1px solid var(--mlab-border) !important; padding: 4px 8px !important; }
// //         .mlab-md th { background: var(--mlab-light-blue) !important; }
// //         .mlab-md img { max-width: 100% !important; height: auto !important; }
// //         .hub-mention { background: var(--mlab-light-blue); color: var(--mlab-blue); border-bottom: 2px solid var(--mlab-green); padding: 0 4px; font-weight: 700; }

// //         .mlab-codeblock { background: #0d1117 !important; border: 1px solid #30363d; border-left: 4px solid var(--mlab-green); margin: 8px 0; width: 100%; text-align: left; overflow: hidden; border-radius: 0; }
// //         .mlab-codeblock pre, .mlab-codeblock code { background: #0d1117 !important; color: #c9d1d9 !important; }
// //         .mlab-cb-bar { background: #161b22 !important; color: #8b949e !important; display: flex; justify-content: space-between; align-items: center; padding: 6px 12px; font-family: var(--font-heading); font-size: 0.66rem; letter-spacing: 0.1em; text-transform: uppercase; }
// //         .mlab-cb-bar--top { border-bottom: 1px solid #30363d; }
// //         .mlab-cb-bar--bottom { border-top: 1px solid #30363d; justify-content: center; }
// //         .hub-code-btn { background: rgba(255,255,255,0.08); border: none; color: #c9d1d9; cursor: pointer; font-family: var(--font-heading); font-size: 0.62rem; font-weight: 700; letter-spacing: 0.08em; text-transform: uppercase; padding: 3px 8px; display: flex; align-items: center; gap: 4px; border-radius: 0; }
// //         .hub-code-btn:hover { background: rgba(255,255,255,0.16); }
// //         .hub-code-btn.ok { background: #238636; color: #fff; }
// //         .hub-code-link { background: transparent; border: none; color: #58a6ff; cursor: pointer; font-family: var(--font-heading); font-size: 0.68rem; font-weight: 700; letter-spacing: 0.08em; text-transform: uppercase; display: flex; align-items: center; gap: 5px; }

// //         .mlab-composer-editor { background: var(--mlab-white) !important; color: var(--mlab-blue) !important; font-family: var(--font-body); flex: 1 1 auto !important; min-width: 0; min-height: 22px; max-height: 120px; overflow-y: auto; outline: none; white-space: pre-wrap; word-break: break-word; font-size: 0.88rem; line-height: 1.45; }
// //         .mlab-composer-editor:empty::before { content: attr(data-placeholder); color: var(--mlab-grey-lt); pointer-events: none; }
// //         .mlab-composer-editor[contenteditable="false"] { cursor: not-allowed; opacity: 0.6; }
// //         .mlab-composer-editor code { background: var(--mlab-light-blue); padding: 1px 5px; border-radius: 0; font-family: Consolas, Monaco, monospace; font-size: 0.85em; }
// //         .mlab-composer-editor pre { background: #0d1117 !important; color: #e6edf3 !important; font-family: Consolas, Monaco, "Courier New", monospace; font-size: 0.8rem; line-height: 1.4; padding: 8px 10px; border-radius: 0; border-left: 4px solid var(--mlab-green); margin: 4px 0; max-height: 160px; overflow: auto; white-space: pre-wrap; word-break: break-word; }
// //         .mlab-composer-editor ul, .mlab-composer-editor ol { padding-left: 22px; margin: 4px 0; }
// //         .mlab-composer-editor ul { list-style-type: disc; }
// //         .mlab-composer-editor ol { list-style-type: decimal; }
// //         .mlab-composer-editor blockquote { border-left: 3px solid var(--mlab-green); background: var(--mlab-green-bg); padding: 3px 10px; margin: 4px 0; color: var(--mlab-blue); }
// //         .mlab-composer-editor a { color: #0369a1; text-decoration: underline; }

// //         @keyframes hub-fade { from { opacity: 0; } to { opacity: 1; } }
// //         @keyframes hub-pop { from { opacity: 0; transform: translateY(10px) scale(0.97); } to { opacity: 1; transform: none; } }
// //         @keyframes hub-pop-sm { from { opacity: 0; transform: translateY(4px) scale(0.96); } to { opacity: 1; transform: none; } }
// //         @keyframes hub-slide-in { from { opacity: 0; transform: translateX(24px); } to { opacity: 1; transform: none; } }
// //         @keyframes hub-msg-in { from { opacity: 0; transform: translate(-10px, 6px); } to { opacity: 1; transform: none; } }
// //         @keyframes hub-msg-in-r { from { opacity: 0; transform: translate(10px, 6px); } to { opacity: 1; transform: none; } }
// //         @keyframes hub-badge-pop { 0% { transform: scale(0.4); } 70% { transform: scale(1.18); } 100% { transform: scale(1); } }
// //         @keyframes hub-react-bump { 0% { transform: scale(1); } 40% { transform: scale(1.35); } 100% { transform: scale(1); } }
// //         @media (prefers-reduced-motion: reduce) {
// //             .mlab-hub-root *, .hub-modal-scope * { animation: none !important; transition: none !important; }
// //         }

// //         .mlab-hub-root .lfm-btn, .hub-modal-scope .lfm-btn { border-radius: 6px; transition: background 0.15s, color 0.15s, border-color 0.15s, transform 0.12s cubic-bezier(.2,.8,.2,1), box-shadow 0.15s; }
// //         .mlab-hub-root .lfm-btn:hover:not(:disabled), .hub-modal-scope .lfm-btn:hover:not(:disabled) { transform: translateY(-1px); box-shadow: 0 3px 8px rgba(5,46,58,0.18); }
// //         .mlab-hub-root .lfm-btn:active:not(:disabled), .hub-modal-scope .lfm-btn:active:not(:disabled) { transform: translateY(0) scale(0.98); box-shadow: none; }
// //         .mlab-hub-root .lfm-input, .hub-modal-scope .lfm-input { border-radius: 6px; transition: border-color 0.15s, box-shadow 0.15s; }
// //         .mlab-hub-root .lfm-input:focus, .hub-modal-scope .lfm-input:focus { box-shadow: 0 0 0 3px rgba(148,199,61,0.3); }
// //         .mlab-hub-root .lfm-flags-panel, .hub-modal-scope .lfm-flags-panel { border-radius: 8px; }
// //         .mlab-hub-root .lfm-error-banner, .hub-modal-scope .lfm-error-banner { border-radius: 8px; }
// //         .mlab-hub-root .lfm-tab:first-child, .hub-modal-scope .lfm-tab:first-child { border-top-left-radius: 8px; }
// //         .mlab-hub-root .lfm-tab:last-child, .hub-modal-scope .lfm-tab:last-child { border-top-right-radius: 8px; }
// //         .mlab-skeleton { border-radius: 6px; }

// //         .hub-modal-scope.lfm-overlay { animation: hub-fade 0.18s ease both; }
// //         .hub-modal-scope .lfm-modal { border-radius: 14px; box-shadow: 0 24px 60px rgba(5,46,58,0.4); animation: hub-pop 0.24s cubic-bezier(.2,.8,.2,1) both; }
// //         .hub-modal-scope .lfm-close-btn { border-radius: 6px; transition: background 0.15s, color 0.15s; }
// //         .hub-modal-scope .lfm-close-btn:hover:not(:disabled) { background: rgba(255,255,255,0.12); }

// //         .mlab-hub-root .hub-chip { border-radius: 6px; }
// //         .mlab-hub-root .hub-cohort { border-radius: 8px; overflow: hidden; }
// //         .mlab-hub-root .hub-add-btn { border-radius: 6px; transition: background 0.15s, transform 0.12s; }
// //         .mlab-hub-root .hub-add-btn:hover { transform: rotate(90deg); }
// //         .mlab-hub-root .hub-collapse { display: inline-flex; align-items: center; gap: 0.5rem; background: none; border: none; padding: 0; cursor: pointer; font: inherit; letter-spacing: inherit; text-transform: inherit; color: inherit; }
// //         .mlab-hub-root .hub-collapse .hub-chev { transition: transform 0.2s cubic-bezier(.2,.8,.2,1); color: var(--mlab-grey); }
// //         .mlab-hub-root .hub-collapse.collapsed .hub-chev { transform: rotate(-90deg); }
// //         .mlab-hub-root .hub-bar-sub { font-family: var(--font-body); font-size: 0.68rem; font-weight: 400; letter-spacing: 0; text-transform: none; color: rgba(255,255,255,0.7); padding-left: 0.6rem; margin-left: 0.2rem; border-left: 1px solid rgba(255,255,255,0.25); white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }

// //         .mlab-hub-root .hub-nav-item { border-radius: 8px; border-left: none; padding-left: 0.8rem; margin: 1px 0; position: relative; transition: background 0.15s, transform 0.15s cubic-bezier(.2,.8,.2,1); }
// //         .mlab-hub-root .hub-nav-item:hover:not(.active) { transform: translateX(2px); }
// //         .mlab-hub-root .hub-nav-item::before { content: ""; position: absolute; left: 0; top: 50%; width: 3px; height: 0; background: var(--mlab-green); border-radius: 0 3px 3px 0; transform: translateY(-50%); transition: height 0.18s cubic-bezier(.2,.8,.2,1); }
// //         .mlab-hub-root .hub-nav-item.active::before { height: 60%; }
// //         .mlab-hub-root .hub-badge { border-radius: 999px; padding: 1px 7px; animation: hub-badge-pop 0.3s cubic-bezier(.2,.8,.2,1); }

// //         .mlab-hub-root .hub-avatar { border-radius: 8px; transition: transform 0.15s cubic-bezier(.2,.8,.2,1), box-shadow 0.15s; }
// //         .mlab-hub-root button.hub-avatar:hover { transform: scale(1.06); box-shadow: 0 2px 8px rgba(5,46,58,0.25); }
// //         .mlab-hub-root .hub-drawer .hub-avatar { border-radius: 18px; }
// //         .mlab-hub-root .hub-presence { width: 9px; height: 9px; border-radius: 50%; border: 2px solid var(--mlab-white); right: -2px; bottom: -2px; }
// //         .mlab-hub-root .hub-presence.on { animation: none; box-shadow: 0 0 0 0 rgba(148,199,61,0.6); }
// //         .mlab-hub-root .hub-tag { border-radius: 4px; }

// //         .mlab-hub-root .hub-msg-row { align-items: flex-start; padding: 8px 0 2px; }
// //         .mlab-hub-root .hub-msg-row--grouped { padding-top: 1px; }
// //         .mlab-hub-root .hub-msg-row.mlab-fade-in { animation: hub-msg-in 0.26s cubic-bezier(.2,.8,.2,1) both; }
// //         .mlab-hub-root .hub-msg-row--own.mlab-fade-in { animation-name: hub-msg-in-r; }
// //         .mlab-hub-root .hub-pending .hub-bubble { opacity: 0.6; }
// //         .hub-avatar-spacer { width: 34px; flex-shrink: 0; position: relative; }
// //         .hub-ghost-time { position: absolute; top: 7px; right: 0; font-size: 0.58rem; color: var(--mlab-grey-lt); white-space: nowrap; opacity: 0; transition: opacity 0.15s; }
// //         .hub-msg-row--own .hub-ghost-time { right: auto; left: 0; }
// //         .hub-msg-row:hover .hub-ghost-time { opacity: 1; }
// //         .mlab-hub-root .hub-bubble { background: var(--mlab-white); border: 1px solid var(--mlab-border); border-radius: 4px 14px 14px 14px; box-shadow: inset 3px 0 0 var(--mlab-blue), 0 1px 2px rgba(5,46,58,0.05); padding: 8px 14px 8px 15px; transition: box-shadow 0.15s; }
// //         .mlab-hub-root .hub-bubble--own { background: var(--mlab-light-blue); border-radius: 14px 4px 14px 14px; box-shadow: inset -3px 0 0 var(--mlab-green), 0 1px 2px rgba(5,46,58,0.05); padding: 8px 15px 8px 14px; }
// //         .mlab-hub-root .hub-bubble--grouped { border-radius: 14px; }
// //         .mlab-hub-root .hub-quote, .mlab-hub-root .hub-chip-link, .mlab-hub-root .hub-file { border-radius: 8px; }
// //         .mlab-hub-root .hub-chip-link { transition: background 0.15s, transform 0.15s; }
// //         .mlab-hub-root .hub-chip-link:hover { transform: translateX(2px); }
// //         .mlab-hub-root .hub-mention { border-radius: 4px; border-bottom: none; background: rgba(148,199,61,0.28); }

// //         .mlab-hub-root .hub-hover-bar { top: -18px; border: 1px solid var(--mlab-border); border-radius: 10px; padding: 3px; gap: 1px; box-shadow: 0 6px 18px rgba(5,46,58,0.18); animation: hub-pop-sm 0.14s cubic-bezier(.2,.8,.2,1) both; align-items: center; }
// //         .mlab-hub-root .hub-hover-bar button { border-radius: 7px; min-width: 28px; height: 28px; justify-content: center; transition: background 0.12s, transform 0.12s; }
// //         .mlab-hub-root .hub-hover-bar button:hover { background: var(--mlab-light-blue); transform: scale(1.15); }
// //         .mlab-hub-root .hub-hover-bar button.on { background: var(--mlab-green-bg); }
// //         .mlab-hub-root .hub-hover-bar button.danger { width: auto; padding: 0 8px; background: #fef2f2; color: #991b1b; font-family: var(--font-heading); font-size: 0.64rem; font-weight: 700; letter-spacing: 0.08em; text-transform: uppercase; transform: none; }
// //         .hub-hover-sep { width: 1px; height: 16px; background: var(--mlab-border); margin: 0 3px; }
// //         .hub-react-picker { position: absolute; top: calc(100% + 6px); right: 0; background: var(--mlab-white); border: 1px solid var(--mlab-border); border-radius: 12px; padding: 6px; display: grid; grid-template-columns: repeat(8, 1fr); gap: 2px; box-shadow: 0 10px 28px rgba(5,46,58,0.22); animation: hub-pop-sm 0.16s cubic-bezier(.2,.8,.2,1) both; z-index: 40; }
// //         .hub-msg-row--own .hub-react-picker { right: auto; left: 0; }
// //         .mlab-hub-root .hub-react-picker button { font-size: 1.1rem; min-width: 30px; height: 30px; }

// //         .hub-reactions { display: flex; gap: 5px; flex-wrap: wrap; align-items: center; margin-top: 2px; }
// //         .hub-react-wrap { position: relative; display: inline-flex; }
// //         .mlab-hub-root .hub-reaction { display: inline-flex; align-items: center; gap: 5px; border-radius: 999px; padding: 2px 9px 2px 7px; background: var(--mlab-white); transition: background 0.15s, border-color 0.15s, transform 0.12s cubic-bezier(.2,.8,.2,1), box-shadow 0.15s; }
// //         .mlab-hub-root .hub-reaction:hover { border-color: var(--mlab-green); background: var(--mlab-green-bg); transform: translateY(-2px); box-shadow: 0 3px 8px rgba(5,46,58,0.15); }
// //         .mlab-hub-root .hub-reaction.mine { background: var(--mlab-green-bg); border-color: var(--mlab-green); box-shadow: inset 0 0 0 1px var(--mlab-green); }
// //         .mlab-hub-root .hub-reaction--add { padding: 3px 7px; color: var(--mlab-grey); border-style: dashed; opacity: 0; transition: opacity 0.15s, background 0.15s, transform 0.12s; }
// //         .hub-msg-row:hover .hub-reaction--add { opacity: 1; }
// //         .hub-react-emoji { font-size: 0.95rem; line-height: 1; }
// //         .hub-react-count { font-family: var(--font-heading); font-weight: 600; font-size: 0.72rem; color: var(--mlab-blue); display: inline-block; animation: hub-react-bump 0.28s cubic-bezier(.2,.8,.2,1); }
// //         .hub-react-tip { position: absolute; bottom: calc(100% + 9px); left: 50%; transform: translateX(-50%); background: var(--mlab-blue-dark); color: #fff; border-radius: 10px; padding: 8px 12px; min-width: 120px; max-width: 240px; width: max-content; text-align: center; box-shadow: 0 10px 28px rgba(5,46,58,0.4); z-index: 50; pointer-events: none; animation: hub-pop-sm 0.14s cubic-bezier(.2,.8,.2,1) both; display: flex; flex-direction: column; align-items: center; gap: 2px; }
// //         .hub-react-tip::after { content: ""; position: absolute; top: 100%; left: 50%; margin-left: -6px; border: 6px solid transparent; border-top-color: var(--mlab-blue-dark); }
// //         .hub-react-tip-emoji { font-size: 1.7rem; line-height: 1.1; }
// //         .hub-react-tip-names { font-size: 0.78rem; font-weight: 700; line-height: 1.35; color: var(--mlab-white); overflow-wrap: anywhere; }
// //         .hub-react-tip-sub { font-family: var(--font-heading); font-size: 0.6rem; letter-spacing: 0.12em; text-transform: uppercase; color: var(--mlab-green); }

// //         .hub-date-sep { display: flex; align-items: center; gap: 12px; margin: 16px 0 8px; }
// //         .hub-date-sep::before, .hub-date-sep::after { content: ""; flex: 1; height: 1px; background: var(--mlab-border); }
// //         .hub-date-sep span { font-family: var(--font-heading); font-size: 0.62rem; font-weight: 600; letter-spacing: 0.14em; text-transform: uppercase; color: var(--mlab-grey); background: var(--mlab-white); border: 1px solid var(--mlab-border); border-radius: 999px; padding: 3px 14px; box-shadow: 0 1px 3px rgba(5,46,58,0.08); }
// //         .mlab-hub-root .hub-float-btn { border-radius: 999px; box-shadow: 0 6px 16px rgba(5,46,58,0.3); animation: hub-pop-sm 0.18s cubic-bezier(.2,.8,.2,1) both; }
// //         .hub-jump { position: absolute; right: 18px; bottom: 14px; width: 38px; height: 38px; border-radius: 50%; background: var(--mlab-blue); color: var(--mlab-white); border: 2px solid var(--mlab-green); display: flex; align-items: center; justify-content: center; cursor: pointer; z-index: 6; box-shadow: 0 6px 16px rgba(5,46,58,0.3); animation: hub-pop-sm 0.18s cubic-bezier(.2,.8,.2,1) both; transition: transform 0.15s; }
// //         .hub-jump:hover { transform: translateY(-2px); }
// //         .hub-jump svg { color: var(--mlab-green); }
// //         .mlab-hub-root .hub-empty-icon { border-radius: 18px; animation: hub-pop 0.3s cubic-bezier(.2,.8,.2,1) both; }

// //         .mlab-hub-root .hub-composer { padding: 0.8rem 1.1rem 0.9rem; }
// //         .mlab-hub-root .hub-editor-frame { border-radius: 12px; transition: box-shadow 0.18s, border-color 0.18s; }
// //         .mlab-hub-root .hub-editor-frame:focus-within { box-shadow: 0 0 0 4px rgba(148,199,61,0.28); }
// //         .mlab-hub-root .hub-toolbar { border-radius: 10px 10px 0 0; }
// //         .mlab-hub-root .hub-tool { border-radius: 6px; transition: background 0.12s, transform 0.12s; }
// //         .mlab-hub-root .hub-tool:hover:not(:disabled) { transform: translateY(-1px); }
// //         .mlab-hub-root .hub-popover { border-radius: 12px; border-width: 1px; border-color: var(--mlab-border); box-shadow: 0 10px 28px rgba(5,46,58,0.22); animation: hub-pop-sm 0.16s cubic-bezier(.2,.8,.2,1) both; overflow: hidden; }
// //         .mlab-hub-root .hub-popover-item { border-left: none; transition: background 0.12s; }
// //         .mlab-hub-root .hub-emoji-btn { border-radius: 6px; transition: transform 0.12s, background 0.12s; }
// //         .mlab-hub-root .hub-emoji-btn:hover { transform: scale(1.25); }

// //         .mlab-codeblock { border-radius: 8px; }
// //         .hub-code-btn, .hub-code-link { border-radius: 5px; }
// //         .hub-modal-scope .hub-member-row, .hub-modal-scope .hub-list-btn, .hub-modal-scope .hub-pick-panel, .mlab-hub-root .hub-member-row { border-radius: 8px; transition: background 0.15s, transform 0.15s; }
// //         .hub-modal-scope .hub-list-btn:hover { transform: translateX(3px); }
// //         .mlab-hub-root .hub-drawer { animation: hub-slide-in 0.26s cubic-bezier(.2,.8,.2,1) both; }
// //         .mlab-composer-editor pre { border-radius: 8px; }
// //         .mlab-composer-editor code, .mlab-md code { border-radius: 4px !important; }
// //         .mlab-hub-root .lfm-section-hdr .hub-add-btn svg { color: var(--mlab-blue); }
// //         .mlab-hub-root .hub-jump { background: var(--mlab-blue); border: 2px solid var(--mlab-green); }
// //         .mlab-hub-root .hub-jump svg { color: white; }
// //     `}</style>
// // ));

// // /* ============================================================
// //    SKELETONS + LOAD GATE
// //    ============================================================ */

// // const SkeletonBlock: React.FC<{
// //     width: string | number; height: string | number; style?: React.CSSProperties;
// // }> = ({ width, height, style }) => (
// //     <div className="mlab-skeleton" style={{ width, height, flexShrink: 0, ...style }} />
// // );

// // const MessageSkeletonRow: React.FC<{ isOwn?: boolean; widthVariance?: number }> = ({ isOwn = false, widthVariance = 1 }) => (
// //     <div className={`hub-msg-row ${isOwn ? 'hub-msg-row--own' : ''}`} style={{ minHeight: 90 }}>
// //         <SkeletonBlock width="34px" height="34px" />
// //         <div className="hub-msg-col">
// //             <div className="hub-msg-head">
// //                 <SkeletonBlock width="110px" height="12px" />
// //                 <SkeletonBlock width="40px" height="10px" />
// //             </div>
// //             <SkeletonBlock width={`${Math.round((isOwn ? 220 : 280) * widthVariance)}px`} height="52px" />
// //         </div>
// //     </div>
// // );

// // const ChannelSkeletonItem: React.FC = () => (
// //     <div style={{ display: 'flex', alignItems: 'center', gap: 8, padding: '10px 12px', marginBottom: 4 }}>
// //         <SkeletonBlock width="16px" height="16px" />
// //         <SkeletonBlock width="120px" height="11px" />
// //     </div>
// // );

// // const DmSkeletonItem: React.FC = () => (
// //     <div style={{ display: 'flex', alignItems: 'center', gap: 8, padding: '8px 10px', marginBottom: 2 }}>
// //         <SkeletonBlock width="24px" height="24px" />
// //         <SkeletonBlock width="130px" height="10px" />
// //     </div>
// // );

// // const MemberRowSkeleton: React.FC = () => (
// //     <div className="hub-member-row">
// //         <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
// //             <SkeletonBlock width="32px" height="32px" />
// //             <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
// //                 <SkeletonBlock width="120px" height="10px" />
// //                 <SkeletonBlock width="70px" height="8px" />
// //             </div>
// //         </div>
// //         <SkeletonBlock width="82px" height="28px" />
// //     </div>
// // );

// // const KpiSkeleton: React.FC<{ width: string }> = ({ width }) => (
// //     <SkeletonBlock width={width} height="14px" />
// // );

// // const LoadGate: React.FC<{
// //     status: LoadStatus;
// //     onRetry: () => void;
// //     skeleton: React.ReactNode;
// //     errorLabel: string;
// //     children: React.ReactNode;
// // }> = ({ status, onRetry, skeleton, errorLabel, children }) => {
// //     if (status === 'loading') return <>{skeleton}</>;
// //     if (status === 'timeout' || status === 'error') {
// //         return (
// //             <div role="alert" style={{ padding: '1rem' }}>
// //                 <div className="lfm-error-banner">
// //                     <WifiOff size={16} />
// //                     <span>
// //                         {status === 'timeout'
// //                             ? 'This is taking longer than expected. Check your connection and try again.'
// //                             : `We couldn’t load ${errorLabel}.`}
// //                     </span>
// //                 </div>
// //                 <button type="button" className="lfm-btn lfm-btn--ghost lfm-btn--sm" onClick={onRetry} style={{ marginTop: '0.75rem' }}>
// //                     <RefreshCw size={12} /> Retry
// //                 </button>
// //             </div>
// //         );
// //     }
// //     return <>{children}</>;
// // };

// // /* ============================================================
// //    CODE BLOCK
// //    ============================================================ */

// // interface HighlighterProps { code: string; language: string; showLineNumbers?: boolean; padding?: number }

// // const LazyHighlighter = lazy<React.ComponentType<HighlighterProps>>(async () => {
// //     const [{ Prism }, styleMod] = await Promise.all([
// //         import('react-syntax-highlighter'),
// //         // @ts-ignore
// //         import('react-syntax-highlighter/dist/esm/styles/prism/vsc-dark-plus'),
// //     ]);
// //     const style = (styleMod as any).default;
// //     const Highlighter: React.FC<HighlighterProps> = ({ code, language, showLineNumbers, padding = 12 }) => (
// //         <Prism
// //             style={style}
// //             language={language}
// //             PreTag="div"
// //             showLineNumbers={showLineNumbers}
// //             customStyle={{ margin: 0, padding, background: '#0d1117', fontSize: '0.85rem', lineHeight: '1.4', fontFamily: 'Consolas, Monaco, "Courier New", monospace' }}
// //         >
// //             {code}
// //         </Prism>
// //     );
// //     return { default: Highlighter };
// // });

// // const CodeFallback: React.FC<{ code: string; padding?: number }> = ({ code, padding = 12 }) => (
// //     <pre style={{ margin: 0, padding, background: '#0d1117', color: '#c9d1d9', fontSize: '0.85rem', lineHeight: '1.4', fontFamily: 'Consolas, Monaco, "Courier New", monospace', whiteSpace: 'pre', overflowX: 'auto' }}>{code}</pre>
// // );

// // const HighlightedCode: React.FC<HighlighterProps> = props => (
// //     <Suspense fallback={<CodeFallback code={props.code} padding={props.padding} />}>
// //         <LazyHighlighter {...props} />
// //     </Suspense>
// // );

// // interface ChatCodeBlockProps {
// //     language: string;
// //     codeString: string;
// //     onOpenModal: (code: string, language: string, lineCount: number) => void;
// // }

// // const ChatCodeBlock: React.FC<ChatCodeBlockProps> = memo(({ language, codeString, onOpenModal }) => {
// //     const [isExpanded, setIsExpanded] = useState(false);
// //     const [isCopied, setIsCopied] = useState(false);
// //     const lineCount = codeString.split('\n').length;
// //     const isMedium = lineCount > 12 && lineCount <= 26;
// //     const isClipped = lineCount > 12 && !isExpanded;

// //     useEffect(() => {
// //         if (!isCopied) return;
// //         const t = setTimeout(() => setIsCopied(false), 2000);
// //         return () => clearTimeout(t);
// //     }, [isCopied]);

// //     const copy = () => {
// //         navigator.clipboard.writeText(codeString).then(() => setIsCopied(true)).catch(() => { });
// //     };

// //     return (
// //         <div className="mlab-codeblock">
// //             <div className="mlab-cb-bar mlab-cb-bar--top">
// //                 <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
// //                     <span style={{ fontWeight: 700 }}>{language}</span>
// //                     <span style={{ opacity: 0.7 }}>({lineCount} lines)</span>
// //                 </div>
// //                 <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
// //                     {lineCount > 12 && (
// //                         <button type="button" className="hub-code-btn" onClick={() => onOpenModal(codeString, language, lineCount)} title="Expand in modal">
// //                             <Maximize2 size={11} /> Expand
// //                         </button>
// //                     )}
// //                     <button type="button" className={`hub-code-btn ${isCopied ? 'ok' : ''}`} onClick={copy}>
// //                         {isCopied && <Check size={12} />}
// //                         {isCopied ? 'Copied' : 'Copy'}
// //                     </button>
// //                 </div>
// //             </div>

// //             <div style={{ position: 'relative', maxHeight: isClipped ? 240 : 'none', overflow: isClipped ? 'hidden' : 'visible' }}>
// //                 <div style={{ overflowX: 'auto' }}>
// //                     <HighlightedCode code={codeString} language={language} />
// //                 </div>
// //                 {isClipped && (
// //                     <div style={{ position: 'absolute', bottom: 0, left: 0, right: 0, height: 65, background: 'linear-gradient(to bottom, transparent, #0d1117)', pointerEvents: 'none' }} />
// //                 )}
// //             </div>

// //             {lineCount > 12 && (
// //                 <div className="mlab-cb-bar mlab-cb-bar--bottom">
// //                     {isMedium ? (
// //                         <button type="button" className="hub-code-link" onClick={() => setIsExpanded(p => !p)}>
// //                             {isExpanded ? <><ChevronUp size={13} /> Collapse</> : <><ChevronDown size={13} /> Show more ({lineCount - 12} more lines)</>}
// //                         </button>
// //                     ) : (
// //                         <button type="button" className="hub-code-link" onClick={() => onOpenModal(codeString, language, lineCount)}>
// //                             <Maximize2 size={12} /> View all {lineCount} lines in modal
// //                         </button>
// //                     )}
// //                 </div>
// //             )}
// //         </div>
// //     );
// // });

// // /* ============================================================
// //    SHARED MODAL SHELL
// //    ============================================================ */

// // const ModalShell: React.FC<{
// //     title: React.ReactNode;
// //     onClose: () => void;
// //     width?: number;
// //     height?: number | string;
// //     footer?: React.ReactNode;
// //     children: React.ReactNode;
// // }> = ({ title, onClose, width = 520, height, footer, children }) => {
// //     useEffect(() => {
// //         const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') onClose(); };
// //         window.addEventListener('keydown', onKey);
// //         return () => window.removeEventListener('keydown', onKey);
// //     }, [onClose]);

// //     return createPortal(
// //         <div className="lfm-overlay hub-modal-scope" onClick={onClose} style={{ zIndex: 9999 }}>
// //             <div
// //                 role="dialog"
// //                 aria-modal="true"
// //                 className="lfm-modal"
// //                 onClick={e => e.stopPropagation()}
// //                 style={{ maxWidth: width, height }}
// //             >
// //                 <div className="lfm-header">
// //                     <h2 className="lfm-header__title">{title}</h2>
// //                     <button type="button" className="lfm-close-btn" onClick={onClose} aria-label="Close"><X size={20} /></button>
// //                 </div>
// //                 <div className="lfm-body" style={{ minHeight: 0 }}>{children}</div>
// //                 {footer && <div className="lfm-footer">{footer}</div>}
// //             </div>
// //         </div>,
// //         document.body
// //     );
// // };

// // type PenRoleKey = 'facilitator' | 'assessor' | 'moderator' | 'learner';

// // const getPenRoleKey = (role?: string): PenRoleKey => {
// //     const r = (role || '').toLowerCase();
// //     if (r === 'facilitator' || r === 'assistant_facilitator') return 'facilitator';
// //     if (r === 'assessor') return 'assessor';
// //     if (r === 'moderator') return 'moderator';
// //     return 'learner';
// // };

// // const getRoleBadge = (role: string) => {
// //     const r = (role || '').toLowerCase();
// //     if (r === 'facilitator' || r === 'assistant_facilitator') return <span className="hub-tag hub-tag--facilitator"><ShieldCheck size={10} /> Facilitator</span>;
// //     if (r === 'assessor') return <span className="hub-tag hub-tag--assessor"><Bot size={10} /> Assessor</span>;
// //     if (r === 'moderator') return <span className="hub-tag hub-tag--moderator"><ShieldCheck size={10} /> Moderator</span>;
// //     if (r === 'admin' || r === 'super_admin' || r === 'assistant_admin') return <span className="hub-tag hub-tag--admin">Admin</span>;
// //     return <span className="hub-tag">Learner</span>;
// // };

// // /* ============================================================
// //    LIVE LINK UNFURLED PREVIEW CARD
// //    ============================================================ */

// // const LinkPreviewCard: React.FC<{
// //     url: string;
// //     compact?: boolean;
// //     showRawUrlToggle?: boolean;
// //     rawUrlVisible?: boolean;
// //     onToggleRawUrl?: () => void;
// //     onResolved?: (hasPreview: boolean) => void;
// //     onDismiss?: () => void;
// // }> = memo(({
// //     url,
// //     compact = false,
// //     showRawUrlToggle = false,
// //     rawUrlVisible = false,
// //     onToggleRawUrl,
// //     onResolved,
// //     onDismiss,
// // }) => {
// //     const [data, setData] = useState<LinkPreviewData | null>(() =>
// //         linkPreviewCache.has(url) ? (linkPreviewCache.get(url) ?? null) : buildFallbackPreview(url)
// //     );
// //     const [loading, setLoading] = useState<boolean>(() => !linkPreviewCache.has(url));
// //     const [imgFailed, setImgFailed] = useState(false);
// //     const [logoFailed, setLogoFailed] = useState(false);

// //     useEffect(() => {
// //         let cancelled = false;
// //         setImgFailed(false);
// //         setLogoFailed(false);
// //         if (linkPreviewCache.has(url)) {
// //             const cached = linkPreviewCache.get(url) ?? null;
// //             setData(cached);
// //             setLoading(false);
// //             onResolved?.(!!cached);
// //             return;
// //         }
// //         setLoading(true);
// //         fetchLinkPreview(url).then(res => {
// //             if (cancelled) return;
// //             setData(res);
// //             setLoading(false);
// //             onResolved?.(!!res);
// //         });
// //         return () => { cancelled = true; };
// //     }, [url, onResolved]);

// //     if (!data) return null;

// //     const hasBanner = Boolean(data.image && !imgFailed);
// //     const hasLogo = Boolean(data.favicon && !logoFailed);

// //     return (
// //         <div className="hub-unfurl">
// //             <div className="hub-unfurl-body">
// //                 <div className="hub-unfurl-site">
// //                     {hasLogo && (
// //                         <img
// //                             src={data.favicon}
// //                             alt=""
// //                             width={16}
// //                             height={16}
// //                             style={{ flexShrink: 0, borderRadius: 3, objectFit: 'contain' }}
// //                             onError={() => setLogoFailed(true)}
// //                         />
// //                     )}
// //                     <span>{data.siteName || url}</span>
// //                     {loading && <Loader2 size={11} className="lfm-spin" style={{ marginLeft: 4 }} />}
// //                     {showRawUrlToggle && onToggleRawUrl && (
// //                         <button
// //                             type="button"
// //                             onClick={onToggleRawUrl}
// //                             className="hub-unfurl-dismiss"
// //                             style={{ marginLeft: onDismiss ? 4 : 'auto', fontSize: '0.62rem', fontFamily: 'var(--font-heading)', letterSpacing: '0.06em', textTransform: 'uppercase', padding: '1px 6px' }}
// //                         >
// //                             {rawUrlVisible ? 'Hide URL' : 'Show URL'}
// //                         </button>
// //                     )}
// //                     {onDismiss && (
// //                         <button
// //                             type="button"
// //                             onClick={onDismiss}
// //                             aria-label="Dismiss link preview"
// //                             title="Remove link preview"
// //                             className="hub-unfurl-dismiss"
// //                         >
// //                             <X size={13} />
// //                         </button>
// //                     )}
// //                 </div>

// //                 <a
// //                     href={url}
// //                     target="_blank"
// //                     rel="noopener noreferrer"
// //                     className="hub-unfurl-title"
// //                 >
// //                     {data.title}
// //                 </a>

// //                 {!compact && data.description && (
// //                     <p className="hub-unfurl-desc">{data.description}</p>
// //                 )}

// //                 {!compact && hasBanner && (
// //                     <a href={url} target="_blank" rel="noopener noreferrer" className="hub-unfurl-media">
// //                         <img
// //                             src={data.image}
// //                             alt={data.title}
// //                             loading="lazy"
// //                             onError={() => setImgFailed(true)}
// //                         />
// //                     </a>
// //                 )}
// //             </div>

// //             {compact && hasBanner ? (
// //                 <a href={url} target="_blank" rel="noopener noreferrer" className="hub-unfurl-thumb">
// //                     <img
// //                         src={data.image}
// //                         alt={data.title}
// //                         loading="lazy"
// //                         onError={() => setImgFailed(true)}
// //                     />
// //                 </a>
// //             ) : !hasBanner && hasLogo ? (
// //                 <a
// //                     href={url}
// //                     target="_blank"
// //                     rel="noopener noreferrer"
// //                     className="hub-unfurl-logo"
// //                     title={data.siteName || data.title}
// //                 >
// //                     <img
// //                         src={data.favicon}
// //                         alt={`${data.siteName || 'Website'} logo`}
// //                         loading="lazy"
// //                         onError={() => setLogoFailed(true)}
// //                     />
// //                 </a>
// //             ) : null}
// //         </div>
// //     );
// // });

// // /* ============================================================
// //    MEMOISED ROWS
// //    ============================================================ */

// // interface MessageRowProps {
// //     msg: ChatMessage;
// //     isOwn: boolean;
// //     grouped: boolean;
// //     showNewDivider: boolean;
// //     canDelete: boolean;
// //     myUid: string;
// //     myName: string;
// //     nameByUid: Map<string, string>;
// //     photoByUid: Map<string, string>;
// //     registerEl: (id: string, el: HTMLDivElement | null) => void;
// //     onToggleReaction: (messageId: string, emoji: string, hasReacted: boolean) => void;
// //     onReply: (msg: ChatMessage) => void;
// //     onForward: (msg: ChatMessage) => void;
// //     onDelete: (messageId: string) => void;
// //     onPreview: (att: AttachmentItem) => void;
// //     onOpenCode: (code: string, language: string, lineCount: number) => void;
// //     onInspectProfile: (uid: string, fallbackName: string, fallbackRole: string) => void;
// // }

// // const NEEDS_MARKDOWN = /[`*_#>[\]~|]|^\s*([-+]|\d+\.)\s/m;

// // const ReactionChip: React.FC<{
// //     emoji: string;
// //     uids: string[];
// //     mine: boolean;
// //     myUid: string;
// //     nameByUid: Map<string, string>;
// //     onClick: () => void;
// // }> = ({ emoji, uids, mine, myUid, nameByUid, onClick }) => {
// //     const [open, setOpen] = useState(false);
// //     const safeUids = Array.isArray(uids) ? uids : [];
// //     const names = useMemo(() => {
// //         const list = safeUids.filter(u => u !== myUid).map(u => nameByUid.get(u) || pseudonymFor(u));
// //         return safeUids.includes(myUid) ? ['You', ...list] : list;
// //     }, [safeUids, myUid, nameByUid]);

// //     return (
// //         <span className="hub-react-wrap"
// //             onMouseEnter={() => setOpen(true)} onMouseLeave={() => setOpen(false)}
// //             onFocus={() => setOpen(true)} onBlur={() => setOpen(false)}>
// //             <button type="button" className={`hub-reaction ${mine ? 'mine' : ''}`} onClick={onClick}
// //                 aria-label={`${emoji} reacted by ${joinNames(names)}. ${mine ? 'Click to remove your reaction' : 'Click to add yours'}`}>
// //                 <span className="hub-react-emoji">{emoji}</span>
// //                 <span key={uids.length} className="hub-react-count">{uids.length}</span>
// //             </button>
// //             {open && (
// //                 <span role="tooltip" className="hub-react-tip">
// //                     <span className="hub-react-tip-emoji">{emoji}</span>
// //                     <span className="hub-react-tip-names">{joinNames(names)}</span>
// //                     <span className="hub-react-tip-sub">reacted with {emoji}</span>
// //                 </span>
// //             )}
// //         </span>
// //     );
// // };

// // const MessageRowInner: React.FC<MessageRowProps> = ({
// //     msg, isOwn, grouped, showNewDivider, canDelete, myUid, myName, nameByUid, photoByUid,
// //     registerEl, onToggleReaction, onReply, onForward, onDelete, onPreview, onOpenCode, onInspectProfile
// // }) => {
// //     const [hovered, setHovered] = useState(false);
// //     const [pickerOpen, setPickerOpen] = useState(false);
// //     const [confirmDelete, setConfirmDelete] = useState(false);
// //     const [previewReady, setPreviewReady] = useState(true);
// //     const [showRawUrl, setShowRawUrl] = useState(false);
// //     const name = safeName(msg.senderName, msg.senderId);
// //     const avatarUrl = photoByUid.get(msg.senderId);
// //     const penRole = getPenRoleKey(msg.senderRole);
// //     const safeText = typeof msg.text === 'string' ? msg.text : '';
// //     const urls = useMemo(() => extractUrls(safeText), [safeText]);
// //     const linkOnly = useMemo(() => isLinkOnlyMessage(safeText, urls), [safeText, urls]);
// //     const hideRawLinkText = linkOnly && previewReady && !showRawUrl;

// //     const displayText = useMemo(() => {
// //         if (!safeText || hideRawLinkText) return '';
// //         if (!previewReady || showRawUrl || urls.length === 0) return safeText;
// //         const previewSet = new Set(urls.slice(0, 2));
// //         return safeText
// //             .split('\n')
// //             .filter(line => !previewSet.has(line.trim()))
// //             .join('\n')
// //             .trim();
// //     }, [safeText, hideRawLinkText, previewReady, showRawUrl, urls]);
// //     const reactions = Object.entries(msg.reactions || {}).filter(
// //         ([, uids]) => Array.isArray(uids) && uids.length > 0
// //     );
// //     const timeLabel = msg.createdAt ? formatTime(getMsgTimeMs(msg)) : 'sending…';

// //     useEffect(() => {
// //         if (!hovered) { setPickerOpen(false); setConfirmDelete(false); }
// //     }, [hovered]);
// //     useEffect(() => {
// //         if (!confirmDelete) return;
// //         const t = setTimeout(() => setConfirmDelete(false), 3000);
// //         return () => clearTimeout(t);
// //     }, [confirmDelete]);

// //     const mentionNames = useMemo(() => {
// //         const out: string[] = [];
// //         const list = Array.isArray(msg.mentions) ? msg.mentions : [];
// //         list.forEach(uid => {
// //             if (uid === myUid) out.push(myName);
// //             else { const n = nameByUid.get(uid); if (n) out.push(n); }
// //         });
// //         return out;
// //     }, [msg.mentions, nameByUid, myUid, myName]);

// //     const markdownComponents = useMemo(() => ({
// //         a: ({ href, children }: any) => {
// //             if (href === '#mention') return <span className="hub-mention">{children}</span>;
// //             const childStr = Array.isArray(children) ? children.join('') : String(children ?? '');
// //             const displayLabel = href && childStr === href ? formatShortUrlLabel(href) : children;
// //             return (
// //                 <a href={href} title={href} target="_blank" rel="noopener noreferrer">
// //                     {displayLabel}
// //                 </a>
// //             );
// //         },
// //         code: ({ inline, className, children }: any) => {
// //             const codeString = String(children).replace(/\n$/, '');
// //             const match = /language-(\w+)/.exec(className || '');
// //             const isBlock = inline === false || !!match || codeString.includes('\n');
// //             if (!isBlock) {
// //                 return <code style={{ fontFamily: 'Consolas, monospace', fontSize: '0.85em' }}>{children}</code>;
// //             }
// //             return <ChatCodeBlock language={match ? match[1] : 'text'} codeString={codeString} onOpenModal={onOpenCode} />;
// //         },
// //         pre: ({ children }: any) => <>{children}</>,
// //         p: ({ children }: any) => <p style={{ margin: '0 0 4px' }}>{children}</p>
// //     }), [onOpenCode]);

// //     const body = useMemo(() => {
// //         if (!displayText) return null;
// //         if (mentionNames.length === 0 && !NEEDS_MARKDOWN.test(displayText) && urls.length === 0) {
// //             return <div className="mlab-md" style={{ whiteSpace: 'pre-wrap' }}>{displayText}</div>;
// //         }
// //         return (
// //             <div className="mlab-md">
// //                 <ReactMarkdown components={markdownComponents as any}>
// //                     {formatChatText(displayText, mentionNames)}
// //                 </ReactMarkdown>
// //             </div>
// //         );
// //     }, [displayText, urls.length, mentionNames, markdownComponents]);

// //     return (
// //         <>
// //             {showNewDivider && <div className="hub-divider-new">NEW MESSAGES</div>}
// //             <div
// //                 className={`hub-msg-row mlab-fade-in ${isOwn ? 'hub-msg-row--own' : ''} ${grouped ? 'hub-msg-row--grouped' : ''} ${!msg.createdAt ? 'hub-pending' : ''}`}
// //                 data-msg-id={msg.id}
// //                 ref={el => registerEl(msg.id, el)}
// //                 onMouseEnter={() => setHovered(true)}
// //                 onMouseLeave={() => setHovered(false)}
// //                 onTouchStart={() => setHovered(true)}
// //             >
// //                 {grouped ? (
// //                     <div className="hub-avatar-spacer" aria-hidden><span className="hub-ghost-time">{timeLabel}</span></div>
// //                 ) : (
// //                     <button
// //                         type="button"
// //                         className={`hub-avatar ${isOwn ? 'hub-avatar--own' : ''} ${penRole !== 'learner' ? `hub-avatar--${penRole}` : ''}`}
// //                         onClick={() => onInspectProfile(msg.senderId, name, msg.senderRole)}
// //                         title={`View ${name}'s profile`}
// //                         style={{ width: 34, height: 34, fontSize: '0.72rem', cursor: 'pointer' }}
// //                     >
// //                         {avatarUrl ? <img src={avatarUrl} alt={name} /> : initials(name)}
// //                     </button>
// //                 )}

// //                 <div className="hub-msg-col">
// //                     {!grouped && (
// //                         <div className="hub-msg-head">
// //                             <button type="button" className="hub-name-btn" onClick={() => onInspectProfile(msg.senderId, name, msg.senderRole)}>
// //                                 {isOwn ? 'You' : name}
// //                             </button>
// //                             {msg.senderRole?.toLowerCase() !== 'learner' && getRoleBadge(msg.senderRole)}
// //                             <span className="hub-time">{timeLabel}</span>
// //                         </div>
// //                     )}

// //                     <div className={`hub-bubble ${isOwn ? 'hub-bubble--own' : ''} ${grouped ? 'hub-bubble--grouped' : ''} ${!isOwn && penRole !== 'learner' ? `hub-bubble--${penRole}` : ''}`}>
// //                         {msg.forwardedFrom && (
// //                             <div className="hub-meta">
// //                                 <Share2 size={11} /> Forwarded from {safeName(msg.forwardedFrom.originalSender, '')} in {msg.forwardedFrom.channelName}
// //                             </div>
// //                         )}
// //                         {msg.replyTo && (
// //                             <div className="hub-quote">
// //                                 <strong>{safeName(msg.replyTo.senderName, '')}</strong>
// //                                 <div style={{ whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis', maxWidth: 320 }}>{redactDigits(msg.replyTo.text)}</div>
// //                             </div>
// //                         )}

// //                         {body}

// //                         {urls.length > 0 && (
// //                             <div style={{ display: 'flex', flexDirection: 'column', gap: 4, marginTop: hideRawLinkText ? 0 : 4 }}>
// //                                 {urls.slice(0, 2).map((u, idx) => (
// //                                     <LinkPreviewCard
// //                                         key={u}
// //                                         url={u}
// //                                         showRawUrlToggle={idx === 0 && displayText !== safeText}
// //                                         rawUrlVisible={showRawUrl}
// //                                         onToggleRawUrl={() => setShowRawUrl(v => !v)}
// //                                         onResolved={idx === 0 ? setPreviewReady : undefined}
// //                                     />
// //                                 ))}
// //                             </div>
// //                         )}

// //                         {(msg.attachments || []).filter(a => isSafeHttpUrl(a.url)).map(att => {
// //                             const isImage = att.type?.startsWith('image/');
// //                             return (
// //                                 <div key={att.url} style={{ marginTop: 6 }}>
// //                                     {isImage && (
// //                                         <img src={att.url} alt={att.name} loading="lazy" decoding="async" onClick={() => onPreview(att)}
// //                                             style={{ maxWidth: 260, maxHeight: 200, cursor: 'zoom-in', display: 'block', marginBottom: 4, border: '1px solid var(--mlab-border)', borderRadius: 8 }} />
// //                                     )}
// //                                     <div className="hub-file">
// //                                         {isImage ? <ImageIcon size={14} /> : <FileText size={14} />}
// //                                         <button type="button" onClick={() => onPreview(att)}>{att.name}</button>
// //                                         <span className="hub-file-size">{formatBytes(att.size)}</span>
// //                                         <a href={att.url} target="_blank" rel="noopener noreferrer" download aria-label={`Download ${att.name}`}><Download size={13} /></a>
// //                                     </div>
// //                                 </div>
// //                             );
// //                         })}

// //                         {hovered && (
// //                             <div className="hub-hover-bar" style={{ [isOwn ? 'left' : 'right']: 8 }}>
// //                                 {QUICK_REACTIONS.map(emo => {
// //                                     const raw = msg.reactions?.[emo];
// //                                     const has = Array.isArray(raw) && raw.includes(myUid);
// //                                     return (
// //                                         <button key={emo} type="button" className={has ? 'on' : ''} aria-label={`React ${emo}`}
// //                                             onClick={() => onToggleReaction(msg.id, emo, has)}>{emo}</button>
// //                                     );
// //                                 })}
// //                                 <button type="button" title="Add reaction" aria-label="Add reaction" onClick={() => setPickerOpen(p => !p)}><SmilePlus size={15} /></button>
// //                                 <span className="hub-hover-sep" />
// //                                 <button type="button" title="Reply" aria-label="Reply" onClick={() => onReply(msg)}><CornerUpLeft size={14} /></button>
// //                                 <button type="button" title="Forward" aria-label="Forward" onClick={() => onForward(msg)}><Share2 size={14} /></button>
// //                                 {canDelete && (confirmDelete ? (
// //                                     <button type="button" className="danger" onClick={() => onDelete(msg.id)}>Delete?</button>
// //                                 ) : (
// //                                     <button type="button" title="Delete message" aria-label="Delete message" onClick={() => setConfirmDelete(true)}><Trash2 size={14} /></button>
// //                                 ))}
// //                                 {pickerOpen && (
// //                                     <div className="hub-react-picker">
// //                                         {PICKER_EMOJIS.map(emo => {
// //                                             const raw = msg.reactions?.[emo];
// //                                             const has = Array.isArray(raw) && raw.includes(myUid);
// //                                             return (
// //                                                 <button key={emo} type="button" onClick={() => {
// //                                                     onToggleReaction(msg.id, emo, has);
// //                                                     setPickerOpen(false);
// //                                                 }}>{emo}</button>
// //                                             );
// //                                         })}
// //                                     </div>
// //                                 )}
// //                             </div>
// //                         )}
// //                     </div>

// //                     {reactions.length > 0 && (
// //                         <div className="hub-reactions">
// //                             {reactions.map(([emoji, uids]) => (
// //                                 <ReactionChip key={emoji} emoji={emoji} uids={uids} mine={uids.includes(myUid)} myUid={myUid}
// //                                     nameByUid={nameByUid} onClick={() => onToggleReaction(msg.id, emoji, uids.includes(myUid))} />
// //                             ))}
// //                             <button type="button" className="hub-reaction hub-reaction--add" aria-label="Add reaction"
// //                                 onClick={() => { setHovered(true); setPickerOpen(true); }}>
// //                                 <SmilePlus size={13} />
// //                             </button>
// //                         </div>
// //                     )}
// //                 </div>
// //             </div>
// //         </>
// //     );
// // };

// // const MessageRow = memo(MessageRowInner, (p, n) =>
// //     p.msg.id === n.msg.id &&
// //     p.msg.text === n.msg.text &&
// //     (p.msg.createdAt == null) === (n.msg.createdAt == null) &&
// //     JSON.stringify(p.msg.reactions || {}) === JSON.stringify(n.msg.reactions || {}) &&
// //     (p.msg.attachments?.length || 0) === (n.msg.attachments?.length || 0) &&
// //     p.isOwn === n.isOwn &&
// //     p.grouped === n.grouped &&
// //     p.canDelete === n.canDelete &&
// //     p.showNewDivider === n.showNewDivider &&
// //     p.nameByUid === n.nameByUid &&
// //     p.photoByUid === n.photoByUid &&
// //     p.myName === n.myName &&
// //     p.onToggleReaction === n.onToggleReaction &&
// //     p.onDelete === n.onDelete &&
// //     p.onOpenCode === n.onOpenCode &&
// //     p.onInspectProfile === n.onInspectProfile
// // );

// // interface DmRowProps {
// //     person: Person;
// //     dmId: string;
// //     active: boolean;
// //     online: boolean;
// //     unread: number;
// //     onOpen: (p: Person) => void;
// //     onInspect: (p: Person) => void;
// // }

// // const DmRow = memo<DmRowProps>(({ person, active, online, unread, onOpen, onInspect }) => {
// //     const penRole = getPenRoleKey(person.role);
// //     const shortRoleLabel =
// //         penRole === 'facilitator' ? 'Fac' :
// //             penRole === 'assessor' ? 'Assessor' :
// //                 penRole === 'moderator' ? 'Mod' : '';

// //     return (
// //         <div className={`hub-nav-item hub-dm-row ${penRole !== 'learner' ? `hub-dm-row--${penRole}` : ''} ${active ? 'active' : ''} ${unread ? 'unread' : ''}`}>
// //             <button type="button" className="hub-dm-main" onClick={() => onOpen(person)}>
// //                 <span className={`hub-avatar ${penRole !== 'learner' ? `hub-avatar--${penRole}` : ''}`} style={{ width: 24, height: 24, fontSize: '0.62rem' }}>
// //                     {person.photoURL ? <img src={person.photoURL} alt={person.fullName} /> : initials(person.fullName)}
// //                     <span className={`hub-presence ${online ? 'on' : ''}`} aria-label={online ? 'Online' : 'Offline'} />
// //                 </span>
// //                 <span className="hub-nav-label">{person.fullName}</span>
// //                 {shortRoleLabel && (
// //                     <span className={`hub-role-pill hub-role-pill--${penRole}`}>{shortRoleLabel}</span>
// //                 )}
// //                 {unread > 0 && !active && <span className="hub-badge">{unread > 99 ? '99+' : unread}</span>}
// //             </button>
// //             <button type="button" className="hub-dm-info" onClick={() => onInspect(person)}
// //                 title={`View ${person.fullName}'s profile`} aria-label={`View ${person.fullName}'s profile`}>
// //                 <UserIcon size={13} />
// //             </button>
// //         </div>
// //     );
// // });

// // /* ============================================================
// //    PROFILE INSPECTOR DRAWER
// //    ============================================================ */

// // interface ProfileInspectorProps {
// //     person: Person;
// //     isOnline: boolean;
// //     cohortName: string;
// //     isSelf: boolean;
// //     canSeeEmail: boolean;
// //     onClose: () => void;
// //     onMessageUser: (p: Person) => void;
// // }

// // const ProfileInspectorDrawer: React.FC<ProfileInspectorProps> = memo(({
// //     person, isOnline, cohortName, isSelf, canSeeEmail, onClose, onMessageUser
// // }) => (
// //     <aside aria-label="Member profile" className="hub-drawer">
// //         <div className="lfm-header hub-bar">
// //             <h2 className="lfm-header__title"><UserIcon size={14} /> Profile</h2>
// //             <button type="button" className="lfm-close-btn" onClick={onClose} aria-label="Close profile panel"><X size={18} /></button>
// //         </div>

// //         <div className="hub-drawer-body">
// //             <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'center', textAlign: 'center', paddingBottom: '1rem', borderBottom: '2px solid var(--mlab-border)' }}>
// //                 <div className="hub-avatar hub-avatar--own" style={{ width: 88, height: 88, fontSize: '1.6rem', borderWidth: 2, borderBottom: '4px solid var(--mlab-green)', marginBottom: '0.75rem' }}>
// //                     {person.photoURL ? <img src={person.photoURL} alt={person.fullName} /> : initials(person.fullName)}
// //                 </div>

// //                 <div style={{ fontFamily: 'var(--font-heading)', fontSize: '1.05rem', fontWeight: 700, letterSpacing: '0.05em', textTransform: 'uppercase', color: 'var(--mlab-blue)' }}>
// //                     {person.fullName} {isSelf && '(You)'}
// //                 </div>

// //                 <div style={{ display: 'flex', alignItems: 'center', gap: 8, marginTop: 6 }}>
// //                     {getRoleBadge(person.role)}
// //                     <span style={{ display: 'inline-flex', alignItems: 'center', gap: 5, fontFamily: 'var(--font-heading)', fontSize: '0.68rem', fontWeight: 700, letterSpacing: '0.08em', textTransform: 'uppercase', color: isOnline ? 'var(--mlab-green-dark)' : 'var(--mlab-grey)' }}>
// //                         <span style={{ width: 8, height: 8, background: isOnline ? 'var(--mlab-green)' : 'var(--mlab-grey-lt)', display: 'inline-block' }} />
// //                         {isOnline ? 'Active now' : 'Offline'}
// //                     </span>
// //                 </div>
// //             </div>

// //             {!isSelf && (
// //                 <button type="button" className="lfm-btn lfm-btn--primary lfm-btn--block" onClick={() => onMessageUser(person)}>
// //                     <MessageSquare size={14} color="var(--mlab-green)" /> Direct Message
// //                 </button>
// //             )}

// //             <div>
// //                 <div className="lfm-section-hdr"><FileText size={13} /> About / Bio</div>
// //                 <div className="lfm-flags-panel" style={{ fontSize: '0.84rem', lineHeight: 1.5, color: person.bio ? 'var(--mlab-blue)' : 'var(--mlab-grey)', fontStyle: person.bio ? 'normal' : 'italic' }}>
// //                     {person.bio || 'No bio added yet.'}
// //                 </div>
// //             </div>

// //             <div>
// //                 <div className="lfm-section-hdr"><Layers size={13} /> Cohort &amp; Info</div>
// //                 <div style={{ display: 'flex', flexDirection: 'column', gap: '0.65rem' }}>
// //                     <div className="lfm-flags-panel" style={{ gap: '0.2rem' }}>
// //                         <span className="hub-drawer-label">Assigned Cohort</span>
// //                         <span style={{ fontWeight: 700, color: 'var(--mlab-blue)', fontSize: '0.88rem' }}>
// //                             {person.cohortName || cohortName || 'Active Cohort'}
// //                         </span>
// //                     </div>

// //                     {canSeeEmail && person.email && (
// //                         <div className="lfm-flags-panel" style={{ flexDirection: 'row', alignItems: 'center', gap: 8 }}>
// //                             <Mail size={13} color="var(--mlab-blue)" style={{ flexShrink: 0 }} />
// //                             <span style={{ color: 'var(--mlab-blue)', fontSize: '0.82rem', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{person.email}</span>
// //                         </div>
// //                     )}
// //                 </div>
// //             </div>
// //         </div>
// //     </aside>
// // ));

// // /* ============================================================
// //    SMALL SHARED UI
// //    ============================================================ */

// // const CohortSelect: React.FC<{
// //     cohorts: Array<{ id: string; name: string }>;
// //     value: string;
// //     onChange: (id: string) => void;
// // }> = ({ cohorts, value, onChange }) => (
// //     <label className="hub-cohort">
// //         <span>Cohort:</span>
// //         <select aria-label="Select cohort" className="lfm-select mlab-hub-input" value={value} onChange={e => onChange(e.target.value)}>
// //             {cohorts.map(c => <option key={c.id} value={c.id}>{c.name}</option>)}
// //         </select>
// //     </label>
// // );

// // /* ============================================================
// //    ERROR BOUNDARY
// //    ============================================================ */

// // class HubErrorBoundary extends React.Component<{ children: React.ReactNode }, { hasError: boolean }> {
// //     state = { hasError: false };
// //     static getDerivedStateFromError() { return { hasError: true }; }
// //     componentDidCatch(err: unknown) { console.error('[CommunityHub] render crash:', err); }
// //     render() {
// //         if (this.state.hasError) {
// //             return (
// //                 <div role="alert" style={{ padding: '2rem' }}>
// //                     <div className="lfm-error-banner">
// //                         <AlertCircle size={16} />
// //                         <span>Something went wrong loading the Community Hub.</span>
// //                     </div>
// //                     <button type="button" className="lfm-btn lfm-btn--primary" onClick={() => this.setState({ hasError: false })} style={{ marginTop: '1rem' }}>
// //                         <RefreshCw size={13} /> Try again
// //                     </button>
// //                 </div>
// //             );
// //         }
// //         return this.props.children;
// //     }
// // }

// // /* ============================================================
// //    MAIN COMPONENT
// //    ============================================================ */

// // const CommunityHubInner: React.FC<CommunityHubProps> = ({ cohortId, user, cohorts = [], onCohortChange }) => {
// //     const [initialUrl] = useState<HubUrlState>(readHubUrlState);
// //     const [localCohortId, setLocalCohortId] = useState<string>(initialUrl.cohort || cohortId || '');
// //     const effectiveCohortId = localCohortId || cohortId || '';
// //     const urlChannelRef = useRef(initialUrl.channel);
// //     const urlDmRef = useRef(initialUrl.dm);

// //     const urlCohortRef = useRef(initialUrl.cohort);
// //     const urlCohortTriesRef = useRef(0);
// //     useEffect(() => {
// //         const want = urlCohortRef.current;
// //         if (want) {
// //             if (cohortId === want) {
// //                 urlCohortRef.current = '';
// //             } else if (cohorts.length > 0 && !cohorts.some(c => c.id === want)) {
// //                 urlCohortRef.current = '';
// //             } else if (urlCohortTriesRef.current < 6) {
// //                 urlCohortTriesRef.current += 1;
// //                 try { onCohortChange?.(want); } catch (err) { console.error('[CommunityHub] onCohortChange threw:', err); }
// //                 return;
// //             } else {
// //                 urlCohortRef.current = '';
// //             }
// //         }
// //         if (cohortId && cohortId !== localCohortId) setLocalCohortId(cohortId);
// //         // eslint-disable-next-line react-hooks/exhaustive-deps
// //     }, [cohortId, cohorts]);

// //     useEffect(() => {
// //         if (cohorts.length === 0) return;
// //         const ids = cohorts.map(c => c.id);
// //         if (ids.includes(effectiveCohortId)) return;
// //         const target = ids.includes(cohortId) ? cohortId : ids[0];
// //         dlog('cohort not in list, correcting →', target);
// //         urlChannelRef.current = '';
// //         urlDmRef.current = '';
// //         urlCohortRef.current = '';
// //         setLocalCohortId(target);
// //         if (target !== cohortId) { try { onCohortChange?.(target); } catch { /* ignore */ } }
// //         // eslint-disable-next-line react-hooks/exhaustive-deps
// //     }, [cohorts, effectiveCohortId, cohortId]);

// //     const myName = safeName(user.fullName, user.uid);
// //     const isStaff = STAFF_ROLES.includes(user.role?.toLowerCase());

// //     /* ── Core data state ── */
// //     const [channels, setChannels] = useState<Channel[]>([]);
// //     const [channelsStatus, setChannelsStatus] = useState<LoadStatus>('loading');
// //     const [channelsRetryNonce, setChannelsRetryNonce] = useState(0);
// //     const channelsRef = useRef<Channel[]>([]);
// //     useEffect(() => { channelsRef.current = channels; }, [channels]);

// //     const [activeChannel, setActiveChannel] = useState<string>('');
// //     const [activeDmUser, setActiveDmUser] = useState<Person | null>(null);

// //     const PAGE_SIZE = 35;
// //     const [liveMessages, setLiveMessages] = useState<ChatMessage[]>([]);
// //     const [olderMessages, setOlderMessages] = useState<ChatMessage[]>([]);
// //     const [isLoadingOlder, setIsLoadingOlder] = useState(false);
// //     const [hasMoreHistory, setHasMoreHistory] = useState(false);
// //     const oldestCursorRef = useRef<QueryDocumentSnapshot | null>(null);
// //     const loadingOlderLockRef = useRef(false);
// //     const scrollRestoreRef = useRef<{ prevHeight: number; prevTop: number } | null>(null);

// //     const messages = useMemo(() => {
// //         if (olderMessages.length === 0) return liveMessages;
// //         const liveIds = new Set(liveMessages.map(m => m.id));
// //         const filteredOlder = olderMessages.filter(m => !liveIds.has(m.id));
// //         return [...filteredOlder, ...liveMessages];
// //     }, [olderMessages, liveMessages]);

// //     const [feedStatus, setFeedStatus] = useState<LoadStatus>('loading');
// //     const [feedRetryNonce, setFeedRetryNonce] = useState(0);

// //     const [rosterStatus, setRosterStatus] = useState<LoadStatus>('loading');
// //     const [rosterRetryNonce, setRosterRetryNonce] = useState(0);
// //     const [cohortUsers, setCohortUsers] = useState<Person[]>([]);
// //     const [cohortStaff, setCohortStaff] = useState<Person[]>([]);
// //     const [staffLoaded, setStaffLoaded] = useState(false);
// //     const rosterLoadedAtRef = useRef(0);
// //     const [rosterPartial, setRosterPartial] = useState(false);

// //     const [unreadStubs, setUnreadStubs] = useState<UnreadStub[]>([]);
// //     const [bgEnabled, setBgEnabled] = useState(false);
// //     const [readTick, setReadTick] = useState(0);
// //     const [onlineUserIds, setOnlineUserIds] = useState<Set<string>>(new Set());

// //     /* ── Composer state ── */
// //     const [hasDraft, setHasDraft] = useState(false);
// //     const [draftPreviewUrl, setDraftPreviewUrl] = useState<string | null>(null);
// //     const [dismissedPreviewUrls, setDismissedPreviewUrls] = useState<Set<string>>(new Set());
// //     const [isSending, setIsSending] = useState(false);
// //     const [replyingTo, setReplyingTo] = useState<ChatMessage | null>(null);
// //     const [stagedAttachment, setStagedAttachment] = useState<File | null>(null);
// //     const [isUploadingAttachment, setIsUploadingAttachment] = useState(false);
// //     const [uploadProgress, setUploadProgress] = useState(0);
// //     const [attachmentError, setAttachmentError] = useState<string | null>(null);
// //     const [mentionSearch, setMentionSearch] = useState<string | null>(null);
// //     const [showEmojiPopover, setShowEmojiPopover] = useState(false);
// //     const [activeFormats, setActiveFormats] = useState({
// //         bold: false, italic: false, strike: false, ul: false, ol: false, quote: false, code: false, codeBlock: false,
// //     });
// //     const [mentionSelectedIdx, setMentionSelectedIdx] = useState(0);

// //     /* ── UI & Profile Drawer state ── */
// //     const [isChatFullscreen, setIsChatFullscreen] = useState(false);
// //     const [inspectedPerson, setInspectedPerson] = useState<Person | null>(null);
// //     const [dmSearch, setDmSearch] = useState(initialUrl.q);
// //     const [showJump, setShowJump] = useState(false);
// //     const [channelsCollapsed, setChannelsCollapsed] = useState(false);
// //     const [dmsCollapsed, setDmsCollapsed] = useState(false);
// //     const [dmVisibleCount, setDmVisibleCount] = useState(DM_PAGE_SIZE);

// //     const [showCreateModal, setShowCreateModal] = useState(false);
// //     const [newChannelName, setNewChannelName] = useState('');
// //     const [isNewChannelPrivate, setIsNewChannelPrivate] = useState(false);
// //     const [isCreatingChannel, setIsCreatingChannel] = useState(false);
// //     const [selectedMembers, setSelectedMembers] = useState<string[]>([]);

// //     const [showManageMembersModal, setShowManageMembersModal] = useState(false);
// //     const [memberSearchQuery, setMemberSearchQuery] = useState('');
// //     const [memberFilterTab, setMemberFilterTab] = useState<'all' | 'in_channel' | 'available'>('all');
// //     const [updatingMemberId, setUpdatingMemberId] = useState<string | null>(null);

// //     const [forwardingMsg, setForwardingMsg] = useState<ChatMessage | null>(null);
// //     const [previewFile, setPreviewFile] = useState<AttachmentItem | null>(null);
// //     const [activeCodeModal, setActiveCodeModal] = useState<{ code: string; language: string; lineCount: number } | null>(null);

// //     const [showSnippetModal, setShowSnippetModal] = useState(false);
// //     const [snippetLanguage, setSnippetLanguage] = useState('html');
// //     const [snippetCode, setSnippetCode] = useState('');
// //     const [snippetComment, setSnippetComment] = useState('');

// //     useEffect(() => {
// //         if (!isChatFullscreen) return;
// //         const prevOverflow = document.body.style.overflow;
// //         document.body.style.overflow = 'hidden';

// //         const onKeyDown = (e: KeyboardEvent) => {
// //             if (
// //                 e.key === 'Escape' &&
// //                 !showCreateModal && !showManageMembersModal && !forwardingMsg &&
// //                 !showSnippetModal && !activeCodeModal && !previewFile
// //             ) {
// //                 setIsChatFullscreen(false);
// //             }
// //         };
// //         window.addEventListener('keydown', onKeyDown);
// //         return () => {
// //             document.body.style.overflow = prevOverflow;
// //             window.removeEventListener('keydown', onKeyDown);
// //         };
// //     }, [isChatFullscreen, showCreateModal, showManageMembersModal, forwardingMsg, showSnippetModal, activeCodeModal, previewFile]);

// //     /* ── Unread state ── */
// //     const [unreadIds, setUnreadIds] = useState<Set<string>>(new Set());
// //     const [initialUnreadId, setInitialUnreadId] = useState<string | null>(null);
// //     const [unreadAboveCount, setUnreadAboveCount] = useState(0);
// //     const [unreadBelowCount, setUnreadBelowCount] = useState(0);

// //     /* ── Refs ── */
// //     const fileInputRef = useRef<HTMLInputElement>(null);
// //     const feedContainerRef = useRef<HTMLDivElement>(null);
// //     const editorRef = useRef<HTMLDivElement>(null);
// //     const mentionRangeRef = useRef<{ node: Text; start: number; end: number } | null>(null);
// //     const messageElementsRef = useRef(new Map<string, HTMLDivElement>());
// //     const activeChannelRef = useRef<string>(activeChannel);
// //     useEffect(() => { activeChannelRef.current = activeChannel; }, [activeChannel]);
// //     const nearBottomRef = useRef(true);
// //     const initialScrollPendingRef = useRef(true);
// //     const prevLastIdRef = useRef<string | null>(null);
// //     const scrollRafRef = useRef<number | null>(null);
// //     const lastSendAtRef = useRef(0);
// //     const dmCreatedRef = useRef<Set<string>>(new Set());
// //     const syncedCohortsRef = useRef<Set<string>>(new Set());

// //     /* ── Derived ── */
// //     const activeCohortName = useMemo(
// //         () => cohorts.find(c => c.id === effectiveCohortId)?.name || `Cohort #${effectiveCohortId.slice(0, 8).toUpperCase()}`,
// //         [cohorts, effectiveCohortId]
// //     );
// //     const activeChannelData = channels.find(c => c.id === activeChannel);
// //     const rosterReady = rosterStatus === 'ready';
// //     const feedReady = feedStatus === 'ready';
// //     const visibleChannels = useMemo(() => channels.filter(c => !c.isDirect), [channels]);

// //     const allMentionableUsers = useMemo(() => {
// //         const seen = new Set<string>();
// //         const out: Person[] = [];
// //         [...cohortStaff, ...cohortUsers].forEach(p => {
// //             if (p.uid === user.uid || seen.has(p.uid)) return;
// //             seen.add(p.uid);
// //             out.push(p);
// //         });
// //         return out;
// //     }, [cohortStaff, cohortUsers, user.uid]);

// //     const personByUid = useMemo(() => {
// //         const m = new Map<string, Person>();
// //         allMentionableUsers.forEach(p => m.set(p.uid, p));
// //         const selfProf = profileCache.get(user.uid);
// //         m.set(user.uid, {
// //             uid: user.uid,
// //             fullName: myName,
// //             role: user.role || 'learner',
// //             photoURL: selfProf?.photoURL,
// //             bio: selfProf?.bio,
// //             email: selfProf?.email,
// //         });
// //         return m;
// //     }, [allMentionableUsers, user.uid, user.role, myName]);

// //     const nameByUid = useMemo(() => {
// //         const m = new Map<string, string>();
// //         allMentionableUsers.forEach(p => m.set(p.uid, p.fullName));
// //         return m;
// //     }, [allMentionableUsers]);

// //     const photoByUid = useMemo(() => {
// //         const m = new Map<string, string>();
// //         personByUid.forEach((p, uid) => { if (p.photoURL) m.set(uid, p.photoURL); });
// //         return m;
// //     }, [personByUid]);

// //     const filteredMentionUsers = useMemo(
// //         () => (mentionSearch !== null && rosterReady)
// //             ? allMentionableUsers.filter(u => u.fullName.toLowerCase().includes(mentionSearch.toLowerCase())).slice(0, 8)
// //             : [],
// //         [mentionSearch, allMentionableUsers, rosterReady]
// //     );

// //     const cohortMemberCount = allMentionableUsers.length + 1;
// //     const cohortOnlineCount = useMemo(() => {
// //         const ids = new Set<string>(allMentionableUsers.map(u => u.uid));
// //         ids.add(user.uid);
// //         let n = 0;
// //         onlineUserIds.forEach(id => { if (ids.has(id)) n++; });
// //         return n;
// //     }, [onlineUserIds, allMentionableUsers, user.uid]);

// //     const filteredDmUsers = useMemo(() => {
// //         const q = dmSearch.trim().toLowerCase();
// //         return q ? allMentionableUsers.filter(u => u.fullName.toLowerCase().includes(q)) : allMentionableUsers;
// //     }, [allMentionableUsers, dmSearch]);

// //     /* ── Read-timestamp helpers ── */
// //     const readMapKey = `mlab_last_read_${user.uid}`;
// //     const loadReadMap = (key: string): Record<string, number> => {
// //         try { return JSON.parse(localStorage.getItem(key) || '{}') || {}; } catch { return {}; }
// //     };
// //     const lastReadRef = useRef<Record<string, number> | null>(null);
// //     if (lastReadRef.current === null) lastReadRef.current = loadReadMap(readMapKey);
// //     useEffect(() => { lastReadRef.current = loadReadMap(readMapKey); setReadTick(t => t + 1); }, [readMapKey]);
// //     const persistTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

// //     const getLastReadTimestamp = useCallback((channelId: string): number => lastReadRef.current?.[channelId] || 0, []);

// //     const setLastReadTimestamp = useCallback((channelId: string, time: number) => {
// //         const map = lastReadRef.current!;
// //         if ((map[channelId] || 0) >= time - 1000) return;
// //         map[channelId] = time;
// //         setReadTick(t => t + 1);
// //         if (persistTimerRef.current) clearTimeout(persistTimerRef.current);
// //         persistTimerRef.current = setTimeout(() => {
// //             try { localStorage.setItem(readMapKey, JSON.stringify(map)); } catch { /* ignore */ }
// //         }, 600);
// //     }, [readMapKey]);

// //     useEffect(() => () => { if (persistTimerRef.current) clearTimeout(persistTimerRef.current); }, []);

// //     const unreadByChannel = useMemo(() => {
// //         const map = lastReadRef.current || {};
// //         const counts: Record<string, number> = {};
// //         unreadStubs.forEach(m => {
// //             if (m.senderId === user.uid) return;
// //             if (m.ms > (map[m.channelId] || 0)) counts[m.channelId] = (counts[m.channelId] || 0) + 1;
// //         });
// //         return counts;
// //         // eslint-disable-next-line react-hooks/exhaustive-deps
// //     }, [unreadStubs, readTick, user.uid]);

// //     const scrollToBottom = useCallback((smooth = true) => {
// //         const el = feedContainerRef.current;
// //         if (el) el.scrollTo({ top: el.scrollHeight, behavior: smooth ? 'smooth' : 'auto' });
// //     }, []);

// //     const getDmChannelId = useCallback((targetUid: string) => {
// //         const sorted = [user.uid, targetUid].sort();
// //         return `dm_${sorted[0]}_${sorted[1]}`;
// //     }, [user.uid]);

// //     /* ============================================================
// //        EFFECTS
// //        ============================================================ */

// //     useEffect(() => {
// //         if (!user.uid) return;
// //         getProfiles([user.uid]).catch(() => { });
// //         const presenceRef = doc(db, 'presence', user.uid);
// //         const mark = (isOnline: boolean) => {
// //             setDoc(presenceRef, {
// //                 isOnline,
// //                 lastActiveAt: serverTimestamp(),
// //                 cohortId: effectiveCohortId || ''
// //             }, { merge: true }).catch(() => { });
// //         };
// //         mark(true);
// //         const interval = setInterval(() => { if (document.visibilityState === 'visible') mark(true); }, PRESENCE_HEARTBEAT_MS);
// //         const onVis = () => mark(document.visibilityState === 'visible');
// //         const onUnload = () => mark(false);
// //         window.addEventListener('beforeunload', onUnload);
// //         document.addEventListener('visibilitychange', onVis);
// //         return () => {
// //             clearInterval(interval);
// //             mark(false);
// //             window.removeEventListener('beforeunload', onUnload);
// //             document.removeEventListener('visibilitychange', onVis);
// //         };
// //     }, [user.uid, effectiveCohortId]);

// //     useEffect(() => {
// //         if (!rosterReady) return;
// //         let cancelled = false;
// //         const poll = async () => {
// //             if (document.visibilityState !== 'visible') return;
// //             try {
// //                 const snap = await timed('presence', getDocs(query(collection(db, 'presence'), where('isOnline', '==', true))), 10000);
// //                 if (cancelled) return;
// //                 const now = Date.now();
// //                 const set = new Set<string>();
// //                 snap.docs.forEach(d => {
// //                     const la = d.get('lastActiveAt');
// //                     if (!la || now - toMs(la) < PRESENCE_STALE_MS) set.add(d.id);
// //                 });
// //                 setOnlineUserIds(prev => (sameSet(prev, set) ? prev : set));
// //             } catch { /* presence is non-critical */ }
// //         };
// //         poll();
// //         const interval = setInterval(poll, PRESENCE_POLL_MS);
// //         const onVis = () => { if (document.visibilityState === 'visible') poll(); };
// //         document.addEventListener('visibilitychange', onVis);
// //         return () => { cancelled = true; clearInterval(interval); document.removeEventListener('visibilitychange', onVis); };
// //     }, [rosterReady]);

// //     useEffect(() => {
// //         if (unreadIds.size === 0 && initialUnreadId !== null) {
// //             const t = setTimeout(() => setInitialUnreadId(null), 1500);
// //             return () => clearTimeout(t);
// //         }
// //     }, [unreadIds.size, initialUnreadId]);

// //     useLayoutEffect(() => {
// //         dlog('reset for cohort', effectiveCohortId);
// //         const cachedRoster = rosterCache.get(effectiveCohortId);
// //         const cachedStaff = staffCache.get(effectiveCohortId);

// //         setActiveChannel(
// //             urlDmRef.current ? '' : (urlChannelRef.current || (effectiveCohortId ? `${effectiveCohortId}_general` : ''))
// //         );
// //         setActiveDmUser(null);
// //         setInspectedPerson(null);
// //         setChannels([]);
// //         setChannelsStatus('loading');
// //         setCohortUsers(cachedRoster ? cachedRoster.members : []);
// //         setRosterStatus(cachedRoster ? 'ready' : 'loading');
// //         setRosterPartial(false);
// //         setCohortStaff(cachedStaff ? cachedStaff.staff : []);
// //         setStaffLoaded(!!cachedStaff);
// //         setUnreadStubs([]);
// //         setBgEnabled(false);
// //         setLiveMessages([]);
// //         setOlderMessages([]);
// //         setFeedStatus('loading');
// //         setUnreadIds(new Set());
// //         setInitialUnreadId(null);
// //         setUnreadAboveCount(0);
// //         setUnreadBelowCount(0);
// //         setReplyingTo(null);
// //         setDmSearch('');
// //         setDmVisibleCount(DM_PAGE_SIZE);
// //         initialScrollPendingRef.current = true;
// //         prevLastIdRef.current = null;
// //     }, [effectiveCohortId]);

// //     useEffect(() => { setDmVisibleCount(DM_PAGE_SIZE); }, [dmSearch]);

// //     useEffect(() => {
// //         const t = setTimeout(() => setBgEnabled(true), 4000);
// //         return () => clearTimeout(t);
// //     }, [effectiveCohortId]);

// //     useEffect(() => {
// //         const t = setTimeout(() => {
// //             const pendingChannel = urlChannelRef.current;
// //             const pendingDm = urlDmRef.current;
// //             writeHubUrlParams({
// //                 cohort: effectiveCohortId,
// //                 channel: pendingChannel
// //                     || (!pendingDm && !activeDmUser && activeChannel && !activeChannel.startsWith('dm_') ? activeChannel : ''),
// //                 dm: pendingDm || (activeDmUser ? activeDmUser.uid : ''),
// //                 q: dmSearch,
// //             });
// //         }, 250);
// //         return () => clearTimeout(t);
// //     }, [effectiveCohortId, activeChannel, activeDmUser, dmSearch]);

// //     const accessibleChannelIdsKey = useMemo(
// //         () => channels.map(c => c.id).sort().join(','),
// //         [channels]
// //     );

// //     useEffect(() => {
// //         if (!effectiveCohortId || !bgEnabled || !accessibleChannelIdsKey) {
// //             setUnreadStubs([]);
// //             return;
// //         }
// //         const channelIds = accessibleChannelIdsKey.split(',').filter(Boolean);
// //         if (channelIds.length === 0) return;

// //         let cancelled = false;
// //         const stubsByChunk = new Map<number, UnreadStub[]>();
// //         const unsubs: Array<() => void> = [];

// //         const emitMerged = () => {
// //             if (cancelled) return;
// //             const merged: UnreadStub[] = [];
// //             stubsByChunk.forEach(list => merged.push(...list));
// //             setUnreadStubs(merged);
// //         };

// //         chunk(channelIds, 30).forEach((idsChunk, idx) => {
// //             const q = query(
// //                 collection(db, 'community_messages'),
// //                 where('cohortId', '==', effectiveCohortId),
// //                 where('channelId', 'in', idsChunk),
// //                 limit(150)
// //             );
// //             const unsub = onSnapshot(q, snap => {
// //                 stubsByChunk.set(idx, snap.docs.map(d => ({
// //                     channelId: d.get('channelId') as string,
// //                     senderId: d.get('senderId') as string,
// //                     ms: toMs(d.get('createdAt')),
// //                 })));
// //                 emitMerged();
// //             }, err => {
// //                 console.warn('[CommunityHub] unread chunk skipped:', err?.message);
// //             });
// //             unsubs.push(unsub);
// //         });

// //         return () => {
// //             cancelled = true;
// //             unsubs.forEach(fn => fn());
// //         };
// //     }, [effectiveCohortId, bgEnabled, accessibleChannelIdsKey]);

// //     // Channels
// //     useEffect(() => {
// //         if (!effectiveCohortId) return;
// //         let cancelled = false;
// //         setChannelsStatus(prev => (channelsRef.current.length > 0 ? prev : 'loading'));

// //         const watchdog = setTimeout(() => {
// //             if (!cancelled) setChannelsStatus(prev => (prev === 'loading' ? 'timeout' : prev));
// //         }, LOAD_TIMEOUT_MS);

// //         const publicMap = new Map<string, Channel>();
// //         const memberMap = new Map<string, Channel>();
// //         let publicLoaded = false;
// //         let memberLoaded = false;

// //         const reconcile = () => {
// //             if (cancelled || !publicLoaded || !memberLoaded) return;
// //             const merged = new Map<string, Channel>([...publicMap, ...memberMap]);
// //             const accessible = Array.from(merged.values()).filter(c =>
// //                 c.isDirect
// //                     ? !!c.members?.includes(user.uid)
// //                     : (!c.isPrivate || !!c.members?.includes(user.uid) || isStaff)
// //             );

// //             if (!accessible.some(c => c.name.trim().toLowerCase() === 'general')) {
// //                 setDoc(doc(db, 'community_channels', `${effectiveCohortId}_general`), {
// //                     cohortId: effectiveCohortId, name: 'general', isPrivate: false, isDirect: false, members: [], createdBy: 'system', createdAt: serverTimestamp()
// //                 }, { merge: true }).catch(() => { });

// //                 accessible.unshift({
// //                     id: `${effectiveCohortId}_general`,
// //                     name: 'general',
// //                     isPrivate: false,
// //                     isDirect: false,
// //                     members: [],
// //                     createdBy: 'system',
// //                 });
// //             }

// //             clearTimeout(watchdog);
// //             accessible.sort((a, b) => collator.compare(a.name, b.name));
// //             const dedupByName = new Map<string, Channel>();
// //             accessible.forEach(ch => {
// //                 const key = ch.isDirect ? ch.id : ch.name.trim().toLowerCase();
// //                 const prev = dedupByName.get(key);
// //                 if (!prev || ch.id === `${effectiveCohortId}_general`) {
// //                     dedupByName.set(key, ch);
// //                 }
// //             });
// //             const finalChannels = Array.from(dedupByName.values()).sort((a, b) => collator.compare(a.name, b.name));
// //             setChannels(finalChannels);
// //             setChannelsStatus('ready');

// //             const current = activeChannelRef.current;
// //             if (!accessible.some(c => c.id === current) && !current.startsWith('dm_') && !urlDmRef.current) {
// //                 const general = accessible.find(c => c.name === 'general');
// //                 setActiveChannel(general ? general.id : (accessible[0]?.id || ''));
// //             }
// //             urlChannelRef.current = '';
// //         };

// //         const onErr = (err: any) => {
// //             if (cancelled) return;
// //             clearTimeout(watchdog);
// //             console.error('[CommunityHub] channels failed:', err?.message);
// //             setChannelsStatus('error');
// //         };

// //         const unsubPublic = onSnapshot(
// //             query(
// //                 collection(db, 'community_channels'),
// //                 where('cohortId', '==', effectiveCohortId),
// //                 where('isPrivate', '==', false)
// //             ),
// //             snap => {
// //                 publicMap.clear();
// //                 snap.docs.forEach(d => publicMap.set(d.id, { id: d.id, ...d.data() } as Channel));
// //                 publicLoaded = true;
// //                 reconcile();
// //             },
// //             onErr
// //         );

// //         const unsubMember = onSnapshot(
// //             query(
// //                 collection(db, 'community_channels'),
// //                 where('cohortId', '==', effectiveCohortId),
// //                 where('members', 'array-contains', user.uid)
// //             ),
// //             snap => {
// //                 memberMap.clear();
// //                 snap.docs.forEach(d => memberMap.set(d.id, { id: d.id, ...d.data() } as Channel));
// //                 memberLoaded = true;
// //                 reconcile();
// //             },
// //             onErr
// //         );

// //         return () => {
// //             cancelled = true;
// //             clearTimeout(watchdog);
// //             unsubPublic();
// //             unsubMember();
// //         };
// //     }, [effectiveCohortId, user.uid, isStaff, channelsRetryNonce]);

// //     // Cohort staff
// //     useEffect(() => {
// //         if (!effectiveCohortId) return;
// //         const cached = staffCache.get(effectiveCohortId);
// //         if (cached && Date.now() - cached.at < ROSTER_TTL_MS) return;
// //         let cancelled = false;
// //         loadStaff(effectiveCohortId)
// //             .then(staff => {
// //                 if (cancelled) return;
// //                 staffCache.set(effectiveCohortId, { staff, at: Date.now() });
// //                 setCohortStaff(staff);
// //             })
// //             .catch(err => console.warn('[CommunityHub] staff fetch failed:', err?.message))
// //             .finally(() => { if (!cancelled) setStaffLoaded(true); });
// //         return () => { cancelled = true; };
// //     }, [effectiveCohortId]);

// //     // Active channel messages
// //     useEffect(() => {
// //         if (!effectiveCohortId || !activeChannel) {
// //             setLiveMessages([]);
// //             setOlderMessages([]);
// //             setHasMoreHistory(false);
// //             oldestCursorRef.current = null;
// //             setUnreadIds(new Set());
// //             setInitialUnreadId(null);
// //             return;
// //         }
// //         let cancelled = false;
// //         setFeedStatus('loading');
// //         setLiveMessages([]);
// //         setOlderMessages([]);
// //         setHasMoreHistory(false);
// //         oldestCursorRef.current = null;
// //         loadingOlderLockRef.current = false;
// //         scrollRestoreRef.current = null;
// //         setUnreadIds(new Set());
// //         setInitialUnreadId(null);
// //         setUnreadAboveCount(0);
// //         setUnreadBelowCount(0);
// //         initialScrollPendingRef.current = true;
// //         prevLastIdRef.current = null;
// //         nearBottomRef.current = true;
// //         setShowJump(false);

// //         const watchdog = setTimeout(() => {
// //             if (!cancelled) setFeedStatus(prev => (prev === 'loading' ? 'timeout' : prev));
// //         }, LOAD_TIMEOUT_MS);

// //         const q = query(
// //             collection(db, 'community_messages'),
// //             where('cohortId', '==', effectiveCohortId),
// //             where('channelId', '==', activeChannel),
// //             orderBy('createdAt', 'desc'),
// //             limit(PAGE_SIZE)
// //         );

// //         let firstSnapshot = true;
// //         const unsub = onSnapshot(q, snapshot => {
// //             if (cancelled) return;
// //             clearTimeout(watchdog);
// //             const lastRead = getLastReadTimestamp(activeChannel);
// //             const docs = snapshot.docs;
// //             const chronological = (docs.map(d => ({ id: d.id, ...d.data() })) as ChatMessage[]).reverse();

// //             if (firstSnapshot) {
// //                 oldestCursorRef.current = docs.length > 0 ? docs[docs.length - 1] : null;
// //                 setHasMoreHistory(docs.length === PAGE_SIZE);
// //             }

// //             const unread = new Set<string>();
// //             let firstUnread: string | null = null;
// //             chronological.forEach(m => {
// //                 if (m.senderId !== user.uid && getMsgTimeMs(m) > lastRead) {
// //                     unread.add(m.id);
// //                     if (!firstUnread) firstUnread = m.id;
// //                 }
// //             });

// //             setLiveMessages(chronological);
// //             setUnreadIds(unread);
// //             if (firstSnapshot) setInitialUnreadId(firstUnread);
// //             setFeedStatus('ready');
// //             if (firstSnapshot) { setBgEnabled(true); firstSnapshot = false; }
// //         }, err => {
// //             if (cancelled) return;
// //             clearTimeout(watchdog);
// //             console.error('[CommunityHub] messages failed:', err?.message);
// //             setFeedStatus('error');
// //         });

// //         return () => { cancelled = true; clearTimeout(watchdog); unsub(); };
// //         // eslint-disable-next-line react-hooks/exhaustive-deps
// //     }, [effectiveCohortId, activeChannel, feedRetryNonce]);

// //     const loadOlderMessages = useCallback(async () => {
// //         if (
// //             !effectiveCohortId ||
// //             !activeChannel ||
// //             !hasMoreHistory ||
// //             !oldestCursorRef.current ||
// //             loadingOlderLockRef.current
// //         ) return;

// //         loadingOlderLockRef.current = true;
// //         setIsLoadingOlder(true);

// //         try {
// //             const q = query(
// //                 collection(db, 'community_messages'),
// //                 where('cohortId', '==', effectiveCohortId),
// //                 where('channelId', '==', activeChannel),
// //                 orderBy('createdAt', 'desc'),
// //                 startAfter(oldestCursorRef.current),
// //                 limit(PAGE_SIZE)
// //             );
// //             const snap = await getDocs(q);
// //             const docs = snap.docs;

// //             if (docs.length > 0) {
// //                 oldestCursorRef.current = docs[docs.length - 1];
// //                 const olderBatch = (docs.map(d => ({ id: d.id, ...d.data() })) as ChatMessage[]).reverse();

// //                 const el = feedContainerRef.current;
// //                 if (el) {
// //                     scrollRestoreRef.current = { prevHeight: el.scrollHeight, prevTop: el.scrollTop };
// //                 }
// //                 setOlderMessages(prev => [...olderBatch, ...prev]);
// //             }
// //             setHasMoreHistory(docs.length === PAGE_SIZE);
// //         } catch (err) {
// //             console.error('[CommunityHub] failed to load older messages:', err);
// //         } finally {
// //             loadingOlderLockRef.current = false;
// //             setIsLoadingOlder(false);
// //         }
// //     }, [effectiveCohortId, activeChannel, hasMoreHistory]);

// //     useLayoutEffect(() => {
// //         const pending = scrollRestoreRef.current;
// //         const el = feedContainerRef.current;
// //         if (pending && el) {
// //             const delta = el.scrollHeight - pending.prevHeight;
// //             el.scrollTop = pending.prevTop + delta;
// //             scrollRestoreRef.current = null;
// //         }
// //     }, [olderMessages]);

// //     useLayoutEffect(() => {
// //         if (feedStatus !== 'ready') return;
// //         const last = messages[messages.length - 1];
// //         if (initialScrollPendingRef.current) {
// //             scrollToBottom(false);
// //             initialScrollPendingRef.current = false;
// //         } else if (last && last.id !== prevLastIdRef.current && (nearBottomRef.current || last.senderId === user.uid)) {
// //             scrollToBottom(true);
// //         }
// //         prevLastIdRef.current = last?.id ?? null;
// //     }, [messages, feedStatus, scrollToBottom, user.uid]);

// //     // Real-time POPIA-safe Roster Listener (with explicit console diagnostics)
// //     useEffect(() => {
// //         if (!effectiveCohortId) {
// //             console.warn('[CommunityHub DEBUG] Aborted roster fetch: effectiveCohortId is empty');
// //             return;
// //         }
// //         let cancelled = false;
// //         const cached = rosterCache.get(effectiveCohortId);
// //         if (!cached) setRosterStatus('loading');

// //         console.groupCollapsed(`[CommunityHub DEBUG] Roster init for cohort="${effectiveCohortId}" | caller="${user.uid}" (${user.role})`);
// //         console.log('myName:', myName, '| isStaff:', isStaff, '| cachedRosterCount:', cached?.members?.length ?? 0);
// //         console.groupEnd();

// //         const membersMap = new Map<string, Person>();
// //         let pendingSources = 4;
// //         const markSourceDone = (sourceName: string) => {
// //             if (pendingSources > 0) pendingSources -= 1;
// //             console.log(`[CommunityHub DEBUG] Source "${sourceName}" settled. Remaining sources: ${pendingSources}, current membersMap size: ${membersMap.size}`);
// //         };

// //         const publishRoster = async (triggerSource: string) => {
// //             if (cancelled) return;
// //             const candidateIds = Array.from(membersMap.keys()).filter(uid => uid !== user.uid);
// //             console.log(`[CommunityHub DEBUG] publishRoster("${triggerSource}") -> candidateIds (${candidateIds.length}):`, candidateIds);

// //             if (candidateIds.length > 0) {
// //                 try {
// //                     const profiles = await getProfiles(candidateIds);
// //                     console.log(`[CommunityHub DEBUG] getProfiles resolved ${profiles.size}/${candidateIds.length} profiles:`, Array.from(profiles.entries()));
// //                     if (cancelled) return;
// //                     candidateIds.forEach(uid => {
// //                         const existing = membersMap.get(uid)!;
// //                         const prof = profiles.get(uid);
// //                         membersMap.set(uid, {
// //                             ...existing,
// //                             fullName: safeName(prof?.name || existing.fullName, uid),
// //                             role: prof?.role || existing.role || 'learner',
// //                             photoURL: prof?.photoURL || existing.photoURL,
// //                             bio: prof?.bio || existing.bio,
// //                             email: prof?.email || existing.email,
// //                         });
// //                     });
// //                 } catch (err: any) {
// //                     console.error('[CommunityHub DEBUG] getProfiles error:', err?.code, err?.message);
// //                 }
// //             }

// //             const finalList = Array.from(membersMap.values())
// //                 .filter(p => p.uid !== user.uid)
// //                 .sort((a, b) => collator.compare(a.fullName, b.fullName));

// //             console.log(`[CommunityHub DEBUG] Final published roster (${finalList.length} members):`, finalList);

// //             if (finalList.length > 0 || pendingSources === 0) {
// //                 const at = Date.now();
// //                 rosterCache.set(effectiveCohortId, { members: finalList, at });
// //                 rosterLoadedAtRef.current = at;
// //                 setCohortUsers(finalList);
// //                 setRosterStatus('ready');
// //                 setRosterPartial(false);
// //             }
// //         };

// //         // 0. Register caller into POPIA-safe publicProfiles + cohort_roster
// //         if (user.uid && myName) {
// //             getDoc(doc(db, 'users', user.uid))
// //                 .then(selfProfileSnap => {
// //                     if (cancelled) return;
// //                     const selfData = selfProfileSnap.exists() ? selfProfileSnap.data() : {};
// //                     const safePhoto = isSafeHttpUrl(selfData?.photoURL) ? selfData.photoURL : null;
// //                     const safeBio = selfData?.bio ? redactDigits(String(selfData.bio)).slice(0, 280) : '';
// //                     const linkedLearnerId = String(selfData?.learnerId || selfData?.idNumber || '').trim();
// //                     const userCohortIds = Array.from(new Set([
// //                         effectiveCohortId,
// //                         ...(Array.isArray(selfData?.cohortIds) ? selfData.cohortIds : []),
// //                         ...(selfData?.cohortId ? [selfData.cohortId] : []),
// //                         ...cohorts.map(c => c.id),
// //                     ].filter(Boolean)));

// //                     console.log('[CommunityHub DEBUG] Self user doc:', { exists: selfProfileSnap.exists(), linkedLearnerId, userCohortIds });

// //                     const projectionPayload = {
// //                         displayName: myName,
// //                         role: user.role || 'learner',
// //                         cohortIds: userCohortIds,
// //                         ...(safePhoto ? { photoURL: safePhoto } : {}),
// //                         ...(safeBio ? { bio: safeBio } : {}),
// //                         ...(linkedLearnerId ? { learnerId: linkedLearnerId } : {}),
// //                         updatedAt: serverTimestamp(),
// //                     };

// //                     setDoc(doc(db, 'publicProfiles', user.uid), projectionPayload, { merge: true })
// //                         .then(() => console.log('[CommunityHub DEBUG] Self publicProfiles upsert OK'))
// //                         .catch(e => console.error('[CommunityHub DEBUG] Self publicProfiles upsert FAILED:', e?.code, e?.message));

// //                     setDoc(doc(db, 'cohort_roster', effectiveCohortId, 'members', user.uid), projectionPayload, { merge: true })
// //                         .then(() => console.log('[CommunityHub DEBUG] Self cohort_roster upsert OK'))
// //                         .catch(e => console.error('[CommunityHub DEBUG] Self cohort_roster upsert FAILED:', e?.code, e?.message));
// //                 })
// //                 .catch(e => console.error('[CommunityHub DEBUG] Self users/{uid} read FAILED:', e?.code, e?.message));
// //         }

// //         // 1. Live listener on cohort_roster/{cohortId}/members
// //         const unsubRoster = onSnapshot(
// //             collection(db, 'cohort_roster', effectiveCohortId, 'members'),
// //             snap => {
// //                 console.log(`[CommunityHub DEBUG] [1] cohort_roster snapshot: ${snap.size} docs`, snap.docs.map(d => ({ id: d.id, ...d.data() })));
// //                 snap.docs.forEach(d => {
// //                     if (d.id === user.uid) return;
// //                     const data = d.data();
// //                     membersMap.set(d.id, {
// //                         uid: d.id,
// //                         fullName: safeName(data.displayName || data.fullName || data.name, d.id),
// //                         role: String(data.role || 'learner'),
// //                         photoURL: isSafeHttpUrl(data.photoURL) ? data.photoURL : undefined,
// //                         bio: data.bio ? redactDigits(String(data.bio)) : undefined,
// //                     });
// //                 });
// //                 markSourceDone('cohort_roster');
// //                 publishRoster('cohort_roster');
// //             },
// //             err => {
// //                 console.error('[CommunityHub DEBUG] [1] cohort_roster FAILED:', err?.code, err?.message);
// //                 markSourceDone('cohort_roster (err)');
// //                 publishRoster('cohort_roster (err)');
// //             }
// //         );

// //         // 2. Live listener on publicProfiles where cohortIds contains effectiveCohortId
// //         const unsubPublicCohort = onSnapshot(
// //             query(collection(db, 'publicProfiles'), where('cohortIds', 'array-contains', effectiveCohortId)),
// //             snap => {
// //                 console.log(`[CommunityHub DEBUG] [2] publicProfiles(cohortIds) snapshot: ${snap.size} docs`, snap.docs.map(d => ({ id: d.id, ...d.data() })));
// //                 snap.docs.forEach(d => {
// //                     if (d.id === user.uid) return;
// //                     const pData = d.data();
// //                     membersMap.set(d.id, {
// //                         uid: d.id,
// //                         fullName: safeName(pData.displayName || pData.fullName, d.id),
// //                         role: String(pData.role || 'learner'),
// //                         photoURL: isSafeHttpUrl(pData.photoURL) ? pData.photoURL : undefined,
// //                         bio: pData.bio ? redactDigits(String(pData.bio)) : undefined,
// //                     });
// //                 });
// //                 markSourceDone('publicProfiles(cohortIds)');
// //                 publishRoster('publicProfiles(cohortIds)');
// //             },
// //             err => {
// //                 console.error('[CommunityHub DEBUG] [2] publicProfiles(cohortIds) FAILED:', err?.code, err?.message);
// //                 markSourceDone('publicProfiles (err)');
// //                 publishRoster('publicProfiles (err)');
// //             }
// //         );

// //         // 3. Live listener on enrollments for this cohort
// //         const unsubEnrollments = onSnapshot(
// //             query(collection(db, 'enrollments'), where('cohortId', '==', effectiveCohortId)),
// //             async snap => {
// //                 console.log(`[CommunityHub DEBUG] [3] enrollments snapshot: ${snap.size} docs`, snap.docs.map(d => ({ id: d.id, ...d.data() })));
// //                 const pendingGovIds: string[] = [];
// //                 const pendingMeta = new Map<string, string>();

// //                 snap.docs.forEach(d => {
// //                     const eData = d.data();
// //                     const status = String(eData.status || '').toLowerCase();
// //                     if (status.includes('drop') || status.includes('withdrawn')) return;

// //                     const rawAuthUid = String(eData.authUid || '').trim();
// //                     const rawLearnerId = String(eData.learnerId || '').trim();
// //                     const storedName = String(eData.fullName || eData.learnerName || eData.name || '').trim();

// //                     if (rawAuthUid && !looksLikeGovId(rawAuthUid)) {
// //                         if (rawAuthUid === user.uid) return;
// //                         membersMap.set(rawAuthUid, {
// //                             uid: rawAuthUid,
// //                             fullName: safeName(storedName, rawAuthUid),
// //                             role: 'learner',
// //                         });
// //                     } else if (rawLearnerId && rawLearnerId !== user.uid) {
// //                         pendingGovIds.push(rawLearnerId);
// //                         if (storedName) pendingMeta.set(rawLearnerId, storedName);
// //                     }
// //                 });

// //                 console.log('[CommunityHub DEBUG] [3] enrollments unresolved gov/learnerIds:', pendingGovIds);

// //                 if (pendingGovIds.length > 0) {
// //                     const pubSnaps = await Promise.all(
// //                         chunk(Array.from(new Set(pendingGovIds)), 30).map(idChunk =>
// //                             getDocs(query(collection(db, 'publicProfiles'), where('learnerId', 'in', idChunk)))
// //                                 .catch(e => { console.error('[CommunityHub DEBUG] [3] publicProfiles(learnerId in) error:', e?.code, e?.message); return null; })
// //                         )
// //                     );
// //                     pubSnaps.forEach(s => s?.docs.forEach(d => {
// //                         if (d.id === user.uid) return;
// //                         const pData = d.data();
// //                         const lId = String(pData.learnerId || '').trim();
// //                         membersMap.set(d.id, {
// //                             uid: d.id,
// //                             fullName: safeName(pData.displayName || pData.fullName || pendingMeta.get(lId), d.id),
// //                             role: String(pData.role || 'learner'),
// //                             photoURL: isSafeHttpUrl(pData.photoURL) ? pData.photoURL : undefined,
// //                             bio: pData.bio ? redactDigits(String(pData.bio)) : undefined,
// //                         });
// //                     }));
// //                 }

// //                 markSourceDone('enrollments');
// //                 publishRoster('enrollments');
// //             },
// //             err => {
// //                 console.error('[CommunityHub DEBUG] [3] enrollments FAILED:', err?.code, err?.message);
// //                 markSourceDone('enrollments (err)');
// //                 publishRoster('enrollments (err)');
// //             }
// //         );

// //         // 4. Live listener on cohorts/{cohortId}
// //         const unsubCohort = onSnapshot(
// //             doc(db, 'cohorts', effectiveCohortId),
// //             async snap => {
// //                 try {
// //                     const govIds = new Set<string>();
// //                     if (snap.exists()) {
// //                         const cData = snap.data();
// //                         console.log('[CommunityHub DEBUG] [4] cohorts/{id} snapshot:', {
// //                             id: snap.id,
// //                             name: cData.name,
// //                             learnerIds: cData.learnerIds,
// //                             facilitatorId: cData.facilitatorId,
// //                             supportFacilitatorId: cData.supportFacilitatorId,
// //                             assessorId: cData.assessorId,
// //                             moderatorId: cData.moderatorId,
// //                         });

// //                         const rawIds: string[] = Array.isArray(cData.learnerIds) ? cData.learnerIds : [];
// //                         rawIds.forEach(rawId => {
// //                             const val = String(rawId || '').trim();
// //                             if (!val || val === user.uid) return;
// //                             if (looksLikeGovId(val)) {
// //                                 govIds.add(val);
// //                             } else if (!membersMap.has(val)) {
// //                                 membersMap.set(val, { uid: val, fullName: safeName('', val), role: 'learner' });
// //                             }
// //                         });

// //                         [
// //                             { id: cData.facilitatorId, role: 'facilitator' },
// //                             { id: cData.supportFacilitatorId, role: 'facilitator' },
// //                             { id: cData.assessorId, role: 'assessor' },
// //                             { id: cData.moderatorId, role: 'moderator' },
// //                         ].forEach(({ id, role }) => {
// //                             const uid = String(id || '').trim();
// //                             if (!uid || uid === user.uid || membersMap.has(uid)) return;
// //                             membersMap.set(uid, { uid, fullName: safeName('', uid), role });
// //                         });
// //                     } else {
// //                         console.warn('[CommunityHub DEBUG] [4] cohorts/{id} does NOT exist:', effectiveCohortId);
// //                     }

// //                     console.log('[CommunityHub DEBUG] [4] govIds extracted from cohort.learnerIds:', Array.from(govIds));

// //                     if (govIds.size > 0) {
// //                         const pubMatches = await Promise.all(
// //                             chunk(Array.from(govIds), 30).map(idChunk =>
// //                                 getDocs(query(collection(db, 'publicProfiles'), where('learnerId', 'in', idChunk)))
// //                                     .catch(e => { console.error('[CommunityHub DEBUG] [4] publicProfiles(learnerId in) error:', e?.code, e?.message); return null; })
// //                             )
// //                         );
// //                         let matchedCount = 0;
// //                         pubMatches.forEach(s => s?.docs.forEach(d => {
// //                             matchedCount++;
// //                             if (d.id === user.uid) return;
// //                             const pData = d.data();
// //                             membersMap.set(d.id, {
// //                                 uid: d.id,
// //                                 fullName: safeName(pData.displayName || pData.fullName, d.id),
// //                                 role: String(pData.role || 'learner'),
// //                                 photoURL: isSafeHttpUrl(pData.photoURL) ? pData.photoURL : undefined,
// //                                 bio: pData.bio ? redactDigits(String(pData.bio)) : undefined,
// //                             });
// //                         }));
// //                         console.log(`[CommunityHub DEBUG] [4] publicProfiles matched ${matchedCount} of ${govIds.size} govIds`);

// //                         if (matchedCount < govIds.size && !syncedCohortsRef.current.has(effectiveCohortId)) {
// //                             syncedCohortsRef.current.add(effectiveCohortId);
// //                             const syncFn = httpsCallable(getFunctions(), 'syncCohortRoster');
// //                             syncFn({ cohortId: effectiveCohortId }).catch(err => {
// //                                 syncedCohortsRef.current.delete(effectiveCohortId);
// //                                 console.warn('[CommunityHub] syncCohortRoster notice:', err?.message);
// //                             });
// //                         }
// //                     }
// //                 } finally {
// //                     markSourceDone('cohorts/{id}');
// //                     publishRoster('cohorts/{id}');
// //                 }
// //             },
// //             err => {
// //                 console.error('[CommunityHub DEBUG] [4] cohorts/{id} FAILED:', err?.code, err?.message);
// //                 markSourceDone('cohorts/{id} (err)');
// //                 publishRoster('cohorts/{id} (err)');
// //             }
// //         );

// //         return () => {
// //             cancelled = true;
// //             unsubRoster();
// //             unsubPublicCohort();
// //             unsubEnrollments();
// //             unsubCohort();
// //         };
// //     }, [effectiveCohortId, user.uid, user.role, myName, isStaff, cohorts, rosterRetryNonce]);

// //     useEffect(() => {
// //         const onVis = () => {
// //             if (document.visibilityState === 'visible' && rosterLoadedAtRef.current && Date.now() - rosterLoadedAtRef.current > ROSTER_TTL_MS) {
// //                 setRosterRetryNonce(n => n + 1);
// //             }
// //         };
// //         document.addEventListener('visibilitychange', onVis);
// //         return () => document.removeEventListener('visibilitychange', onVis);
// //     }, []);

// //     const openDirectMessage = useCallback((target: Person) => {
// //         urlChannelRef.current = '';
// //         const dmId = getDmChannelId(target.uid);
// //         if (!dmCreatedRef.current.has(dmId) && !channelsRef.current.some(c => c.id === dmId)) {
// //             dmCreatedRef.current.add(dmId);
// //             setDoc(doc(db, 'community_channels', dmId), {
// //                 cohortId: effectiveCohortId, name: target.fullName, isPrivate: true, isDirect: true,
// //                 members: [user.uid, target.uid], createdBy: user.uid, createdAt: serverTimestamp()
// //             }, { merge: true }).catch(err => {
// //                 dmCreatedRef.current.delete(dmId);
// //                 console.error('[CommunityHub] failed to establish DM channel:', err);
// //             });
// //         }
// //         setActiveDmUser(target);
// //         setActiveChannel(dmId);
// //         setInspectedPerson(target);
// //         setReplyingTo(null);
// //     }, [effectiveCohortId, user.uid, getDmChannelId]);

// //     useEffect(() => {
// //         const wantUid = urlDmRef.current;
// //         if (!wantUid || rosterStatus === 'loading' || !staffLoaded) return;
// //         urlDmRef.current = '';
// //         const person = rosterStatus === 'ready' ? [...cohortStaff, ...cohortUsers].find(p => p.uid === wantUid) : undefined;
// //         if (person) {
// //             openDirectMessage(person);
// //         } else {
// //             writeHubUrlParams({ dm: '' });
// //             setActiveChannel(urlChannelRef.current || `${effectiveCohortId}_general`);
// //         }
// //     }, [rosterStatus, staffLoaded, cohortUsers, cohortStaff, openDirectMessage, effectiveCohortId]);

// //     useEffect(() => {
// //         const container = feedContainerRef.current;
// //         if (!container || !activeChannel || messages.length === 0) return;
// //         const observer = new IntersectionObserver(entries => {
// //             const batch: string[] = [];
// //             entries.forEach(e => {
// //                 if (e.isIntersecting) {
// //                     const id = e.target.getAttribute('data-msg-id');
// //                     if (id) batch.push(id);
// //                 }
// //             });
// //             if (batch.length > 0) {
// //                 setUnreadIds(prev => {
// //                     const next = new Set(prev);
// //                     let changed = false;
// //                     batch.forEach(id => { if (next.delete(id)) changed = true; });
// //                     return changed ? next : prev;
// //                 });
// //                 setLastReadTimestamp(activeChannel, Date.now());
// //             }
// //         }, { root: container, threshold: 0.1 });
// //         messageElementsRef.current.forEach(el => observer.observe(el));
// //         return () => observer.disconnect();
// //     }, [messages, activeChannel, setLastReadTimestamp]);

// //     const updateUnreadScrollPositions = useCallback(() => {
// //         const container = feedContainerRef.current;
// //         if (!container || unreadIds.size === 0) {
// //             setUnreadAboveCount(0);
// //             setUnreadBelowCount(0);
// //             return;
// //         }
// //         const rect = container.getBoundingClientRect();
// //         let above = 0, below = 0;
// //         unreadIds.forEach(id => {
// //             const el = messageElementsRef.current.get(id);
// //             if (!el) return;
// //             const r = el.getBoundingClientRect();
// //             if (r.bottom < rect.top + 10) above++;
// //             else if (r.top > rect.bottom - 10) below++;
// //         });
// //         setUnreadAboveCount(above);
// //         setUnreadBelowCount(below);
// //     }, [unreadIds]);

// //     useEffect(() => { updateUnreadScrollPositions(); }, [unreadIds, messages, updateUnreadScrollPositions]);

// //     const handleFeedScroll = useCallback(() => {
// //         const el = feedContainerRef.current;
// //         if (el) {
// //             const near = el.scrollHeight - el.scrollTop - el.clientHeight < 120;
// //             nearBottomRef.current = near;
// //             setShowJump(prev => (prev === !near ? prev : !near));

// //             if (el.scrollTop < 80 && hasMoreHistory && !loadingOlderLockRef.current) {
// //                 loadOlderMessages();
// //             }
// //         }
// //         if (scrollRafRef.current != null) return;
// //         scrollRafRef.current = requestAnimationFrame(() => {
// //             scrollRafRef.current = null;
// //             updateUnreadScrollPositions();
// //         });
// //     }, [updateUnreadScrollPositions, hasMoreHistory, loadOlderMessages]);

// //     useEffect(() => () => {
// //         if (scrollRafRef.current != null) cancelAnimationFrame(scrollRafRef.current);
// //         messageElementsRef.current.clear();
// //     }, []);

// //     /* ============================================================
// //        STABLE CALLBACKS
// //        ============================================================ */

// //     const registerEl = useCallback((id: string, el: HTMLDivElement | null) => {
// //         if (el) messageElementsRef.current.set(id, el);
// //         else messageElementsRef.current.delete(id);
// //     }, []);

// //     const toggleReaction = useCallback(async (messageId: string, emoji: string, hasReacted: boolean) => {
// //         try {
// //             await updateDoc(doc(db, 'community_messages', messageId), {
// //                 [`reactions.${emoji}`]: hasReacted ? arrayRemove(user.uid) : arrayUnion(user.uid)
// //             });
// //         } catch (err) {
// //             console.error('[CommunityHub] failed to toggle reaction:', err);
// //         }
// //     }, [user.uid]);

// //     const handleReply = useCallback((msg: ChatMessage) => {
// //         setReplyingTo(msg);
// //         editorRef.current?.focus();
// //     }, []);
// //     const handleForward = useCallback((msg: ChatMessage) => setForwardingMsg(msg), []);
// //     const handleDeleteMessage = useCallback(async (messageId: string) => {
// //         try { await deleteDoc(doc(db, 'community_messages', messageId)); }
// //         catch (err) { console.error('[CommunityHub] failed to delete message:', err); }
// //     }, []);
// //     const handlePreview = useCallback((att: AttachmentItem) => setPreviewFile(att), []);
// //     const handleOpenCode = useCallback((code: string, language: string, lineCount: number) => {
// //         setActiveCodeModal({ code, language, lineCount });
// //     }, []);
// //     const closeCodeModal = useCallback(() => setActiveCodeModal(null), []);
// //     const closePreview = useCallback(() => setPreviewFile(null), []);

// //     const handleInspectProfileByUid = useCallback((uid: string, fallbackName: string, fallbackRole: string) => {
// //         const existing = personByUid.get(uid);
// //         if (existing) {
// //             setInspectedPerson({ ...existing, cohortName: activeCohortName });
// //             return;
// //         }
// //         setInspectedPerson({
// //             uid,
// //             fullName: safeName(fallbackName, uid),
// //             role: fallbackRole || 'learner',
// //             cohortName: activeCohortName,
// //         });
// //         getProfiles([uid]).then(map => {
// //             const prof = map.get(uid);
// //             if (prof) {
// //                 setInspectedPerson(prev => (prev && prev.uid === uid ? {
// //                     ...prev,
// //                     fullName: safeName(prof.name || prev.fullName, uid),
// //                     role: prof.role || prev.role,
// //                     photoURL: prof.photoURL,
// //                     bio: prof.bio,
// //                     email: prof.email,
// //                 } : prev));
// //             }
// //         }).catch(() => { });
// //     }, [personByUid, activeCohortName]);

// //     const handleInspectPerson = useCallback((p: Person) => {
// //         setInspectedPerson({ ...p, cohortName: activeCohortName });
// //     }, [activeCohortName]);

// //     const handleCohortSelect = useCallback((next: string) => {
// //         if (!next || next === effectiveCohortId) return;
// //         urlCohortRef.current = '';
// //         setLocalCohortId(next);
// //         urlChannelRef.current = '';
// //         urlDmRef.current = '';
// //         try { onCohortChange?.(next); } catch (err) { console.error('[CommunityHub] onCohortChange threw:', err); }
// //     }, [effectiveCohortId, onCohortChange]);

// //     /* ============================================================
// //        ACTIONS
// //        ============================================================ */

// //     const scrollToFirstUnread = () => {
// //         const target = initialUnreadId || Array.from(unreadIds)[0];
// //         if (target) messageElementsRef.current.get(target)?.scrollIntoView({ behavior: 'smooth', block: 'center' });
// //     };

// //     const openChannel = (id: string) => {
// //         urlDmRef.current = '';
// //         setActiveDmUser(null);
// //         setActiveChannel(id);
// //         setReplyingTo(null);
// //     };

// //     const executeForward = async (destinationChannelId: string) => {
// //         if (!forwardingMsg) return;
// //         try {
// //             await addDoc(collection(db, 'community_messages'), {
// //                 cohortId: effectiveCohortId,
// //                 channelId: destinationChannelId,
// //                 text: forwardingMsg.text,
// //                 senderId: user.uid,
// //                 senderName: myName,
// //                 senderRole: user.role || 'learner',
// //                 createdAt: serverTimestamp(),
// //                 attachments: forwardingMsg.attachments || [],
// //                 mentions: [],
// //                 forwardedFrom: {
// //                     channelName: activeDmUser ? 'a direct message' : (activeChannelData?.name || 'chat'),
// //                     originalSender: safeName(forwardingMsg.senderName, forwardingMsg.senderId)
// //                 }
// //             });
// //         } catch (err) {
// //             console.error('[CommunityHub] failed to forward message:', err);
// //         } finally {
// //             setForwardingMsg(null);
// //         }
// //     };

// //     const toggleMember = async (memberId: string, isCurrentlyMember: boolean) => {
// //         if (!activeChannel) return;
// //         setUpdatingMemberId(memberId);
// //         try {
// //             await updateDoc(doc(db, 'community_channels', activeChannel), {
// //                 members: isCurrentlyMember ? arrayRemove(memberId) : arrayUnion(memberId)
// //             });
// //         } catch (err) {
// //             console.error('[CommunityHub] failed to update members:', err);
// //         } finally {
// //             setUpdatingMemberId(null);
// //         }
// //     };

// //     const handleFileSelect = (e: React.ChangeEvent<HTMLInputElement>) => {
// //         const file = e.target.files?.[0];
// //         setAttachmentError(null);
// //         if (!file) return;
// //         const ext = (file.name.split('.').pop() || '').toLowerCase();
// //         if (BLOCKED_EXTENSIONS.has(ext)) {
// //             setAttachmentError(`.${ext} files can’t be shared here.`);
// //             if (fileInputRef.current) fileInputRef.current.value = '';
// //             return;
// //         }
// //         if (file.size > MAX_ATTACHMENT_SIZE_BYTES) {
// //             setAttachmentError(`File size exceeds 10MB limit (${formatBytes(file.size)})`);
// //             if (fileInputRef.current) fileInputRef.current.value = '';
// //             return;
// //         }
// //         setStagedAttachment(file);
// //     };

// //     /* ── WYSIWYG composer ── */
// //     const isSelectionInTag = (tagName: string): boolean => {
// //         const sel = window.getSelection();
// //         if (!sel || sel.rangeCount === 0) return false;
// //         let node: Node | null = sel.anchorNode;
// //         while (node && node !== editorRef.current) {
// //             if (node.nodeType === Node.ELEMENT_NODE && (node as HTMLElement).tagName.toLowerCase() === tagName) return true;
// //             node = node.parentNode;
// //         }
// //         return false;
// //     };

// //     const updateActiveFormats = useCallback(() => {
// //         const next = {
// //             bold: document.queryCommandState('bold'),
// //             italic: document.queryCommandState('italic'),
// //             strike: document.queryCommandState('strikeThrough'),
// //             ul: document.queryCommandState('insertUnorderedList'),
// //             ol: document.queryCommandState('insertOrderedList'),
// //             quote: isSelectionInTag('blockquote'),
// //             code: isSelectionInTag('code'),
// //             codeBlock: isSelectionInTag('pre'),
// //         };
// //         setActiveFormats(prev =>
// //             prev.bold === next.bold && prev.italic === next.italic && prev.strike === next.strike &&
// //                 prev.ul === next.ul && prev.ol === next.ol && prev.quote === next.quote &&
// //                 prev.code === next.code && prev.codeBlock === next.codeBlock
// //                 ? prev : next
// //         );
// //     }, []);

// //     const draftUrlTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
// //     useEffect(() => () => { if (draftUrlTimerRef.current) clearTimeout(draftUrlTimerRef.current); }, []);

// //     const syncEditorState = useCallback(() => {
// //         const el = editorRef.current;
// //         if (!el) return;
// //         if (el.innerHTML === '<br>') el.innerHTML = '';
// //         const rawText = el.textContent || '';
// //         setHasDraft(!!rawText.trim());
// //         updateActiveFormats();

// //         if (draftUrlTimerRef.current) clearTimeout(draftUrlTimerRef.current);
// //         draftUrlTimerRef.current = setTimeout(() => {
// //             const md = editorRef.current ? htmlToMarkdown(editorRef.current) : rawText;
// //             const found = extractUrls(md).find(u => !dismissedPreviewUrls.has(u)) || null;
// //             setDraftPreviewUrl(found);
// //         }, 350);

// //         const sel = window.getSelection();
// //         if (sel && sel.rangeCount > 0 && sel.isCollapsed) {
// //             const range = sel.getRangeAt(0);
// //             if (range.startContainer.nodeType === Node.TEXT_NODE) {
// //                 const textNode = range.startContainer as Text;
// //                 const beforeCaret = (textNode.textContent || '').slice(0, range.startOffset);
// //                 const match = beforeCaret.match(/@([a-zA-Z0-9_\s]*)$/);
// //                 if (match) {
// //                     setMentionSearch(match[1]);
// //                     mentionRangeRef.current = { node: textNode, start: range.startOffset - match[0].length, end: range.startOffset };
// //                     setMentionSelectedIdx(0);
// //                     return;
// //                 }
// //             }
// //         }
// //         setMentionSearch(null);
// //         mentionRangeRef.current = null;
// //     }, [updateActiveFormats, dismissedPreviewUrls]);

// //     const unwrapPre = (preEl: HTMLElement) => {
// //         const parent = preEl.parentNode;
// //         if (!parent) return;
// //         const text = (preEl.innerText || preEl.textContent || '').replace(/\u00A0/g, ' ').replace(/\n+$/, '');
// //         const lines = text.length ? text.split('\n') : [''];
// //         const frag = document.createDocumentFragment();
// //         const inserted: HTMLElement[] = [];
// //         lines.forEach(line => {
// //             const d = document.createElement('div');
// //             if (line) d.textContent = line;
// //             else d.appendChild(document.createElement('br'));
// //             frag.appendChild(d);
// //             inserted.push(d);
// //         });
// //         parent.replaceChild(frag, preEl);
// //         const sel = window.getSelection();
// //         if (sel && inserted.length) {
// //             const r = document.createRange();
// //             r.setStartBefore(inserted[0]);
// //             r.setEndAfter(inserted[inserted.length - 1]);
// //             sel.removeAllRanges();
// //             sel.addRange(r);
// //         }
// //     };

// //     const applyFormatting = (format: 'bold' | 'italic' | 'strike' | 'ul' | 'ol' | 'quote' | 'link' | 'clear' | 'code') => {
// //         const el = editorRef.current;
// //         if (!el || !feedReady) return;
// //         el.focus();

// //         if (format === 'bold' || format === 'italic') {
// //             document.execCommand(format, false);
// //             syncEditorState();
// //             return;
// //         }
// //         if (format === 'strike') { document.execCommand('strikeThrough', false); syncEditorState(); return; }
// //         if (format === 'ul') { document.execCommand('insertUnorderedList', false); syncEditorState(); return; }
// //         if (format === 'ol') { document.execCommand('insertOrderedList', false); syncEditorState(); return; }
// //         if (format === 'quote') {
// //             document.execCommand('formatBlock', false, isSelectionInTag('blockquote') ? 'div' : 'blockquote');
// //             syncEditorState();
// //             return;
// //         }
// //         if (format === 'link') {
// //             const url = window.prompt('Enter link URL (https://...):', 'https://');
// //             if (url && isSafeHttpUrl(url.trim())) {
// //                 const sel = window.getSelection();
// //                 if (sel && sel.isCollapsed) {
// //                     document.execCommand('insertHTML', false, `<a href="${url.trim()}">${url.trim()}</a>`);
// //                 } else {
// //                     document.execCommand('createLink', false, url.trim());
// //                 }
// //                 syncEditorState();
// //             }
// //             return;
// //         }
// //         if (format === 'clear') {
// //             document.execCommand('removeFormat', false);
// //             document.execCommand('formatBlock', false, 'div');
// //             syncEditorState();
// //             return;
// //         }

// //         const sel = window.getSelection();
// //         if (!sel || sel.rangeCount === 0) return;
// //         const range = sel.getRangeAt(0);

// //         let blockAncestor: Node | null = range.commonAncestorContainer;
// //         while (blockAncestor && blockAncestor !== el) {
// //             if (blockAncestor.nodeType === Node.ELEMENT_NODE && (blockAncestor as HTMLElement).tagName.toLowerCase() === 'pre') {
// //                 unwrapPre(blockAncestor as HTMLElement);
// //                 syncEditorState();
// //                 return;
// //             }
// //             blockAncestor = blockAncestor.parentNode;
// //         }

// //         if (range.toString().includes('\n')) {
// //             const preEl = document.createElement('pre');
// //             preEl.appendChild(range.extractContents());
// //             range.insertNode(preEl);
// //             const raw = (preEl.innerText || preEl.textContent || '').replace(/\u00A0/g, ' ');
// //             preEl.textContent = raw.replace(/\n+$/, '') || 'code';
// //             const newRange = document.createRange();
// //             newRange.selectNodeContents(preEl);
// //             sel.removeAllRanges();
// //             sel.addRange(newRange);
// //             syncEditorState();
// //             return;
// //         }

// //         let ancestor: Node | null = range.commonAncestorContainer;
// //         while (ancestor && ancestor !== el) {
// //             if (ancestor.nodeType === Node.ELEMENT_NODE && (ancestor as HTMLElement).tagName.toLowerCase() === 'code') {
// //                 const parent = ancestor.parentNode;
// //                 if (parent) {
// //                     const textNode = document.createTextNode(ancestor.textContent || '');
// //                     parent.replaceChild(textNode, ancestor);
// //                     const newRange = document.createRange();
// //                     newRange.selectNodeContents(textNode);
// //                     sel.removeAllRanges();
// //                     sel.addRange(newRange);
// //                 }
// //                 syncEditorState();
// //                 return;
// //             }
// //             ancestor = ancestor.parentNode;
// //         }

// //         const codeEl = document.createElement('code');
// //         const selectedText = range.toString();
// //         codeEl.textContent = selectedText || 'code';
// //         range.deleteContents();
// //         range.insertNode(codeEl);

// //         const newRange = document.createRange();
// //         if (selectedText) { newRange.setStartAfter(codeEl); newRange.collapse(true); }
// //         else newRange.selectNodeContents(codeEl);
// //         sel.removeAllRanges();
// //         sel.addRange(newRange);
// //         syncEditorState();
// //     };

// //     const insertMention = (person: { uid: string; fullName: string }) => {
// //         const info = mentionRangeRef.current;
// //         if (!info) return;
// //         const range = document.createRange();
// //         range.setStart(info.node, info.start);
// //         range.setEnd(info.node, info.end);
// //         range.deleteContents();

// //         const mentionNode = document.createTextNode(`@${person.fullName} `);
// //         range.insertNode(mentionNode);

// //         const sel = window.getSelection();
// //         if (sel) {
// //             const after = document.createRange();
// //             after.setStartAfter(mentionNode);
// //             after.collapse(true);
// //             sel.removeAllRanges();
// //             sel.addRange(after);
// //         }

// //         setMentionSearch(null);
// //         mentionRangeRef.current = null;
// //         editorRef.current?.focus();
// //         syncEditorState();
// //     };

// //     const handleEditorPaste = (e: React.ClipboardEvent<HTMLDivElement>) => {
// //         e.preventDefault();
// //         const text = e.clipboardData.getData('text/plain');
// //         document.execCommand('insertText', false, text);
// //         syncEditorState();
// //     };

// //     const handleSendMessage = async (e?: React.FormEvent) => {
// //         e?.preventDefault();
// //         const text = editorRef.current ? htmlToMarkdown(editorRef.current).trim() : '';
// //         if ((!text && !stagedAttachment) || !effectiveCohortId || !user.uid || !activeChannel || isSending) return;

// //         if (text.length > MAX_MESSAGE_LENGTH) {
// //             setAttachmentError(`Message is too long (${text.length}/${MAX_MESSAGE_LENGTH} characters).`);
// //             return;
// //         }
// //         const now = Date.now();
// //         if (now - lastSendAtRef.current < MIN_SEND_INTERVAL_MS) return;
// //         lastSendAtRef.current = now;

// //         setAttachmentError(null);
// //         setIsSending(true);
// //         try {
// //             const uploaded: AttachmentItem[] = [];
// //             if (stagedAttachment) {
// //                 setIsUploadingAttachment(true);
// //                 const fileRef = ref(storage, `community_attachments/${effectiveCohortId}/${activeChannel}/${Date.now()}_${sanitizeFileName(stagedAttachment.name)}`);
// //                 const task = uploadBytesResumable(fileRef, stagedAttachment);
// //                 const url = await new Promise<string>((resolve, reject) => {
// //                     task.on('state_changed',
// //                         snap => setUploadProgress(Math.round((snap.bytesTransferred / snap.totalBytes) * 100)),
// //                         err => reject(err),
// //                         async () => resolve(await getDownloadURL(task.snapshot.ref))
// //                     );
// //                 });
// //                 uploaded.push({ name: stagedAttachment.name, url, size: stagedAttachment.size, type: stagedAttachment.type });
// //             }

// //             const mentions = allMentionableUsers.filter(u => text.includes(`@${u.fullName}`)).map(u => u.uid);

// //             await addDoc(collection(db, 'community_messages'), {
// //                 cohortId: effectiveCohortId,
// //                 channelId: activeChannel,
// //                 text,
// //                 senderId: user.uid,
// //                 senderName: myName,
// //                 senderRole: user.role || 'learner',
// //                 createdAt: serverTimestamp(),
// //                 attachments: uploaded,
// //                 mentions,
// //                 replyTo: replyingTo ? {
// //                     id: replyingTo.id,
// //                     senderName: safeName(replyingTo.senderName, replyingTo.senderId),
// //                     text: redactDigits(replyingTo.text).slice(0, 100)
// //                 } : null
// //             });

// //             if (editorRef.current) editorRef.current.innerHTML = '';
// //             setHasDraft(false);
// //             setDraftPreviewUrl(null);
// //             setDismissedPreviewUrls(new Set());
// //             setActiveFormats({ bold: false, italic: false, strike: false, ul: false, ol: false, quote: false, code: false, codeBlock: false });
// //             setReplyingTo(null);
// //             setStagedAttachment(null);
// //             setUploadProgress(0);
// //             if (fileInputRef.current) fileInputRef.current.value = '';

// //             const unique = Array.from(new Set(mentions)).filter(uid => uid !== user.uid);
// //             if (unique.length > 0) {
// //                 const label = activeDmUser ? 'a direct message' : `#${activeChannelData?.name || 'channel'}`;
// //                 const snippet = redactDigits(text);
// //                 Promise.all(unique.map(uid =>
// //                     addDoc(collection(db, 'notifications'), {
// //                         userId: uid,
// //                         recipientId: uid,
// //                         title: `${myName} mentioned you`,
// //                         message: `${myName} mentioned you in ${label}: "${snippet.slice(0, 90)}${snippet.length > 90 ? '...' : ''}"`,
// //                         type: 'community_mention',
// //                         channelId: activeChannel,
// //                         cohortId: effectiveCohortId,
// //                         read: false,
// //                         senderId: user.uid,
// //                         senderName: myName,
// //                         createdAt: serverTimestamp()
// //                     })
// //                 )).catch(err => console.warn('[CommunityHub] mention notification failed:', err?.message));
// //             }
// //         } catch (err) {
// //             console.error('[CommunityHub] send failed:', err);
// //             setAttachmentError('Message failed to send. Please try again.');
// //         } finally {
// //             setIsUploadingAttachment(false);
// //             setIsSending(false);
// //         }
// //     };

// //     const handleEditorKeyDown = (e: React.KeyboardEvent<HTMLDivElement>) => {
// //         if (mentionSearch !== null && filteredMentionUsers.length > 0) {
// //             if (e.key === 'ArrowDown') { e.preventDefault(); setMentionSelectedIdx(p => (p + 1) % filteredMentionUsers.length); return; }
// //             if (e.key === 'ArrowUp') { e.preventDefault(); setMentionSelectedIdx(p => (p - 1 + filteredMentionUsers.length) % filteredMentionUsers.length); return; }
// //             if (e.key === 'Enter' || e.key === 'Tab') { e.preventDefault(); insertMention(filteredMentionUsers[mentionSelectedIdx]); return; }
// //             if (e.key === 'Escape') { e.preventDefault(); setMentionSearch(null); return; }
// //         }
// //         if ((e.ctrlKey || e.metaKey) && !e.shiftKey && !e.altKey) {
// //             const k = e.key.toLowerCase();
// //             if (k === 'b') { e.preventDefault(); applyFormatting('bold'); return; }
// //             if (k === 'i') { e.preventDefault(); applyFormatting('italic'); return; }
// //             if (k === 'e') { e.preventDefault(); applyFormatting('code'); return; }
// //         }
// //         if (e.key === 'Enter' && !e.shiftKey && isSelectionInTag('pre')) {
// //             e.preventDefault();
// //             if (!document.execCommand('insertLineBreak')) document.execCommand('insertHTML', false, '<br>');
// //             syncEditorState();
// //             return;
// //         }
// //         if (e.key === 'Enter' && !e.shiftKey && (isSelectionInTag('li') || isSelectionInTag('blockquote'))) {
// //             setTimeout(syncEditorState, 0);
// //             return;
// //         }
// //         if (e.key === 'Enter' && !e.shiftKey) {
// //             e.preventDefault();
// //             handleSendMessage();
// //         }
// //     };

// //     const handleCreateChannel = async (e: React.FormEvent) => {
// //         e.preventDefault();
// //         const name = newChannelName.trim().toLowerCase().replace(/[^a-z0-9\s-]/g, '').replace(/\s+/g, '-');
// //         if (!name || !effectiveCohortId) return;
// //         setIsCreatingChannel(true);
// //         try {
// //             const docRef = await addDoc(collection(db, 'community_channels'), {
// //                 cohortId: effectiveCohortId,
// //                 name,
// //                 isPrivate: isNewChannelPrivate,
// //                 isDirect: false,
// //                 members: isNewChannelPrivate ? Array.from(new Set([user.uid, ...selectedMembers])) : [],
// //                 createdBy: user.uid,
// //                 createdAt: serverTimestamp()
// //             });
// //             setShowCreateModal(false);
// //             setNewChannelName('');
// //             setIsNewChannelPrivate(false);
// //             setSelectedMembers([]);
// //             openChannel(docRef.id);
// //         } catch (err) {
// //             console.error('[CommunityHub] failed to create channel:', err);
// //         } finally {
// //             setIsCreatingChannel(false);
// //         }
// //     };

// //     const handleSendSnippet = async (e: React.FormEvent) => {
// //         e.preventDefault();
// //         const code = snippetCode.trim();
// //         if (!code || !effectiveCohortId || !user.uid || !activeChannel) return;
// //         if (code.length > MAX_MESSAGE_LENGTH * 4) { setAttachmentError('Snippet is too large.'); return; }
// //         setIsSending(true);
// //         try {
// //             const fenced = `\`\`\`${snippetLanguage}\n${code}\n\`\`\``;
// //             await addDoc(collection(db, 'community_messages'), {
// //                 cohortId: effectiveCohortId,
// //                 channelId: activeChannel,
// //                 text: snippetComment.trim() ? `${snippetComment.trim()}\n\n${fenced}` : fenced,
// //                 senderId: user.uid,
// //                 senderName: myName,
// //                 senderRole: user.role || 'learner',
// //                 createdAt: serverTimestamp(),
// //                 attachments: [],
// //                 mentions: []
// //             });
// //             setShowSnippetModal(false);
// //             setSnippetCode('');
// //             setSnippetComment('');
// //         } catch (err) {
// //             console.error('[CommunityHub] failed to send snippet:', err);
// //         } finally {
// //             setIsSending(false);
// //         }
// //     };

// //     /* ============================================================
// //        RENDER DERIVATIONS
// //        ============================================================ */

// //     const activeTitle = activeDmUser
// //         ? activeDmUser.fullName
// //         : (activeChannelData?.name || (activeChannel.endsWith('_general') ? 'general' : ''));
// //     const canManageMembers = !!activeChannelData && activeChannelData.isPrivate && !activeChannelData.isDirect &&
// //         (isStaff || activeChannelData.createdBy === user.uid);

// //     const retryFeed = () => setFeedRetryNonce(n => n + 1);

// //     const memberList = useMemo(() => {
// //         const inChannel = new Set(activeChannelData?.members || []);
// //         const q = memberSearchQuery.trim().toLowerCase();
// //         return allMentionableUsers
// //             .filter(u => !q || u.fullName.toLowerCase().includes(q))
// //             .filter(u => memberFilterTab === 'all' ? true : memberFilterTab === 'in_channel' ? inChannel.has(u.uid) : !inChannel.has(u.uid));
// //     }, [allMentionableUsers, activeChannelData, memberSearchQuery, memberFilterTab]);
// //     const staffDmUsers = useMemo(
// //         () => filteredDmUsers.filter(u => getPenRoleKey(u.role) !== 'learner'),
// //         [filteredDmUsers]
// //     );
// //     const learnerDmUsers = useMemo(
// //         () => filteredDmUsers.filter(u => getPenRoleKey(u.role) === 'learner'),
// //         [filteredDmUsers]
// //     );
// //     const visibleLearnerDmUsers = learnerDmUsers.slice(0, dmVisibleCount);
// //     const visibleDmUsers = filteredDmUsers.slice(0, dmVisibleCount);

// //     const feedItems = useMemo(() => {
// //         const out: Array<{ msg: ChatMessage; grouped: boolean; dateLabel: string | null }> = [];
// //         let prev: ChatMessage | null = null;
// //         let prevDay = '';
// //         messages.forEach(m => {
// //             const ms = getMsgTimeMs(m);
// //             const dayKey = new Date(ms).toDateString();
// //             const dateLabel = dayKey !== prevDay ? formatDayLabel(ms) : null;
// //             const grouped = !!prev && !dateLabel && prev.senderId === m.senderId &&
// //                 ms - getMsgTimeMs(prev) < GROUP_WINDOW_MS && !m.replyTo && !m.forwardedFrom;
// //             out.push({ msg: m, grouped, dateLabel });
// //             prev = m;
// //             prevDay = dayKey;
// //         });
// //         return out;
// //     }, [messages]);

// //     const headerSub = activeDmUser
// //         ? (onlineUserIds.has(activeDmUser.uid) ? 'Active now' : 'Offline')
// //         : activeChannelData?.isPrivate
// //             ? `Private · ${activeChannelData.members?.length || 0} member${(activeChannelData.members?.length || 0) === 1 ? '' : 's'}`
// //             : `Everyone in ${activeCohortName}`;

// //     const drawerPerson = inspectedPerson || activeDmUser || personByUid.get(user.uid) || {
// //         uid: user.uid, fullName: myName, role: user.role || 'learner', cohortName: activeCohortName,
// //     };

// //     const toolbarGroups: Array<Array<{ key: 'bold' | 'italic' | 'strike' | 'link' | 'ul' | 'ol' | 'quote' | 'code' | 'clear'; title: string; icon: React.ReactNode; on: boolean }>> = [
// //         [
// //             { key: 'bold', title: 'Bold (Ctrl+B)', icon: <Bold size={14} />, on: activeFormats.bold },
// //             { key: 'italic', title: 'Italic (Ctrl+I)', icon: <Italic size={14} />, on: activeFormats.italic },
// //             { key: 'strike', title: 'Strikethrough', icon: <Strikethrough size={14} />, on: activeFormats.strike },
// //             { key: 'link', title: 'Insert link', icon: <Link2 size={14} />, on: false },
// //         ],
// //         [
// //             { key: 'ul', title: 'Bulleted list', icon: <List size={14} />, on: activeFormats.ul },
// //             { key: 'ol', title: 'Numbered list', icon: <ListOrdered size={14} />, on: activeFormats.ol },
// //             { key: 'quote', title: 'Blockquote', icon: <Quote size={14} />, on: activeFormats.quote },
// //             { key: 'code', title: 'Inline code / code block (Ctrl+E)', icon: <Code size={14} />, on: activeFormats.code || activeFormats.codeBlock },
// //             { key: 'clear', title: 'Clear formatting', icon: <RemoveFormatting size={14} />, on: false },
// //         ],
// //     ];

// //     /* ============================================================
// //        RENDER
// //        ============================================================ */

// //     const hubContent = (
// //         <div
// //             className="mlab-hub-root"
// //             style={
// //                 isChatFullscreen
// //                     ? { position: 'fixed', inset: 0, width: '100%', height: '100dvh', zIndex: 9000, display: 'flex', flexDirection: 'column', background: 'var(--mlab-white)' }
// //                     : { display: 'flex', flexDirection: 'column', height: 'calc(100vh - 200px)', minHeight: 580, maxHeight: 860, gap: 16 }
// //             }
// //         >
// //             <HubStyles />

// //             {/* ── PAGE HEADER ── */}
// //             {!isChatFullscreen && (
// //                 <div className="wm-page-header">
// //                     <div className="wm-page-header__left">
// //                         <div className="wm-page-header__icon"><Users size={22} /></div>
// //                         <div>
// //                             <h1 className="wm-page-header__title">Community Hub</h1>
// //                             <div className="wm-page-header__desc" style={{ display: 'flex', alignItems: 'center', gap: 8, marginTop: 2 }}>
// //                                 <span style={{ display: 'inline-flex', minWidth: 110 }}>
// //                                     {rosterReady ? <>{cohortMemberCount} Total Members</> : <KpiSkeleton width="110px" />}
// //                                 </span>
// //                                 <span>•</span>
// //                                 <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
// //                                     <span style={{ width: 8, height: 8, background: 'var(--mlab-green)', display: 'inline-block' }} />
// //                                     <span style={{ fontWeight: 700, minWidth: 85, display: 'inline-flex' }}>
// //                                         {rosterReady ? <>{cohortOnlineCount} Online Now</> : <KpiSkeleton width="85px" />}
// //                                     </span>
// //                                 </div>
// //                             </div>
// //                         </div>
// //                     </div>

// //                     <div className="wm-page-header__right" style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
// //                         <span className="hub-chip" style={{ minWidth: 92 }}>
// //                             <Hash size={12} />
// //                             {channelsStatus === 'ready' ? <>{visibleChannels.length} Channels</> : <KpiSkeleton width="50px" />}
// //                         </span>
// //                         {cohorts.length > 0 && <CohortSelect cohorts={cohorts} value={effectiveCohortId} onChange={handleCohortSelect} />}
// //                         <span className="hub-chip hub-chip--green">#{effectiveCohortId.slice(0, 8).toUpperCase()}</span>
// //                     </div>
// //                 </div>
// //             )}

// //             {/* ── FULL-SCREEN WORKSPACE BAR ── */}
// //             {isChatFullscreen && (
// //                 <div className="lfm-header hub-bar" style={{ flexWrap: 'wrap' }}>
// //                     <h2 className="lfm-header__title"><Users size={18} /> Community Hub</h2>
// //                     <span className="hub-chip" style={{ border: 'none', background: 'transparent', padding: 0, textTransform: 'none', letterSpacing: 0, fontFamily: 'var(--font-body)', fontWeight: 400, color: 'rgba(255,255,255,0.8)' }}>
// //                         {rosterReady ? <>{cohortMemberCount} Members</> : <KpiSkeleton width="80px" />}
// //                         <span>•</span>
// //                         <span style={{ width: 7, height: 7, background: 'var(--mlab-green)', display: 'inline-block' }} />
// //                         <strong style={{ color: '#fff' }}>{rosterReady ? `${cohortOnlineCount} Online` : '…'}</strong>
// //                     </span>
// //                     <div className="hub-bar-actions" style={{ marginLeft: 'auto' }}>
// //                         {cohorts.length > 0 && <CohortSelect cohorts={cohorts} value={effectiveCohortId} onChange={handleCohortSelect} />}
// //                         <button type="button" className="lfm-btn lfm-btn--green lfm-btn--sm" onClick={() => setIsChatFullscreen(false)} title="Exit full screen (Esc)">
// //                             <Minimize2 size={13} /> Exit Full Screen
// //                         </button>
// //                     </div>
// //                 </div>
// //             )}

// //             {/* ── 3-COLUMN WORKSPACE ── */}
// //             <div style={{ display: 'flex', flex: 1, minHeight: 0, background: 'var(--mlab-white)', border: isChatFullscreen ? 'none' : '2px solid var(--mlab-blue)', borderRadius: isChatFullscreen ? 0 : 12, overflow: 'hidden' }}>

// //                 {/* ── COLUMN 1: SIDEBAR ── */}
// //                 <aside style={{ width: isChatFullscreen ? 280 : 270, flexShrink: 0, borderRight: '2px solid var(--mlab-blue)', background: 'var(--mlab-bg)', display: 'flex', flexDirection: 'column', minHeight: 0 }}>
// //                     <div style={{ padding: '1rem 0.85rem 0.5rem' }}>
// //                         <div className="lfm-section-hdr" style={{ justifyContent: 'space-between' }}>
// //                             <button type="button" className={`hub-collapse ${channelsCollapsed ? 'collapsed' : ''}`} onClick={() => setChannelsCollapsed(v => !v)} aria-expanded={!channelsCollapsed}><ChevronDown size={12} className="hub-chev" /><Hash size={13} /> Channels</button>
// //                             <button type="button" className="hub-add-btn" onClick={() => setShowCreateModal(true)} title="Create channel" aria-label="Create channel">
// //                                 <Plus size={14} color="var(--mlab-blue)" strokeWidth={2.75} />
// //                             </button>
// //                         </div>
// //                         <div style={{ maxHeight: 200, overflowY: 'auto', display: channelsCollapsed ? 'none' : undefined }}>
// //                             <LoadGate
// //                                 status={channelsStatus}
// //                                 onRetry={() => setChannelsRetryNonce(n => n + 1)}
// //                                 errorLabel="channels"
// //                                 skeleton={<>{[0, 1, 2].map(i => <ChannelSkeletonItem key={i} />)}</>}
// //                             >
// //                                 {visibleChannels.map(c => {
// //                                     const active = c.id === activeChannel && !activeDmUser;
// //                                     const unread = unreadByChannel[c.id] || 0;
// //                                     return (
// //                                         <button key={c.id} type="button" onClick={() => openChannel(c.id)} aria-current={active ? 'true' : undefined}
// //                                             className={`hub-nav-item ${active ? 'active' : ''} ${unread ? 'unread' : ''}`}>
// //                                             {c.isPrivate ? <Lock size={14} /> : <Hash size={14} />}
// //                                             <span className="hub-nav-label">{c.name}</span>
// //                                             {unread > 0 && !active && <span className="hub-badge">{unread > 99 ? '99+' : unread}</span>}
// //                                         </button>
// //                                     );
// //                                 })}
// //                             </LoadGate>
// //                         </div>
// //                     </div>

// //                     <div style={{ padding: '0.5rem 0.85rem 0', display: 'flex', flexDirection: 'column', flex: 1, minHeight: 0 }}>
// //                         <div className="lfm-section-hdr"><button type="button" className={`hub-collapse ${dmsCollapsed ? 'collapsed' : ''}`} onClick={() => setDmsCollapsed(v => !v)} aria-expanded={!dmsCollapsed}><ChevronDown size={12} className="hub-chev" /><MessageSquare size={13} /> Direct Messages</button></div>
// //                         {rosterReady && !dmsCollapsed && (
// //                             <div className="hub-search">
// //                                 <Search size={13} />
// //                                 <input className="lfm-input mlab-hub-input" aria-label="Search members" value={dmSearch} maxLength={60} onChange={e => setDmSearch(e.target.value)} placeholder="Search members…" />
// //                             </div>
// //                         )}
// //                         {rosterReady && rosterPartial && !dmsCollapsed && (
// //                             <button type="button" className="lfm-btn lfm-btn--ghost lfm-btn--sm lfm-btn--block" onClick={() => setRosterRetryNonce(n => n + 1)} style={{ marginBottom: 8 }}>
// //                                 <RefreshCw size={12} /> Some names still loading — retry
// //                             </button>
// //                         )}
// //                         <div style={{ flex: 1, overflowY: 'auto', paddingBottom: 12, display: dmsCollapsed ? 'none' : undefined }}>
// //                             <LoadGate
// //                                 status={rosterStatus}
// //                                 onRetry={() => setRosterRetryNonce(n => n + 1)}
// //                                 errorLabel="the member list"
// //                                 skeleton={<>{Array.from({ length: 8 }).map((_, i) => <DmSkeletonItem key={i} />)}</>}
// //                             >
// //                                 {filteredDmUsers.length === 0 ? (
// //                                     <p style={{ fontSize: '0.78rem', color: 'var(--mlab-grey)', padding: 8 }}>No members found.</p>
// //                                 ) : (
// //                                     <>
// //                                         {staffDmUsers.length > 0 && (
// //                                             <>
// //                                                 <div className="hub-sub-divider">Cohort Team ({staffDmUsers.length})</div>
// //                                                 {staffDmUsers.map(u => {
// //                                                     const dmId = getDmChannelId(u.uid);
// //                                                     return (
// //                                                         <DmRow
// //                                                             key={u.uid}
// //                                                             person={u}
// //                                                             dmId={dmId}
// //                                                             active={activeChannel === dmId}
// //                                                             online={onlineUserIds.has(u.uid)}
// //                                                             unread={unreadByChannel[dmId] || 0}
// //                                                             onOpen={openDirectMessage}
// //                                                             onInspect={handleInspectPerson}
// //                                                         />
// //                                                     );
// //                                                 })}
// //                                             </>
// //                                         )}

// //                                         {learnerDmUsers.length > 0 && (
// //                                             <>
// //                                                 <div className="hub-sub-divider">Peers ({learnerDmUsers.length})</div>
// //                                                 {visibleLearnerDmUsers.map(u => {
// //                                                     const dmId = getDmChannelId(u.uid);
// //                                                     return (
// //                                                         <DmRow
// //                                                             key={u.uid}
// //                                                             person={u}
// //                                                             dmId={dmId}
// //                                                             active={activeChannel === dmId}
// //                                                             online={onlineUserIds.has(u.uid)}
// //                                                             unread={unreadByChannel[dmId] || 0}
// //                                                             onOpen={openDirectMessage}
// //                                                             onInspect={handleInspectPerson}
// //                                                         />
// //                                                     );
// //                                                 })}
// //                                             </>
// //                                         )}

// //                                         {learnerDmUsers.length > dmVisibleCount && (
// //                                             <button type="button" className="lfm-btn lfm-btn--ghost lfm-btn--sm lfm-btn--block" onClick={() => setDmVisibleCount(c => c + DM_PAGE_SIZE)} style={{ marginTop: 6 }}>
// //                                                 Show more ({learnerDmUsers.length - dmVisibleCount} remaining)
// //                                             </button>
// //                                         )}
// //                                     </>
// //                                 )}
// //                             </LoadGate>
// //                         </div>
// //                     </div>
// //                 </aside>

// //                 {/* ── COLUMN 2: CHAT ── */}
// //                 <section style={{ flex: 1, display: 'flex', flexDirection: 'column', minWidth: 0 }}>
// //                     <div className="lfm-header hub-bar">
// //                         <h2 className="lfm-header__title">
// //                             {!activeTitle ? (
// //                                 <SkeletonBlock width="140px" height="16px" />
// //                             ) : (
// //                                 <>
// //                                     {activeDmUser ? <MessageSquare size={16} /> : activeChannelData?.isPrivate ? <Lock size={16} /> : <Hash size={16} />}
// //                                     <span style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{activeTitle}</span>
// //                                     <span className="hub-bar-sub">{headerSub}</span>
// //                                 </>
// //                             )}
// //                         </h2>
// //                         <div className="hub-bar-actions">
// //                             {canManageMembers && rosterReady && (
// //                                 <button type="button" className="lfm-btn lfm-btn--ghost lfm-btn--sm" onClick={() => setShowManageMembersModal(true)}>
// //                                     <UserPlus size={13} /> Manage members
// //                                 </button>
// //                             )}
// //                             <button
// //                                 type="button"
// //                                 className={`lfm-btn lfm-btn--sm ${inspectedPerson ? 'lfm-btn--green' : 'lfm-btn--ghost'}`}
// //                                 onClick={() => setInspectedPerson(prev => (prev ? null : drawerPerson))}
// //                                 title={inspectedPerson ? 'Hide profile panel' : 'View member profile'}
// //                             >
// //                                 <UserIcon size={13} /> Profile
// //                             </button>
// //                             {!isChatFullscreen && (
// //                                 <button type="button" className="lfm-btn lfm-btn--green lfm-btn--sm" onClick={() => setIsChatFullscreen(true)}
// //                                     title="Expand workspace to full screen" aria-label="Expand workspace to full screen">
// //                                     <Maximize2 size={13} /> Full Screen
// //                                 </button>
// //                             )}
// //                         </div>
// //                     </div>

// //                     {/* Feed */}
// //                     <div style={{ position: 'relative', flex: 1, minHeight: 0 }}>
// //                         {unreadAboveCount > 0 && (
// //                             <button type="button" className="hub-float-btn" onClick={scrollToFirstUnread} style={{ top: 10 }}>
// //                                 <ChevronUp size={12} /> {unreadAboveCount} unread above
// //                             </button>
// //                         )}
// //                         {unreadBelowCount > 0 && (
// //                             <button type="button" className="hub-float-btn" onClick={() => scrollToBottom()} style={{ bottom: 10 }}>
// //                                 <ChevronDown size={12} /> {unreadBelowCount} unread below
// //                             </button>
// //                         )}
// //                         {showJump && unreadBelowCount === 0 && (
// //                             <button
// //                                 type="button"
// //                                 className="hub-jump"
// //                                 onClick={() => scrollToBottom()}
// //                                 aria-label="Jump to latest message"
// //                                 title="Jump to latest"
// //                             >
// //                                 <ArrowDown size={16} strokeWidth={2.75} style={{ width: 16, height: 16, flexShrink: 0 }} />
// //                             </button>
// //                         )}

// //                         <div ref={feedContainerRef} onScroll={handleFeedScroll} role="log" aria-live="polite" aria-label="Messages"
// //                             style={{ position: 'absolute', inset: 0, overflowY: 'auto', padding: '1.1rem 1.4rem' }}>
// //                             <LoadGate
// //                                 status={feedStatus}
// //                                 onRetry={retryFeed}
// //                                 errorLabel="messages"
// //                                 skeleton={
// //                                     <>
// //                                         <MessageSkeletonRow widthVariance={1} />
// //                                         <MessageSkeletonRow isOwn widthVariance={0.8} />
// //                                         <MessageSkeletonRow widthVariance={1.15} />
// //                                         <MessageSkeletonRow isOwn widthVariance={0.9} />
// //                                     </>
// //                                 }
// //                             >
// //                                 {messages.length === 0 ? (
// //                                     <div className="hub-empty">
// //                                         <div className="hub-empty-icon"><MessageSquare size={26} /></div>
// //                                         <strong>{activeDmUser ? `Start a conversation with ${activeDmUser.fullName}` : `Welcome to #${activeTitle || 'general'}`}</strong>
// //                                         <span>Be the first to start the conversation.</span>
// //                                     </div>
// //                                 ) : (
// //                                     <>
// //                                         {hasMoreHistory ? (
// //                                             <div style={{ display: 'flex', justifyContent: 'center', padding: '4px 0 12px' }}>
// //                                                 <button
// //                                                     type="button"
// //                                                     className="lfm-btn lfm-btn--ghost lfm-btn--sm"
// //                                                     onClick={loadOlderMessages}
// //                                                     disabled={isLoadingOlder}
// //                                                 >
// //                                                     {isLoadingOlder ? (
// //                                                         <><Loader2 size={12} className="lfm-spin" /> Loading older messages…</>
// //                                                     ) : (
// //                                                         <><ChevronUp size={12} /> Load older messages</>
// //                                                     )}
// //                                                 </button>
// //                                             </div>
// //                                         ) : messages.length >= PAGE_SIZE && (
// //                                             <div className="hub-date-sep"><span>Beginning of conversation</span></div>
// //                                         )}
// //                                         {feedItems.map(({ msg: m, grouped, dateLabel }) => (
// //                                             <React.Fragment key={m.id}>
// //                                                 {dateLabel && <div className="hub-date-sep"><span>{dateLabel}</span></div>}
// //                                                 <MessageRow
// //                                                     msg={m}
// //                                                     isOwn={m.senderId === user.uid}
// //                                                     grouped={grouped}
// //                                                     canDelete={m.senderId === user.uid || isStaff}
// //                                                     showNewDivider={initialUnreadId === m.id && unreadIds.size > 0}
// //                                                     myUid={user.uid}
// //                                                     myName={myName}
// //                                                     nameByUid={nameByUid}
// //                                                     photoByUid={photoByUid}
// //                                                     registerEl={registerEl}
// //                                                     onToggleReaction={toggleReaction}
// //                                                     onReply={handleReply}
// //                                                     onForward={handleForward}
// //                                                     onDelete={handleDeleteMessage}
// //                                                     onPreview={handlePreview}
// //                                                     onOpenCode={handleOpenCode}
// //                                                     onInspectProfile={handleInspectProfileByUid}
// //                                                 />
// //                                             </React.Fragment>
// //                                         ))}
// //                                     </>
// //                                 )}
// //                             </LoadGate>
// //                         </div>
// //                     </div>

// //                     {/* Composer */}
// //                     <div className="hub-composer">
// //                         {mentionSearch !== null && filteredMentionUsers.length > 0 && (
// //                             <div role="listbox" className="hub-popover" style={{ position: 'absolute', bottom: '100%', left: 20, right: 20, maxHeight: 220, overflowY: 'auto' }}>
// //                                 {filteredMentionUsers.map((u, i) => (
// //                                     <button key={u.uid} type="button" role="option" aria-selected={i === mentionSelectedIdx}
// //                                         className={`hub-popover-item ${i === mentionSelectedIdx ? 'active' : ''}`}
// //                                         onMouseDown={e => { e.preventDefault(); insertMention(u); }}>
// //                                         <AtSign size={13} color="var(--mlab-green-dark)" /> <span style={{ flex: 1, fontWeight: 700 }}>{u.fullName}</span> {getRoleBadge(u.role)}
// //                                     </button>
// //                                 ))}
// //                             </div>
// //                         )}

// //                         {replyingTo && (
// //                             <div className="lfm-flags-panel" style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', marginBottom: 8, padding: '0.5rem 0.85rem', fontSize: '0.78rem', color: 'var(--mlab-blue)' }}>
// //                                 <span style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
// //                                     Replying to <strong>{safeName(replyingTo.senderName, replyingTo.senderId)}</strong>: {redactDigits(replyingTo.text).slice(0, 80)}
// //                                 </span>
// //                                 <button type="button" className="lfm-close-btn" onClick={() => setReplyingTo(null)} aria-label="Cancel reply" style={{ color: 'var(--mlab-grey)' }}><X size={14} /></button>
// //                             </div>
// //                         )}

// //                         {stagedAttachment && (
// //                             <div className="lfm-flags-panel" style={{ flexDirection: 'row', alignItems: 'center', gap: 8, marginBottom: 8, padding: '0.5rem 0.85rem', fontSize: '0.78rem', borderLeftColor: 'var(--mlab-green)' }}>
// //                                 <FileText size={14} color="var(--mlab-blue)" />
// //                                 <span style={{ flex: 1, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', color: 'var(--mlab-blue)' }}>{stagedAttachment.name} ({formatBytes(stagedAttachment.size)})</span>
// //                                 {isUploadingAttachment && <span style={{ fontFamily: 'var(--font-heading)', fontWeight: 700, color: 'var(--mlab-blue)' }}>{uploadProgress}%</span>}
// //                                 {!isUploadingAttachment && (
// //                                     <button type="button" className="lfm-close-btn" onClick={() => { setStagedAttachment(null); if (fileInputRef.current) fileInputRef.current.value = ''; }} aria-label="Remove attachment" style={{ color: 'var(--mlab-grey)' }}><X size={14} /></button>
// //                                 )}
// //                             </div>
// //                         )}
// //                         {attachmentError && (
// //                             <div role="alert" className="lfm-error-banner" style={{ marginBottom: 8, padding: '0.5rem 0.85rem', fontSize: '0.78rem' }}>
// //                                 <AlertCircle size={14} /><span>{attachmentError}</span>
// //                             </div>
// //                         )}

// //                         {draftPreviewUrl && (
// //                             <div style={{ marginBottom: 8 }}>
// //                                 <LinkPreviewCard
// //                                     url={draftPreviewUrl}
// //                                     compact
// //                                     onDismiss={() => {
// //                                         setDismissedPreviewUrls(prev => new Set(prev).add(draftPreviewUrl));
// //                                         setDraftPreviewUrl(null);
// //                                     }}
// //                                 />
// //                             </div>
// //                         )}

// //                         <div className="hub-editor-frame">
// //                             {showEmojiPopover && (
// //                                 <div className="hub-popover" style={{ position: 'absolute', bottom: 'calc(100% + 6px)', left: 10, padding: '6px 8px', display: 'flex', flexWrap: 'wrap', gap: 4, maxWidth: 280 }}>
// //                                     {PICKER_EMOJIS.map(emo => (
// //                                         <button key={emo} type="button" className="hub-emoji-btn" onMouseDown={e => e.preventDefault()}
// //                                             onClick={() => {
// //                                                 editorRef.current?.focus();
// //                                                 document.execCommand('insertText', false, emo);
// //                                                 syncEditorState();
// //                                                 setShowEmojiPopover(false);
// //                                             }}>
// //                                             {emo}
// //                                         </button>
// //                                     ))}
// //                                 </div>
// //                             )}

// //                             <div className="hub-toolbar">
// //                                 {toolbarGroups.map((group, gi) => (
// //                                     <React.Fragment key={gi}>
// //                                         {gi > 0 && <span className="hub-toolbar-sep" />}
// //                                         {group.map(b => (
// //                                             <button key={b.key} type="button" className={`hub-tool ${b.on ? 'active' : ''}`}
// //                                                 title={b.title} aria-label={b.title} aria-pressed={b.on} disabled={!feedReady}
// //                                                 onMouseDown={e => e.preventDefault()} onClick={() => applyFormatting(b.key)}>
// //                                                 {b.icon}
// //                                             </button>
// //                                         ))}
// //                                     </React.Fragment>
// //                                 ))}

// //                                 <span className="hub-toolbar-sep" />

// //                                 <button type="button" className="hub-tool" title="Mention someone (@)" aria-label="Mention someone" disabled={!feedReady}
// //                                     onMouseDown={e => e.preventDefault()}
// //                                     onClick={() => { editorRef.current?.focus(); document.execCommand('insertText', false, '@'); syncEditorState(); }}>
// //                                     <AtSign size={14} />
// //                                 </button>
// //                                 <button type="button" className={`hub-tool ${showEmojiPopover ? 'active' : ''}`} title="Insert emoji" aria-label="Insert emoji" disabled={!feedReady}
// //                                     onMouseDown={e => e.preventDefault()} onClick={() => setShowEmojiPopover(p => !p)}>
// //                                     <Smile size={14} />
// //                                 </button>

// //                                 <button type="button" className="lfm-btn lfm-btn--primary lfm-btn--sm" onClick={() => setShowSnippetModal(true)} disabled={!feedReady} style={{ marginLeft: 6, padding: '0.25rem 0.7rem' }}>
// //                                     <Terminal size={12} color="var(--mlab-green)" /> Snippet
// //                                 </button>
// //                             </div>

// //                             <div className="hub-editor-row">
// //                                 <input ref={fileInputRef} type="file" onChange={handleFileSelect} style={{ display: 'none' }} />
// //                                 <button type="button" className="hub-tool" onClick={() => fileInputRef.current?.click()} disabled={!feedReady} aria-label="Attach file" style={{ padding: 6 }}><Paperclip size={18} /></button>
// //                                 <div
// //                                     ref={editorRef}
// //                                     role="textbox"
// //                                     aria-label="Message"
// //                                     aria-multiline="true"
// //                                     contentEditable={feedReady}
// //                                     suppressContentEditableWarning
// //                                     className="mlab-composer-editor"
// //                                     data-placeholder={`Message ${activeDmUser ? activeDmUser.fullName : '#' + (activeTitle || 'general')} (type @ to mention)...`}
// //                                     onInput={syncEditorState}
// //                                     onKeyDown={handleEditorKeyDown}
// //                                     onKeyUp={updateActiveFormats}
// //                                     onMouseUp={updateActiveFormats}
// //                                     onPaste={handleEditorPaste}
// //                                 />
// //                                 <button type="button" className="lfm-btn lfm-btn--green" onClick={() => handleSendMessage()}
// //                                     disabled={isSending || !feedReady || (!hasDraft && !stagedAttachment)} aria-label="Send">
// //                                     {isSending ? <Loader2 size={15} className="lfm-spin" /> : <><Send size={14} /> Send</>}
// //                                 </button>
// //                             </div>
// //                         </div>
// //                         <div className="hub-hint">
// //                             Return to send • Shift + Return for new line • Ctrl+B / I / E to format • Click a name or avatar to view a profile
// //                         </div>
// //                     </div>
// //                 </section>

// //                 {/* ── COLUMN 3: PROFILE DRAWER ── */}
// //                 {inspectedPerson && (
// //                     <ProfileInspectorDrawer
// //                         person={inspectedPerson}
// //                         isOnline={onlineUserIds.has(inspectedPerson.uid)}
// //                         cohortName={activeCohortName}
// //                         isSelf={inspectedPerson.uid === user.uid}
// //                         canSeeEmail={isStaff}
// //                         onClose={() => setInspectedPerson(null)}
// //                         onMessageUser={openDirectMessage}
// //                     />
// //                 )}
// //             </div>

// //             {/* ── CREATE CHANNEL MODAL ── */}
// //             {showCreateModal && (
// //                 <ModalShell
// //                     title={<><Hash size={16} /> Create Channel</>}
// //                     onClose={() => setShowCreateModal(false)}
// //                     footer={
// //                         <>
// //                             <button type="button" className="lfm-btn lfm-btn--ghost" onClick={() => setShowCreateModal(false)}>Cancel</button>
// //                             <button type="submit" form="hub-create-channel-form" className="lfm-btn lfm-btn--primary" disabled={isCreatingChannel || !newChannelName.trim()}>
// //                                 {isCreatingChannel ? <><Loader2 size={13} className="lfm-spin" /> Creating…</> : <><Plus size={13} /> Create Channel</>}
// //                             </button>
// //                         </>
// //                     }
// //                 >
// //                     <form id="hub-create-channel-form" onSubmit={handleCreateChannel} noValidate style={{ display: 'flex', flexDirection: 'column', gap: '1.25rem' }}>
// //                         <div>
// //                             <div className="lfm-section-hdr"><Hash size={13} /> Channel Details</div>
// //                             <div className="lfm-fg">
// //                                 <label htmlFor="hub-new-channel">Channel Name *</label>
// //                                 <input id="hub-new-channel" autoFocus className="lfm-input mlab-hub-input" value={newChannelName} onChange={e => setNewChannelName(e.target.value)} placeholder="e.g. project-help" maxLength={40} />
// //                             </div>
// //                         </div>
// //                         <div className="lfm-flags-panel">
// //                             <label className="lfm-checkbox-row">
// //                                 <input type="checkbox" checked={isNewChannelPrivate} onChange={e => setIsNewChannelPrivate(e.target.checked)} />
// //                                 <Lock size={13} /> Make private (invite only)
// //                             </label>
// //                         </div>
// //                         {isNewChannelPrivate && (
// //                             <div>
// //                                 <div className="lfm-section-hdr"><Users size={13} /> Invite Members</div>
// //                                 <div className="hub-pick-panel">
// //                                     <LoadGate status={rosterStatus} onRetry={() => setRosterRetryNonce(n => n + 1)} errorLabel="the member list"
// //                                         skeleton={<>{[0, 1, 2, 3].map(i => <MemberRowSkeleton key={i} />)}</>}>
// //                                         {allMentionableUsers.map(u => (
// //                                             <label key={u.uid} className="lfm-checkbox-row" style={{ padding: '5px 4px' }}>
// //                                                 <input type="checkbox" checked={selectedMembers.includes(u.uid)}
// //                                                     onChange={e => setSelectedMembers(p => e.target.checked ? [...p, u.uid] : p.filter(x => x !== u.uid))} />
// //                                                 {u.fullName}
// //                                             </label>
// //                                         ))}
// //                                     </LoadGate>
// //                                 </div>
// //                             </div>
// //                         )}
// //                     </form>
// //                 </ModalShell>
// //             )}

// //             {/* ── MANAGE MEMBERS MODAL ── */}
// //             {showManageMembersModal && (
// //                 <ModalShell
// //                     title={<><Users size={16} /> Manage Members · #{activeChannelData?.name}</>}
// //                     onClose={() => setShowManageMembersModal(false)}
// //                     width={580}
// //                     height={600}
// //                     footer={<button type="button" className="lfm-btn lfm-btn--ghost" onClick={() => setShowManageMembersModal(false)}>Done</button>}
// //                 >
// //                     <div className="lfm-fg" style={{ flexShrink: 0 }}>
// //                         <label>Filter Roster</label>
// //                         <input className="lfm-input mlab-hub-input" aria-label="Search members" value={memberSearchQuery} onChange={e => setMemberSearchQuery(e.target.value)} placeholder="Search members…" />
// //                     </div>
// //                     <div className="lfm-tabs" style={{ flexShrink: 0 }}>
// //                         {(['all', 'in_channel', 'available'] as const).map(t => (
// //                             <button key={t} type="button" className={`lfm-tab ${memberFilterTab === t ? 'active' : ''}`} onClick={() => setMemberFilterTab(t)}>
// //                                 {t === 'all' ? 'All' : t === 'in_channel' ? 'In Channel' : 'Available'}
// //                             </button>
// //                         ))}
// //                     </div>
// //                     <div style={{ flex: 1, minHeight: 0, overflowY: 'auto' }}>
// //                         <LoadGate status={rosterStatus} onRetry={() => setRosterRetryNonce(n => n + 1)} errorLabel="the member list"
// //                             skeleton={<>{[0, 1, 2, 3, 4].map(i => <MemberRowSkeleton key={i} />)}</>}>
// //                             {memberList.length === 0 ? (
// //                                 <div className="hub-empty" style={{ minHeight: 200 }}><span>No members match.</span></div>
// //                             ) : memberList.slice(0, 200).map(u => {
// //                                 const isMember = !!activeChannelData?.members?.includes(u.uid);
// //                                 return (
// //                                     <div key={u.uid} className="hub-member-row">
// //                                         <div style={{ display: 'flex', alignItems: 'center', gap: 10, minWidth: 0 }}>
// //                                             <span className="hub-avatar" style={{ width: 32, height: 32, fontSize: '0.72rem' }}>
// //                                                 {u.photoURL ? <img src={u.photoURL} alt={u.fullName} /> : initials(u.fullName)}
// //                                             </span>
// //                                             <div style={{ minWidth: 0 }}>
// //                                                 <div className="hub-member-name">{u.fullName}</div>
// //                                                 <div className="hub-member-role">{u.role}</div>
// //                                             </div>
// //                                         </div>
// //                                         <button type="button" className="lfm-btn lfm-btn--ghost lfm-btn--sm" disabled={updatingMemberId === u.uid} onClick={() => toggleMember(u.uid, isMember)}
// //                                             style={isMember ? { color: '#991b1b', borderColor: '#fecaca' } : { borderColor: 'var(--mlab-green)' }}>
// //                                             {updatingMemberId === u.uid ? <Loader2 size={12} className="lfm-spin" /> : isMember ? <UserMinus size={12} /> : <UserPlus size={12} />}
// //                                             {isMember ? 'Remove' : 'Add'}
// //                                         </button>
// //                                     </div>
// //                                 );
// //                             })}
// //                             {memberList.length > 200 && <p style={{ textAlign: 'center', color: 'var(--mlab-grey)', fontSize: '0.75rem' }}>Showing 200 of {memberList.length} — refine your search.</p>}
// //                         </LoadGate>
// //                     </div>
// //                 </ModalShell>
// //             )}

// //             {/* ── FORWARD MODAL ── */}
// //             {forwardingMsg && (
// //                 <ModalShell
// //                     title={<><Share2 size={16} /> Forward Message To…</>}
// //                     onClose={() => setForwardingMsg(null)}
// //                     width={420}
// //                     footer={<button type="button" className="lfm-btn lfm-btn--ghost" onClick={() => setForwardingMsg(null)}>Cancel</button>}
// //                 >
// //                     <div className="lfm-section-hdr"><Hash size={13} /> Choose a channel</div>
// //                     <div>
// //                         {visibleChannels.map(c => (
// //                             <button key={c.id} type="button" className="hub-list-btn" onClick={() => executeForward(c.id)}>
// //                                 {c.isPrivate ? <Lock size={14} color="var(--mlab-green-dark)" /> : <Hash size={14} color="var(--mlab-green-dark)" />} {c.name}
// //                             </button>
// //                         ))}
// //                     </div>
// //                 </ModalShell>
// //             )}

// //             {/* ── SNIPPET MODAL ── */}
// //             {showSnippetModal && (
// //                 <ModalShell
// //                     title={<><Terminal size={16} /> Share Code Snippet</>}
// //                     onClose={() => setShowSnippetModal(false)}
// //                     width={680}
// //                     footer={
// //                         <>
// //                             <button type="button" className="lfm-btn lfm-btn--ghost" onClick={() => setShowSnippetModal(false)}>Cancel</button>
// //                             <button type="submit" form="hub-snippet-form" className="lfm-btn lfm-btn--primary" disabled={isSending || !snippetCode.trim()}>
// //                                 {isSending ? <><Loader2 size={13} className="lfm-spin" /> Sending…</> : <><Send size={13} /> Send Snippet</>}
// //                             </button>
// //                         </>
// //                     }
// //                 >
// //                     <form id="hub-snippet-form" onSubmit={handleSendSnippet} noValidate style={{ display: 'flex', flexDirection: 'column', gap: '1rem' }}>
// //                         <div className="lfm-grid">
// //                             <div className="lfm-fg">
// //                                 <label>Language</label>
// //                                 <select className="lfm-input lfm-select mlab-hub-input" aria-label="Language" value={snippetLanguage} onChange={e => setSnippetLanguage(e.target.value)}>
// //                                     {SNIPPET_LANGUAGES.map(l => <option key={l} value={l}>{l}</option>)}
// //                                 </select>
// //                             </div>
// //                             <div className="lfm-fg">
// //                                 <label>Comment (Optional)</label>
// //                                 <input className="lfm-input mlab-hub-input" aria-label="Comment" value={snippetComment} onChange={e => setSnippetComment(e.target.value)} placeholder="Add a comment" maxLength={300} />
// //                             </div>
// //                             <div className="lfm-fg lfm-fg--full">
// //                                 <label>Code *</label>
// //                                 <textarea className="lfm-input mlab-snippet-code" aria-label="Code" value={snippetCode} onChange={e => setSnippetCode(e.target.value)} rows={12} placeholder="Paste your code here…" spellCheck={false} />
// //                             </div>
// //                         </div>
// //                     </form>
// //                 </ModalShell>
// //             )}

// //             {/* ── CODE VIEW MODAL ── */}
// //             {activeCodeModal && (
// //                 <ModalShell
// //                     title={<><Code size={16} /> {activeCodeModal.language} · {activeCodeModal.lineCount} lines</>}
// //                     onClose={closeCodeModal}
// //                     width={920}
// //                     height={740}
// //                 >
// //                     <div className="mlab-codeblock" style={{ flex: 1, overflow: 'auto', margin: 0 }}>
// //                         <HighlightedCode code={activeCodeModal.code} language={activeCodeModal.language} showLineNumbers padding={14} />
// //                     </div>
// //                 </ModalShell>
// //             )}

// //             {/* ── ATTACHMENT PREVIEW MODAL ── */}
// //             {previewFile && isSafeHttpUrl(previewFile.url) && (
// //                 <ModalShell
// //                     title={<><FileText size={16} /> {previewFile.name}</>}
// //                     onClose={closePreview}
// //                     width={920}
// //                     height={740}
// //                     footer={
// //                         <>
// //                             <button type="button" className="lfm-btn lfm-btn--ghost" onClick={closePreview}>Close</button>
// //                             <a href={previewFile.url} target="_blank" rel="noopener noreferrer" download className="lfm-btn lfm-btn--primary" style={{ textDecoration: 'none' }}>
// //                                 <Download size={13} /> Download
// //                             </a>
// //                         </>
// //                     }
// //                 >
// //                     {previewFile.type?.startsWith('image/') ? (
// //                         <img src={previewFile.url} alt={previewFile.name} style={{ maxWidth: '100%', maxHeight: '100%', display: 'block', margin: '0 auto', objectFit: 'contain' }} />
// //                     ) : previewFile.type === 'application/pdf' ? (
// //                         <iframe src={previewFile.url} title={previewFile.name} sandbox="allow-same-origin" style={{ width: '100%', flex: 1, minHeight: 480, border: '2px solid var(--mlab-border)' }} />
// //                     ) : (
// //                         <div className="hub-empty">
// //                             <div className="hub-empty-icon"><FileText size={26} /></div>
// //                             <strong>No preview available</strong>
// //                             <span>{formatBytes(previewFile.size)} — download to open.</span>
// //                         </div>
// //                     )}
// //                 </ModalShell>
// //             )}
// //         </div>
// //     );

// //     return isChatFullscreen && typeof document !== 'undefined'
// //         ? createPortal(hubContent, document.body)
// //         : hubContent;
// // };

// // export const CommunityHub: React.FC<CommunityHubProps> = props => (
// //     <HubErrorBoundary>
// //         <CommunityHubInner {...props} />
// //     </HubErrorBoundary>
// // );

// // export default CommunityHub;



// // // // src/components/views/ViewPortfolio/CommunityHub.tsx

// // // import React, {
// // //     useState, useEffect, useLayoutEffect, useRef, useMemo, useCallback, memo, lazy, Suspense
// // // } from 'react';
// // // import { createPortal } from 'react-dom';
// // // import {
// // //     collection, query, where, orderBy, limit, startAfter, onSnapshot, addDoc, serverTimestamp,
// // //     doc, updateDoc, arrayUnion, arrayRemove, getDocs, getDoc, setDoc, documentId, deleteDoc,
// // //     type QueryDocumentSnapshot
// // // } from 'firebase/firestore';
// // // import { ref, uploadBytesResumable, getDownloadURL } from 'firebase/storage';
// // // import {
// // //     Hash, Send, MessageSquare, Loader2, Bot, ShieldCheck, Plus, Lock, X,
// // //     Paperclip, Bold, Italic, Strikethrough, List, ListOrdered, Quote, Link2, Smile, RemoveFormatting,
// // //     Code, Terminal, Check, Users, Search,
// // //     UserPlus, UserMinus, ChevronUp, ChevronDown, FileText, Image as ImageIcon, ExternalLink,
// // //     Download, AtSign, CornerUpLeft, Share2, Maximize2, Minimize2, RefreshCw, WifiOff,
// // //     User as UserIcon, Layers, Mail, AlertCircle, SmilePlus, Trash2, ArrowDown
// // // } from 'lucide-react';
// // // import ReactMarkdown from 'react-markdown';
// // // import { db, storage } from '../../lib/firebase';
// // // // Shared design system: --mlab-* tokens, Oswald/Trebuchet fonts, .lfm-* component classes
// // // import '../../components/admin/LearnerFormModal/LearnerFormModal.css';

// // // /* ============================================================
// // //    TYPES
// // //    ============================================================ */

// // // export interface CommunityHubProps {
// // //     cohortId: string;
// // //     user: { uid: string; fullName: string; role: string };
// // //     cohorts?: Array<{ id: string; name: string }>;
// // //     onCohortChange?: (cohortId: string) => void;
// // // }

// // // export interface AttachmentItem {
// // //     name: string;
// // //     url: string;
// // //     size: number;
// // //     type: string;
// // // }

// // // export interface LinkPreviewData {
// // //     url: string;
// // //     title: string;
// // //     description?: string;
// // //     image?: string;
// // //     siteName?: string;
// // //     favicon?: string;
// // // }

// // // interface ChatMessage {
// // //     id: string;
// // //     text: string;
// // //     senderId: string;
// // //     channelId: string;
// // //     senderName: string;
// // //     senderRole: string;
// // //     createdAt: any;
// // //     attachments?: AttachmentItem[];
// // //     mentions?: string[];
// // //     reactions?: Record<string, string[]>;
// // //     replyTo?: { id: string; senderName: string; text: string } | null;
// // //     forwardedFrom?: { channelName: string; originalSender: string };
// // // }

// // // interface UnreadStub {
// // //     channelId: string;
// // //     senderId: string;
// // //     ms: number;
// // // }

// // // interface Channel {
// // //     id: string;
// // //     name: string;
// // //     isPrivate: boolean;
// // //     isDirect?: boolean;
// // //     members: string[];
// // //     createdBy: string;
// // // }

// // // interface Person {
// // //     uid: string;
// // //     fullName: string;
// // //     role: string;
// // //     photoURL?: string;
// // //     bio?: string;
// // //     email?: string;
// // //     cohortName?: string;
// // // }

// // // type LoadStatus = 'loading' | 'ready' | 'error' | 'timeout';

// // // /* ============================================================
// // //    CONSTANTS
// // //    ============================================================ */

// // // const MAX_ATTACHMENT_SIZE_BYTES = 10 * 1024 * 1024;
// // // const MAX_MESSAGE_LENGTH = 4000;
// // // const MIN_SEND_INTERVAL_MS = 600;
// // // const LOAD_TIMEOUT_MS = 15000;
// // // const ROSTER_TTL_MS = 5 * 60 * 1000;
// // // const PROFILE_TTL_MS = 10 * 60 * 1000;
// // // const PRESENCE_HEARTBEAT_MS = 3 * 60 * 1000;
// // // const PRESENCE_STALE_MS = 8 * 60 * 1000;
// // // const PRESENCE_POLL_MS = 45 * 1000;
// // // const ENROLLMENT_TIMEOUT_MS = 12000;
// // // const ENRICH_TIMEOUT_MS = 10000;
// // // const DM_PAGE_SIZE = 100;
// // // const REACTION_EMOJIS = ['👍', '❤️', '😂', '🎉', '🙏'];
// // // const PICKER_EMOJIS = ['👍', '❤️', '😂', '🎉', '🙌', '🔥', '👏', '✅', '💡', '🚀', '👀', '🤔', '💯', '🙏', '⚡', '📌'];
// // // const STAFF_ROLES = ['admin', 'facilitator', 'assessor', 'moderator'];
// // // const BLOCKED_EXTENSIONS = new Set(['exe', 'bat', 'cmd', 'msi', 'scr', 'com', 'vbs', 'ps1', 'jar', 'apk', 'dmg']);
// // // const SNIPPET_LANGUAGES = ['html', 'css', 'javascript', 'typescript', 'tsx', 'jsx', 'json', 'python', 'java', 'kotlin', 'dart', 'sql', 'bash', 'text'];

// // // const DEBUG = (() => {
// // //     try { return typeof window !== 'undefined' && window.localStorage.getItem('mlab_debug') === '1'; }
// // //     catch { return false; }
// // // })();
// // // const dlog = (...args: unknown[]) => { if (DEBUG) console.log('[CommunityHub]', ...args); };

// // // /* ============================================================
// // //    PRIVACY HELPERS
// // //    ============================================================ */

// // // const looksSensitive = (value?: string | null): boolean =>
// // //     !!value && /\d{9,}/.test(String(value).replace(/[\s\-()]/g, ''));

// // // const looksLikeGovId = (value?: string | null): boolean =>
// // //     !!value && /^\d{10,}$/.test(String(value).replace(/[\s\-()+]/g, ''));

// // // const pseudonymFor = (uid: string): string => {
// // //     let h = 5381;
// // //     for (let i = 0; i < uid.length; i++) h = ((h << 5) + h) ^ uid.charCodeAt(i);
// // //     return `Learner ${(h >>> 0).toString(36).toUpperCase().padStart(4, '0').slice(-4)}`;
// // // };

// // // const safeName = (name: string | undefined | null, uid: string): string => {
// // //     const clean = (name || '').trim();
// // //     if (!clean || looksSensitive(clean)) return pseudonymFor(uid || 'unknown');
// // //     return clean;
// // // };

// // // const redactDigits = (text: string): string => (text || '').replace(/\d{9,}/g, '•••');

// // // const isSafeHttpUrl = (u?: string): boolean => !!u && /^https?:\/\//i.test(u);

// // // /* ============================================================
// // //    DATA LAYER (module-level caches → instant cohort re-visits)
// // //    ============================================================ */

// // // const collator = new Intl.Collator(undefined, { sensitivity: 'base' });

// // // const withTimeout = <T,>(p: Promise<T>, ms: number): Promise<T> =>
// // //     new Promise((resolve, reject) => {
// // //         const t = setTimeout(() => reject(new Error('TIMEOUT')), ms);
// // //         p.then(v => { clearTimeout(t); resolve(v); }, e => { clearTimeout(t); reject(e); });
// // //     });

// // // const profileName = (p: any): string =>
// // //     p ? (p.fullName || p.name || (p.firstName ? `${p.firstName} ${p.lastName || ''}`.trim() : '')) : '';

// // // interface CachedProfile {
// // //     name: string;
// // //     role: string;
// // //     photoURL?: string;
// // //     bio?: string;
// // //     email?: string;
// // //     at: number;
// // // }
// // // const profileCache = new Map<string, CachedProfile>();
// // // const rosterCache = new Map<string, { members: Person[]; at: number }>();
// // // const staffCache = new Map<string, { staff: Person[]; at: number }>();

// // // const chunk = <T,>(arr: T[], size: number): T[][] => {
// // //     const out: T[][] = [];
// // //     for (let i = 0; i < arr.length; i += size) out.push(arr.slice(i, i + size));
// // //     return out;
// // // };

// // // const getProfiles = async (ids: string[]): Promise<Map<string, CachedProfile>> => {
// // //     const out = new Map<string, CachedProfile>();
// // //     const missing: string[] = [];
// // //     const now = Date.now();
// // //     ids.forEach(id => {
// // //         const c = profileCache.get(id);
// // //         if (c && now - c.at < PROFILE_TTL_MS) out.set(id, c);
// // //         else missing.push(id);
// // //     });
// // //     if (missing.length > 0) {
// // //         const snaps = await Promise.all(
// // //             chunk(missing, 30).map(c => getDocs(query(collection(db, 'users'), where(documentId(), 'in', c))))
// // //         );
// // //         snaps.forEach(s => s.docs.forEach(d => {
// // //             const data = d.data();
// // //             const rawPhoto = data.photoURL || data.avatarUrl || data.avatar || data.profileImage || '';
// // //             const rawBio = data.bio || data.about || data.headline || '';
// // //             const p: CachedProfile = {
// // //                 name: profileName(data),
// // //                 role: String(data.role || ''),
// // //                 photoURL: isSafeHttpUrl(rawPhoto) ? rawPhoto : undefined,
// // //                 bio: rawBio ? redactDigits(String(rawBio).trim()).slice(0, 280) : undefined,
// // //                 email: data.email ? String(data.email).trim() : undefined,
// // //                 at: now,
// // //             };
// // //             profileCache.set(d.id, p);
// // //             out.set(d.id, p);
// // //         }));
// // //     }
// // //     return out;
// // // };

// // // const resolveAuthUidsByIdNumbers = async (idNumbers: string[]): Promise<Map<string, string>> => {
// // //     const map = new Map<string, string>();
// // //     const uniq = Array.from(new Set(idNumbers.filter(Boolean)));
// // //     if (uniq.length === 0) return map;
// // //     const snaps = await Promise.all(
// // //         chunk(uniq, 30).map(c => getDocs(query(collection(db, 'users'), where('idNumber', 'in', c))))
// // //     );
// // //     snaps.forEach(s => s.docs.forEach(d => {
// // //         const idNum = d.get('idNumber');
// // //         if (idNum) map.set(String(idNum).trim(), d.id);
// // //     }));
// // //     return map;
// // // };

// // // /** Logs how long each network step takes and which one stalls (always warns on timeout/failure). */
// // // const timed = async <T,>(label: string, p: Promise<T>, ms: number): Promise<T> => {
// // //     const t0 = performance.now();
// // //     try {
// // //         const v = await withTimeout(p, ms);
// // //         dlog(`${label}: ${Math.round(performance.now() - t0)}ms`);
// // //         return v;
// // //     } catch (e: any) {
// // //         console.warn(
// // //             `[CommunityHub] ${label} ${e?.message === 'TIMEOUT' ? 'TIMED OUT' : 'FAILED'} after ${Math.round(performance.now() - t0)}ms`,
// // //             e?.code || e?.message || ''
// // //         );
// // //         throw e;
// // //     }
// // // };

// // // interface RosterDraft {
// // //     resolved: Map<string, { storedName: string; role: string }>;
// // //     pending: { learnerId: string; storedName: string; role: string }[];
// // // }

// // // /** PHASE 1 — one cheap read. Members are usable straight away (no profile lookups needed). */
// // // const fetchEnrollmentDraft = async (cohortId: string, selfUid: string): Promise<RosterDraft> => {
// // //     const snap = await getDocs(query(collection(db, 'enrollments'), where('cohortId', '==', cohortId)));
// // //     const resolved: RosterDraft['resolved'] = new Map();
// // //     const pending: RosterDraft['pending'] = [];

// // //     snap.docs.forEach(d => {
// // //         const data = d.data();
// // //         const status = String(data.status || '').toLowerCase();
// // //         if (status.includes('drop') || status.includes('withdrawn')) return;

// // //         const authUidRaw = data.authUid ? String(data.authUid).trim() : '';
// // //         const authUidValid = !!authUidRaw && !looksLikeGovId(authUidRaw);
// // //         const storedName = data.fullName || data.learnerName || data.name || '';
// // //         const role = data.role || 'learner';

// // //         if (authUidValid) {
// // //             if (authUidRaw !== selfUid) resolved.set(authUidRaw, { storedName, role });
// // //         } else if (data.learnerId) {
// // //             pending.push({ learnerId: String(data.learnerId).trim(), storedName, role });
// // //         }
// // //     });
// // //     return { resolved, pending };
// // // };

// // // /** Sanitised people list from a draft. Name order: fresh profile → cached profile → stored name → pseudonym. Never an ID. */
// // // const draftToPeople = (draft: Pick<RosterDraft, 'resolved'>, profiles?: Map<string, CachedProfile>): Person[] => {
// // //     const members: Person[] = Array.from(draft.resolved.entries()).map(([uid, info]) => {
// // //         const prof = profiles?.get(uid) || profileCache.get(uid);
// // //         return {
// // //             uid,
// // //             fullName: safeName(prof?.name || info.storedName, uid),
// // //             role: info.role,
// // //             photoURL: prof?.photoURL,
// // //             bio: prof?.bio,
// // //             email: prof?.email,
// // //         };
// // //     });
// // //     members.sort((a, b) => collator.compare(a.fullName, b.fullName));
// // //     return members;
// // // };

// // // /** PHASE 2 — profile + idNumber lookups (names, avatars, bios, learners with no authUid). Runs in the background. */
// // // const enrichDraft = async (draft: RosterDraft, selfUid: string): Promise<Person[]> => {
// // //     const resolved = new Map(draft.resolved);

// // //     const [profilesA, idMap] = await Promise.all([
// // //         getProfiles(Array.from(resolved.keys())),
// // //         draft.pending.length > 0
// // //             ? resolveAuthUidsByIdNumbers(draft.pending.map(p => p.learnerId)).catch(err => {
// // //                 console.warn('[CommunityHub] idNumber lookup failed:', err?.message);
// // //                 return new Map<string, string>();
// // //             })
// // //             : Promise.resolve(new Map<string, string>())
// // //     ]);

// // //     const extraUids: string[] = [];
// // //     draft.pending.forEach(p => {
// // //         const uid = idMap.get(p.learnerId);
// // //         if (uid && uid !== selfUid && !resolved.has(uid)) {
// // //             resolved.set(uid, { storedName: p.storedName, role: p.role });
// // //             extraUids.push(uid);
// // //         }
// // //     });
// // //     const profilesB = extraUids.length > 0 ? await getProfiles(extraUids) : new Map<string, CachedProfile>();

// // //     return draftToPeople({ resolved }, new Map([...profilesA, ...profilesB]));
// // // };

// // // const loadStaff = async (cohortId: string): Promise<Person[]> => {
// // //     const snap = await getDoc(doc(db, 'cohorts', cohortId));
// // //     if (!snap.exists()) return [];
// // //     const c = snap.data();
// // //     const ids = [c.facilitatorId, c.assessorId, c.moderatorId].filter(Boolean) as string[];
// // //     if (ids.length === 0) return [];
// // //     const profiles = await getProfiles(ids);
// // //     const roleFor = (id: string) =>
// // //         id === c.facilitatorId ? 'facilitator' : id === c.assessorId ? 'assessor' : 'moderator';
// // //     return ids
// // //         .filter(id => profiles.has(id))
// // //         .map(id => {
// // //             const p = profiles.get(id)!;
// // //             return {
// // //                 uid: id,
// // //                 fullName: safeName(p.name || 'Staff Member', id),
// // //                 role: p.role || roleFor(id),
// // //                 photoURL: p.photoURL,
// // //                 bio: p.bio,
// // //                 email: p.email,
// // //             };
// // //         });
// // // };

// // // /* ============================================================
// // //    GENERAL HELPERS
// // //    ============================================================ */

// // // const formatBytes = (bytes: number): string => {
// // //     if (!bytes) return '0 Bytes';
// // //     const k = 1024;
// // //     const sizes = ['Bytes', 'KB', 'MB', 'GB'];
// // //     const i = Math.floor(Math.log(bytes) / Math.log(k));
// // //     return parseFloat((bytes / Math.pow(k, i)).toFixed(1)) + ' ' + sizes[i];
// // // };

// // // const timeFmt = new Intl.DateTimeFormat(undefined, { hour: '2-digit', minute: '2-digit' });
// // // const formatTime = (ms: number): string => timeFmt.format(new Date(ms));

// // // const dayFmt = new Intl.DateTimeFormat(undefined, { weekday: 'long', day: 'numeric', month: 'long' });
// // // const formatDayLabel = (ms: number): string => {
// // //     const d = new Date(ms);
// // //     const today = new Date();
// // //     const yesterday = new Date();
// // //     yesterday.setDate(today.getDate() - 1);
// // //     if (d.toDateString() === today.toDateString()) return 'Today';
// // //     if (d.toDateString() === yesterday.toDateString()) return 'Yesterday';
// // //     return dayFmt.format(d);
// // // };

// // // const GROUP_WINDOW_MS = 5 * 60 * 1000;
// // // const QUICK_REACTIONS = ['👍', '❤️', '😂'];

// // // /** "You, Alice and 2 others" — current user always listed first. */
// // // const joinNames = (names: string[]): string => {
// // //     if (names.length <= 1) return names[0] || '';
// // //     if (names.length <= 3) return `${names.slice(0, -1).join(', ')} and ${names[names.length - 1]}`;
// // //     const rest = names.length - 3;
// // //     return `${names.slice(0, 3).join(', ')} and ${rest} other${rest > 1 ? 's' : ''}`;
// // // };

// // // const extractUrls = (text: string): string[] => {
// // //     if (!text || !text.includes('http')) return [];
// // //     const stripped = text.replace(/```[\s\S]*?```/g, '').replace(/`[^`]*?`/g, '');
// // //     const matches = stripped.match(/(https?:\/\/[^\s]+)/g);
// // //     if (!matches) return [];
// // //     return Array.from(new Set(matches.map(url => url.replace(/[.,;:!?)]+$/, ''))));
// // // };

// // // /** True when the message text is nothing more than raw URL(s) and whitespace. */
// // // const isLinkOnlyMessage = (text: string, urls: string[]): boolean => {
// // //     if (!text || urls.length === 0) return false;
// // //     let remainder = text.trim();
// // //     urls.forEach(u => {
// // //         remainder = remainder.split(u).join('');
// // //     });
// // //     return remainder.replace(/[\s,;|]+/g, '').length === 0;
// // // };

// // // /** Shortens long raw URLs in prose (e.g. "id5.cloud.huawei.com/CAS/portal/…") while keeping full href. */
// // // const formatShortUrlLabel = (rawUrl: string, maxLen = 46): string => {
// // //     if (rawUrl.length <= maxLen) return rawUrl;
// // //     try {
// // //         const u = new URL(rawUrl);
// // //         const clean = `${u.hostname.replace(/^www\./, '')}${u.pathname === '/' ? '' : u.pathname}`;
// // //         return clean.length > maxLen ? `${clean.slice(0, maxLen - 1)}…` : `${clean}…`;
// // //     } catch {
// // //         return `${rawUrl.slice(0, maxLen - 1)}…`;
// // //     }
// // // };

// // // const linkPreviewCache = new Map<string, LinkPreviewData | null>();
// // // const linkPreviewInflight = new Map<string, Promise<LinkPreviewData | null>>();

// // // const buildFallbackPreview = (rawUrl: string): LinkPreviewData | null => {
// // //     if (!isSafeHttpUrl(rawUrl)) return null;
// // //     try {
// // //         const u = new URL(rawUrl);
// // //         const host = u.hostname.replace(/^www\./, '');
// // //         const favicon = `https://www.google.com/s2/favicons?domain=${encodeURIComponent(host)}&sz=128`;

// // //         // Rich instant preview for YouTube URLs without waiting on external metadata
// // //         const ytMatch =
// // //             u.hostname.includes('youtube.com')
// // //                 ? u.searchParams.get('v')
// // //                 : u.hostname === 'youtu.be'
// // //                     ? u.pathname.slice(1).split('/')[0]
// // //                     : null;
// // //         if (ytMatch) {
// // //             return {
// // //                 url: rawUrl,
// // //                 title: 'YouTube Video',
// // //                 description: rawUrl,
// // //                 image: `https://img.youtube.com/vi/${ytMatch}/hqdefault.jpg`,
// // //                 siteName: 'YouTube',
// // //                 favicon,
// // //             };
// // //         }

// // //         const pathLabel = u.pathname && u.pathname !== '/' ? decodeURIComponent(u.pathname) : '';
// // //         return {
// // //             url: rawUrl,
// // //             title: pathLabel ? `${host}${pathLabel}` : host,
// // //             siteName: host,
// // //             favicon,
// // //         };
// // //     } catch {
// // //         return null;
// // //     }
// // // };

// // // const fetchLinkPreview = async (rawUrl: string): Promise<LinkPreviewData | null> => {
// // //     if (!isSafeHttpUrl(rawUrl)) return null;
// // //     if (linkPreviewCache.has(rawUrl)) return linkPreviewCache.get(rawUrl) ?? null;
// // //     if (linkPreviewInflight.has(rawUrl)) return linkPreviewInflight.get(rawUrl)!;

// // //     const task = (async (): Promise<LinkPreviewData | null> => {
// // //         const fallback = buildFallbackPreview(rawUrl);
// // //         try {
// // //             const res = await withTimeout(
// // //                 fetch(`https://api.microlink.io/?url=${encodeURIComponent(rawUrl)}`),
// // //                 6500
// // //             );
// // //             if (!res.ok) {
// // //                 linkPreviewCache.set(rawUrl, fallback);
// // //                 return fallback;
// // //             }
// // //             const json = await res.json();
// // //             const d = json?.data;
// // //             if (!d || (!d.title && !d.description && !d.image?.url)) {
// // //                 linkPreviewCache.set(rawUrl, fallback);
// // //                 return fallback;
// // //             }
// // //             const imgUrl = isSafeHttpUrl(d.image?.url) ? d.image.url : fallback?.image;
// // //             const logoUrl = isSafeHttpUrl(d.logo?.url) ? d.logo.url : fallback?.favicon;
// // //             const preview: LinkPreviewData = {
// // //                 url: rawUrl,
// // //                 title: String(d.title || fallback?.title || rawUrl).slice(0, 140),
// // //                 description: d.description ? String(d.description).slice(0, 220) : undefined,
// // //                 image: imgUrl,
// // //                 siteName: String(d.publisher || fallback?.siteName || '').slice(0, 60),
// // //                 favicon: logoUrl,
// // //             };
// // //             linkPreviewCache.set(rawUrl, preview);
// // //             return preview;
// // //         } catch {
// // //             linkPreviewCache.set(rawUrl, fallback);
// // //             return fallback;
// // //         } finally {
// // //             linkPreviewInflight.delete(rawUrl);
// // //         }
// // //     })();

// // //     linkPreviewInflight.set(rawUrl, task);
// // //     return task;
// // // };

// // // const toMs = (createdAt: any): number => {
// // //     if (!createdAt) return Date.now();
// // //     if (typeof createdAt.toMillis === 'function') return createdAt.toMillis();
// // //     if (createdAt.seconds) return createdAt.seconds * 1000;
// // //     const parsed = new Date(createdAt).getTime();
// // //     return isNaN(parsed) ? 0 : parsed;
// // // };
// // // const getMsgTimeMs = (msg: ChatMessage): number => toMs(msg.createdAt);

// // // const formatChatText = (text: string, knownNames: string[] = []): string => {
// // //     if (!text) return '';
// // //     const parts = text.split(/(```[\s\S]*?```)/g);
// // //     return parts.map(part => {
// // //         if (part.startsWith('```')) return part;
// // //         let formatted = part.replace(/\n/g, '  \n');
// // //         knownNames.forEach(name => {
// // //             const n = name.trim();
// // //             if (!n) return;
// // //             const escaped = n.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
// // //             formatted = formatted.replace(new RegExp(`@${escaped}(?![\\w])`, 'g'), `[@${n}](#mention)`);
// // //         });
// // //         return formatted;
// // //     }).join('');
// // // };

// // // const initials = (name: string): string =>
// // //     name.split(/\s+/).filter(Boolean).slice(0, 2).map(s => s[0]?.toUpperCase() || '').join('') || '?';

// // // const sanitizeFileName = (name: string): string => name.replace(/[^\w.\-]+/g, '_').slice(-120);

// // // const sameSet = (a: Set<string>, b: Set<string>): boolean => {
// // //     if (a.size !== b.size) return false;
// // //     for (const v of a) if (!b.has(v)) return false;
// // //     return true;
// // // };

// // // const serializePre = (el: HTMLElement): string => {
// // //     let out = '';
// // //     el.childNodes.forEach(n => {
// // //         if (n.nodeType === Node.TEXT_NODE) {
// // //             out += (n.textContent || '').replace(/\u00A0/g, ' ');
// // //         } else if (n.nodeType === Node.ELEMENT_NODE) {
// // //             const c = n as HTMLElement;
// // //             if (c.tagName === 'BR') out += '\n';
// // //             else if (c.tagName === 'DIV' || c.tagName === 'P') out += serializePre(c) + '\n';
// // //             else out += (c.textContent || '').replace(/\u00A0/g, ' ');
// // //         }
// // //     });
// // //     return out.replace(/\n+$/, '');
// // // };

// // // const htmlToMarkdown = (root: HTMLElement): string => {
// // //     const walk = (node: Node): string => {
// // //         if (node.nodeType === Node.TEXT_NODE) return (node.textContent || '').replace(/\u00A0/g, ' ');
// // //         if (node.nodeType !== Node.ELEMENT_NODE) return '';
// // //         const el = node as HTMLElement;
// // //         const tag = el.tagName.toLowerCase();

// // //         if (tag === 'ul') {
// // //             const items = Array.from(el.children)
// // //                 .filter(c => c.tagName.toLowerCase() === 'li')
// // //                 .map(li => `- ${Array.from(li.childNodes).map(walk).join('').trim()}`);
// // //             return '\n' + items.join('\n') + '\n';
// // //         }
// // //         if (tag === 'ol') {
// // //             const items = Array.from(el.children)
// // //                 .filter(c => c.tagName.toLowerCase() === 'li')
// // //                 .map((li, idx) => `${idx + 1}. ${Array.from(li.childNodes).map(walk).join('').trim()}`);
// // //             return '\n' + items.join('\n') + '\n';
// // //         }
// // //         if (tag === 'blockquote') {
// // //             const lines = Array.from(el.childNodes).map(walk).join('').trim().split('\n');
// // //             return '\n' + lines.map(l => `> ${l}`).join('\n') + '\n';
// // //         }
// // //         if (tag === 'a') {
// // //             const href = el.getAttribute('href') || '';
// // //             const label = Array.from(el.childNodes).map(walk).join('').trim() || href;
// // //             return isSafeHttpUrl(href) ? `[${label}](${href})` : label;
// // //         }

// // //         const inner = Array.from(el.childNodes).map(walk).join('');
// // //         if (tag === 'br') return '\n';
// // //         if (tag === 'strong' || tag === 'b') return inner.trim() ? `**${inner}**` : inner;
// // //         if (tag === 'em' || tag === 'i') return inner.trim() ? `*${inner}*` : inner;
// // //         if (tag === 's' || tag === 'strike' || tag === 'del') return inner.trim() ? `~~${inner}~~` : inner;
// // //         if (tag === 'code') return inner.trim() ? `\`${inner}\`` : inner;
// // //         if (tag === 'pre') return '\n```\n' + serializePre(el) + '\n```\n';
// // //         if (tag === 'div' || tag === 'p') return inner + '\n';
// // //         return inner;
// // //     };
// // //     return Array.from(root.childNodes).map(walk).join('').replace(/\n{3,}/g, '\n\n').trim();
// // // };

// // // /* ============================================================
// // //    URL STATE (deep links: ?cohort=&channel=&dm=&q=)
// // //    ============================================================ */

// // // interface HubUrlState { cohort: string; channel: string; dm: string; q: string }

// // // const readHubUrlState = (): HubUrlState => {
// // //     const empty: HubUrlState = { cohort: '', channel: '', dm: '', q: '' };
// // //     if (typeof window === 'undefined') return empty;
// // //     try {
// // //         const sp = new URLSearchParams(window.location.search);
// // //         return {
// // //             cohort: sp.get('cohort')?.trim() || '',
// // //             channel: sp.get('channel')?.trim() || '',
// // //             dm: sp.get('dm')?.trim() || '',
// // //             q: sp.get('q')?.trim().slice(0, 60) || '',
// // //         };
// // //     } catch { return empty; }
// // // };

// // // const writeHubUrlParams = (patch: Partial<HubUrlState>): void => {
// // //     if (typeof window === 'undefined') return;
// // //     try {
// // //         const url = new URL(window.location.href);
// // //         (Object.keys(patch) as Array<keyof HubUrlState>).forEach(key => {
// // //             const value = (patch[key] || '').trim();
// // //             if (value) url.searchParams.set(key, value);
// // //             else url.searchParams.delete(key);
// // //         });
// // //         window.history.replaceState(null, '', url.toString());
// // //     } catch { /* ignore */ }
// // // };

// // // /* ============================================================
// // //    STYLES
// // //    Everything is built from the shared --mlab-* tokens and the
// // //    LearnerFormModal (.lfm-*) component classes. Hub-specific
// // //    classes (.hub-*) only add what the modal system doesn't have.
// // //    ============================================================ */

// // // const HubStyles: React.FC = memo(() => (
// // //     <style>{`
// // //         /* ── motion ── */
// // //         @keyframes mlab-skeleton-shimmer { 0% { background-position: 200% 0; } 100% { background-position: -200% 0; } }
// // //         .mlab-skeleton { background: linear-gradient(90deg, var(--mlab-border) 0%, var(--mlab-bg) 50%, var(--mlab-border) 100%); background-size: 200% 100%; animation: mlab-skeleton-shimmer 1.4s ease-in-out infinite; border-radius: 0; }
// // //         @keyframes mlab-fade-in { from { opacity: 0; transform: translateY(2px); } to { opacity: 1; transform: translateY(0); } }
// // //         .mlab-fade-in { animation: mlab-fade-in 0.2s ease-out; }
// // //         @media (prefers-reduced-motion: reduce) { .mlab-skeleton, .mlab-fade-in, .lfm-spin { animation: none !important; } }

// // //         /* ── focus + input guard (background-COLOR only so the .lfm-select arrow survives) ── */
// // //         .mlab-hub-input { background-color: var(--mlab-white) !important; color: var(--mlab-blue) !important; }
// // //         .mlab-hub-input::placeholder { color: var(--mlab-grey-lt) !important; opacity: 1; }
// // //         .mlab-snippet-code { background-color: #0d1117 !important; color: #e6edf3 !important; font-family: Consolas, Monaco, monospace; resize: vertical; }
// // //         .mlab-snippet-code::placeholder { color: #8b949e !important; opacity: 1; }
// // //         .mlab-hub-root button:focus-visible, .mlab-hub-root select:focus-visible, .mlab-hub-root [contenteditable="true"]:focus-visible { outline: 2px solid var(--mlab-green); outline-offset: 1px; }
// // //         .mlab-hub-root .lfm-btn { gap: 0.4rem; }

// // //         /* ── extra button variants (same language as .lfm-btn) ── */
// // //         .lfm-btn--green { background: var(--mlab-green); color: var(--mlab-blue); }
// // //         .lfm-btn--green:hover:not(:disabled) { background: var(--mlab-green-dark); }
// // //         .lfm-btn--sm { padding: 0.4rem 0.8rem; font-size: 0.66rem; }
// // //         .lfm-btn--block { width: 100%; justify-content: center; }

// // //         /* ── title bars (re-use the .lfm-header look at a smaller size) ── */
// // //         .hub-bar { padding: 0.6rem 1.1rem; min-height: 50px; gap: 0.75rem; }
// // //         .hub-bar .lfm-header__title { font-size: 0.85rem; min-width: 0; }
// // //         .hub-bar-actions { display: flex; align-items: center; gap: 0.5rem; flex-wrap: wrap; justify-content: flex-end; }

// // //         /* ── header chips + cohort select ── */
// // //         .hub-chip { display: inline-flex; align-items: center; justify-content: center; gap: 6px; font-family: var(--font-heading); font-size: 0.68rem; font-weight: 700; letter-spacing: 0.1em; text-transform: uppercase; padding: 6px 10px; border: 1px solid rgba(255,255,255,0.25); background: rgba(255,255,255,0.08); color: var(--mlab-white); }
// // //         .hub-chip svg { color: var(--mlab-green); }
// // //         .hub-chip--green { color: var(--mlab-green); }
// // //         .hub-cohort { display: inline-flex; align-items: center; gap: 8px; background: var(--mlab-white); border: 2px solid var(--mlab-blue); padding: 0 0 0 10px; font-family: var(--font-heading); font-size: 0.64rem; font-weight: 700; letter-spacing: 0.12em; text-transform: uppercase; color: var(--mlab-grey); margin: 0; }
// // //         .hub-cohort select { border: none; border-radius: 0; font-family: var(--font-heading); font-weight: 700; font-size: 0.78rem; letter-spacing: 0.04em; color: var(--mlab-blue); padding: 0.4rem 1.8rem 0.4rem 0.25rem; cursor: pointer; max-width: 260px; appearance: none; outline: none; }

// // //         /* ── sidebar nav rows (channels + DMs) ── */
// // //         .hub-nav-item { width: 100%; display: flex; align-items: center; gap: 0.5rem; padding: 0.5rem 0.6rem; margin-bottom: 2px; border: none; border-left: 4px solid transparent; background: transparent; color: var(--mlab-blue); font-family: var(--font-body); font-size: 0.82rem; cursor: pointer; text-align: left; border-radius: 0; transition: background 0.15s; }
// // //         .hub-nav-item:hover { background: var(--mlab-light-blue); }
// // //         .hub-nav-item.unread { font-weight: 700; }
// // //         .hub-nav-item.active { background: var(--mlab-blue); color: var(--mlab-white); border-left-color: var(--mlab-green); font-weight: 700; }
// // //         .hub-nav-item.active svg { color: var(--mlab-green); }
// // //         .hub-nav-label { flex: 1; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
// // //         .hub-dm-row { padding: 0.3rem 0.6rem; cursor: default; }
// // //         .hub-dm-main { flex: 1; min-width: 0; display: flex; align-items: center; gap: 8px; background: none; border: none; padding: 0; cursor: pointer; color: inherit; text-align: left; font: inherit; }
// // //         .hub-dm-info { background: none; border: none; padding: 3px; cursor: pointer; color: var(--mlab-grey); display: flex; flex-shrink: 0; }
// // //         .hub-nav-item.active .hub-dm-info { color: rgba(255,255,255,0.75); }
// // //         .hub-badge { background: var(--mlab-red); color: #fff; font-family: var(--font-heading); font-size: 0.6rem; font-weight: 700; letter-spacing: 0.04em; padding: 1px 6px; border-radius: 0; }
// // //         .hub-add-btn { background: var(--mlab-green); border: none; padding: 2px 5px; cursor: pointer; color: var(--mlab-blue); display: flex; border-radius: 0; }
// // //         .hub-add-btn:hover { background: var(--mlab-green-dark); }
// // //         .hub-search { position: relative; margin-bottom: 0.6rem; }
// // //         .hub-search svg { position: absolute; left: 8px; top: 50%; transform: translateY(-50%); color: var(--mlab-grey); pointer-events: none; }
// // //         .hub-search input { padding-left: 26px; font-size: 0.78rem; }

// // //         /* ── avatars + presence ── */
// // //         .hub-avatar { position: relative; display: flex; align-items: center; justify-content: center; flex-shrink: 0; overflow: hidden; border-radius: 0; background: var(--mlab-light-blue); color: var(--mlab-blue); border: 1px solid var(--mlab-blue); font-family: var(--font-heading); font-weight: 700; letter-spacing: 0.06em; padding: 0; }
// // //         .hub-avatar--own { background: var(--mlab-blue); color: var(--mlab-green); }
// // //         .hub-avatar img { width: 100%; height: 100%; object-fit: cover; }
// // //         .hub-presence { position: absolute; right: 0; bottom: 0; width: 7px; height: 7px; border: 1px solid var(--mlab-white); background: var(--mlab-grey-lt); }
// // //         .hub-presence.on { background: var(--mlab-green); }
// // //         .hub-nav-item.active .hub-avatar { background: rgba(255,255,255,0.12); color: var(--mlab-green); border-color: var(--mlab-green); }

// // //         /* ── role tags ── */
// // //         .hub-tag { display: inline-flex; align-items: center; gap: 3px; padding: 2px 6px; border-radius: 0; font-family: var(--font-heading); font-size: 0.62rem; font-weight: 700; letter-spacing: 0.08em; text-transform: uppercase; border: 1px solid var(--mlab-border); background: var(--mlab-bg); color: var(--mlab-grey); }
// // //         .hub-tag--facilitator { background: var(--mlab-light-blue); color: var(--mlab-blue); border-color: var(--mlab-blue); }
// // //         .hub-tag--assessor { background: var(--mlab-green-bg); color: var(--mlab-blue); border-color: var(--mlab-green); }
// // //         .hub-tag--admin { background: #fef2f2; color: #991b1b; border-color: var(--mlab-red); }

// // //         /* ── messages ── */
// // //         .hub-msg-row { display: flex; gap: 14px; align-items: flex-end; padding: 6px 0; position: relative; }
// // //         .hub-msg-row--own { flex-direction: row-reverse; }
// // //         .hub-msg-col { display: flex; flex-direction: column; gap: 4px; max-width: 82%; min-width: 0; align-items: flex-start; }
// // //         .hub-msg-row--own .hub-msg-col { align-items: flex-end; }
// // //         .hub-msg-head { display: flex; gap: 8px; align-items: center; }
// // //         .hub-msg-row--own .hub-msg-head { flex-direction: row-reverse; }
// // //         .hub-name-btn { background: none; border: none; padding: 0; cursor: pointer; font-family: var(--font-heading); font-size: 0.76rem; font-weight: 600; letter-spacing: 0.08em; text-transform: uppercase; color: var(--mlab-blue); }
// // //         .hub-name-btn:hover { text-decoration: underline; }
// // //         .hub-time { font-size: 0.65rem; color: var(--mlab-grey-lt); }
// // //         .hub-bubble { position: relative; background: var(--mlab-bg); border: 1px solid var(--mlab-border); border-left: 4px solid var(--mlab-blue); padding: 8px 12px; font-size: 0.85rem; color: var(--mlab-blue); max-width: 100%; overflow-wrap: anywhere; }
// // //         .hub-bubble--own { background: var(--mlab-light-blue); border-left: 1px solid var(--mlab-border); border-right: 4px solid var(--mlab-green); }
// // //         .hub-meta { font-size: 0.68rem; color: var(--mlab-grey); margin-bottom: 4px; display: flex; align-items: center; gap: 4px; }
// // //         .hub-quote { border-left: 3px solid var(--mlab-green); background: var(--mlab-green-bg); padding: 4px 8px; margin-bottom: 6px; font-size: 0.72rem; color: var(--mlab-grey); }
// // //         .hub-quote strong { color: var(--mlab-blue); }
// // //         .hub-chip-link { display: flex; align-items: center; gap: 6px; font-size: 0.72rem; color: var(--mlab-blue); background: var(--mlab-white); border: 1px solid var(--mlab-border); border-left: 3px solid var(--mlab-green); padding: 4px 8px; text-decoration: none; overflow: hidden; white-space: nowrap; text-overflow: ellipsis; }
// // //         .hub-chip-link:hover { background: var(--mlab-light-blue); }

// // //         /* ── Slack-style live URL unfurl card ── */
// // //         .hub-unfurl { display: flex; align-items: stretch; justify-content: space-between; gap: 12px; background: var(--mlab-white); border: 1px solid var(--mlab-border); border-left: 4px solid var(--mlab-green); border-radius: 8px; padding: 8px 12px; margin-top: 6px; max-width: 460px; box-shadow: 0 1px 3px rgba(5,46,58,0.06); animation: hub-pop-sm 0.18s cubic-bezier(.2,.8,.2,1) both; }
// // //         .hub-unfurl-body { flex: 1; min-width: 0; display: flex; flex-direction: column; gap: 3px; }
// // //         .hub-unfurl-site { display: flex; align-items: center; gap: 6px; font-family: var(--font-heading); font-size: 0.65rem; font-weight: 700; letter-spacing: 0.08em; text-transform: uppercase; color: var(--mlab-grey); }
// // //         .hub-unfurl-dismiss { margin-left: auto; background: none; border: none; color: var(--mlab-grey); cursor: pointer; padding: 2px; display: flex; border-radius: 4px; }
// // //         .hub-unfurl-dismiss:hover { background: var(--mlab-light-blue); color: var(--mlab-blue); }
// // //         .hub-unfurl-title { font-size: 0.83rem; font-weight: 700; color: #0369a1 !important; text-decoration: none; overflow: hidden; text-overflow: ellipsis; display: -webkit-box; -webkit-line-clamp: 2; -webkit-box-orient: vertical; }
// // //         .hub-unfurl-title:hover { text-decoration: underline; }
// // //         .hub-unfurl-desc { margin: 0; font-size: 0.76rem; line-height: 1.4; color: var(--mlab-grey) !important; overflow: hidden; text-overflow: ellipsis; display: -webkit-box; -webkit-line-clamp: 2; -webkit-box-orient: vertical; }
// // //         .hub-unfurl-media { margin-top: 6px; display: block; border-radius: 6px; overflow: hidden; border: 1px solid var(--mlab-border); max-height: 190px; }
// // //         .hub-unfurl-media img { width: 100%; height: 100%; max-height: 190px; object-fit: cover; display: block; }
// // //         .hub-unfurl-thumb { width: 72px; height: 56px; flex-shrink: 0; border-radius: 6px; overflow: hidden; border: 1px solid var(--mlab-border); align-self: center; }
// // //         .hub-unfurl-thumb img { width: 100%; height: 100%; object-fit: cover; display: block; }
// // //         .hub-unfurl-logo { width: 52px; height: 52px; flex-shrink: 0; border-radius: 8px; border: 1px solid var(--mlab-border); background: var(--mlab-bg); display: flex; align-items: center; justify-content: center; padding: 8px; align-self: center; transition: transform 0.15s, border-color 0.15s; }
// // //         .hub-unfurl-logo:hover { transform: scale(1.04); border-color: var(--mlab-green); }
// // //         .hub-unfurl-logo img { width: 100%; height: 100%; object-fit: contain; display: block; }
// // //         .hub-file { display: flex; align-items: center; gap: 8px; background: var(--mlab-white); border: 1px solid var(--mlab-border); border-left: 3px solid var(--mlab-green); padding: 6px 10px; font-size: 0.75rem; color: var(--mlab-blue); }
// // //         .hub-file button { background: none; border: none; cursor: pointer; color: var(--mlab-blue); font-weight: 700; text-align: left; padding: 0; font-family: var(--font-body); }
// // //         .hub-file a { color: var(--mlab-blue); display: flex; }
// // //         .hub-file-size { color: var(--mlab-grey-lt); }
// // //         .hub-hover-bar { position: absolute; top: -16px; display: flex; gap: 2px; background: var(--mlab-white); border: 2px solid var(--mlab-blue); padding: 2px; z-index: 5; }
// // //         .hub-hover-bar button { background: none; border: none; cursor: pointer; color: var(--mlab-blue); padding: 2px 4px; font-size: 0.9rem; display: flex; align-items: center; }
// // //         .hub-hover-bar button:hover { background: var(--mlab-light-blue); }
// // //         .hub-reaction { background: var(--mlab-white); color: var(--mlab-blue); border: 1px solid var(--mlab-border); padding: 1px 8px; font-size: 0.72rem; cursor: pointer; border-radius: 0; }
// // //         .hub-reaction.mine { background: var(--mlab-green-bg); border-color: var(--mlab-green); }
// // //         .hub-divider-new { display: flex; align-items: center; gap: 10px; margin: 10px 0; color: var(--mlab-red); font-family: var(--font-heading); font-size: 0.66rem; font-weight: 700; letter-spacing: 0.16em; }
// // //         .hub-divider-new::before, .hub-divider-new::after { content: ""; flex: 1; height: 2px; background: var(--mlab-red); opacity: 0.35; }
// // //         .hub-float-btn { position: absolute; left: 50%; transform: translateX(-50%); z-index: 6; background: var(--mlab-blue); color: var(--mlab-white); border: 1px solid var(--mlab-green); padding: 4px 12px; font-family: var(--font-heading); font-size: 0.66rem; font-weight: 700; letter-spacing: 0.1em; text-transform: uppercase; cursor: pointer; display: flex; align-items: center; gap: 4px; border-radius: 0; }
// // //         .hub-float-btn svg { color: var(--mlab-green); }
// // //         .hub-empty { height: 100%; display: flex; flex-direction: column; align-items: center; justify-content: center; text-align: center; color: var(--mlab-grey); gap: 0.5rem; }
// // //         .hub-empty-icon { width: 60px; height: 60px; background: var(--mlab-light-blue); border: 2px solid var(--mlab-blue); border-bottom: 4px solid var(--mlab-green); display: flex; align-items: center; justify-content: center; color: var(--mlab-blue); }
// // //         .hub-empty strong { font-family: var(--font-heading); letter-spacing: 0.08em; text-transform: uppercase; font-size: 0.95rem; color: var(--mlab-blue); }
// // //         .hub-empty span { font-size: 0.8rem; }

// // //         /* ── composer ── */
// // //         .hub-composer { border-top: 2px solid var(--mlab-border); padding: 0.9rem 1.25rem; background: var(--mlab-bg); position: relative; flex-shrink: 0; }
// // //         .hub-editor-frame { border: 2px solid var(--mlab-blue); background: var(--mlab-white); position: relative; }
// // //         .hub-toolbar { display: flex; align-items: center; flex-wrap: wrap; gap: 2px; padding: 4px 8px; background: var(--mlab-bg); border-bottom: 1px solid var(--mlab-border); }
// // //         .hub-toolbar-sep { width: 1px; height: 16px; background: var(--mlab-border); margin: 0 4px; }
// // //         .hub-tool { background: none; border: none; padding: 4px 6px; cursor: pointer; color: var(--mlab-blue); display: inline-flex; align-items: center; border-radius: 0; transition: background 0.15s; }
// // //         .hub-tool:hover:not(:disabled) { background: var(--mlab-light-blue); }
// // //         .hub-tool.active { background: var(--mlab-blue); color: var(--mlab-green); }
// // //         .hub-tool:disabled { opacity: 0.4; cursor: not-allowed; }
// // //         .hub-editor-row { display: flex; align-items: flex-end; gap: 8px; padding: 8px 10px; }
// // //         .hub-hint { text-align: right; font-size: 0.65rem; color: var(--mlab-grey); margin-top: 6px; }
// // //         .hub-popover { background: var(--mlab-white); border: 2px solid var(--mlab-blue); box-shadow: 0 6px 20px rgba(5,46,58,0.18); z-index: 30; }
// // //         .hub-popover-item { width: 100%; display: flex; align-items: center; gap: 8px; padding: 8px 12px; border: none; background: var(--mlab-white); color: var(--mlab-blue); cursor: pointer; text-align: left; font-size: 0.82rem; font-family: var(--font-body); border-left: 4px solid transparent; }
// // //         .hub-popover-item.active, .hub-popover-item:hover { background: var(--mlab-light-blue); border-left-color: var(--mlab-green); }
// // //         .hub-emoji-btn { background: none; border: none; cursor: pointer; font-size: 1.05rem; padding: 3px 5px; }
// // //         .hub-emoji-btn:hover { background: var(--mlab-light-blue); }

// // //         /* ── lists inside modals ── */
// // //         .hub-member-row { display: flex; justify-content: space-between; align-items: center; gap: 0.75rem; padding: 0.6rem 0.85rem; background: var(--mlab-bg); border: 1px solid var(--mlab-border); border-left: 4px solid var(--mlab-green); margin-bottom: 8px; }
// // //         .hub-member-name { font-size: 0.85rem; font-weight: 700; color: var(--mlab-blue); }
// // //         .hub-member-role { font-family: var(--font-heading); font-size: 0.62rem; letter-spacing: 0.1em; text-transform: uppercase; color: var(--mlab-grey); }
// // //         .hub-list-btn { width: 100%; display: flex; align-items: center; gap: 8px; padding: 0.65rem 0.85rem; border: 1px solid var(--mlab-border); border-left: 4px solid var(--mlab-green); background: var(--mlab-bg); color: var(--mlab-blue); font-weight: 700; cursor: pointer; margin-bottom: 6px; font-size: 0.85rem; text-align: left; border-radius: 0; }
// // //         .hub-list-btn:hover { background: var(--mlab-light-blue); }
// // //         .hub-pick-panel { max-height: 220px; overflow-y: auto; border: 1px solid var(--mlab-border); background: var(--mlab-bg); padding: 0.5rem; }

// // //         /* ── profile drawer ── */
// // //         .hub-drawer { width: 300px; flex-shrink: 0; border-left: 2px solid var(--mlab-blue); background: var(--mlab-white); display: flex; flex-direction: column; min-height: 0; overflow: hidden; }
// // //         .hub-drawer-body { flex: 1; overflow-y: auto; padding: 1.25rem; display: flex; flex-direction: column; gap: 1.1rem; }
// // //         .hub-drawer-label { font-family: var(--font-heading); font-size: 0.64rem; font-weight: 600; letter-spacing: 0.12em; text-transform: uppercase; color: var(--mlab-grey); }

// // //         /* ── markdown inside bubbles ── */
// // //         .mlab-md, .mlab-md p, .mlab-md li, .mlab-md ul, .mlab-md ol,
// // //         .mlab-md h1, .mlab-md h2, .mlab-md h3, .mlab-md h4, .mlab-md h5, .mlab-md h6,
// // //         .mlab-md blockquote, .mlab-md strong, .mlab-md em, .mlab-md del, .mlab-md td, .mlab-md th { color: var(--mlab-blue) !important; }
// // //         .mlab-md ul, .mlab-md ol { padding-left: 22px !important; margin: 4px 0 !important; }
// // //         .mlab-md blockquote { border-left: 3px solid var(--mlab-green) !important; background: var(--mlab-green-bg) !important; color: var(--mlab-grey) !important; margin: 4px 0 !important; padding: 2px 10px !important; }
// // //         .mlab-md code { background: var(--mlab-light-blue) !important; color: var(--mlab-blue) !important; padding: 1px 5px !important; border-radius: 0 !important; }
// // //         .mlab-md a { color: #0369a1 !important; }
// // //         .mlab-md hr { border: none !important; border-top: 1px solid var(--mlab-border) !important; }
// // //         .mlab-md table { border-collapse: collapse !important; margin: 6px 0 !important; }
// // //         .mlab-md th, .mlab-md td { border: 1px solid var(--mlab-border) !important; padding: 4px 8px !important; }
// // //         .mlab-md th { background: var(--mlab-light-blue) !important; }
// // //         .mlab-md img { max-width: 100% !important; height: auto !important; }
// // //         .hub-mention { background: var(--mlab-light-blue); color: var(--mlab-blue); border-bottom: 2px solid var(--mlab-green); padding: 0 4px; font-weight: 700; }

// // //         /* ── code blocks (dark surface, mLab frame) ── */
// // //         .mlab-codeblock { background: #0d1117 !important; border: 1px solid #30363d; border-left: 4px solid var(--mlab-green); margin: 8px 0; width: 100%; text-align: left; overflow: hidden; border-radius: 0; }
// // //         .mlab-codeblock pre, .mlab-codeblock code { background: #0d1117 !important; color: #c9d1d9 !important; }
// // //         .mlab-cb-bar { background: #161b22 !important; color: #8b949e !important; display: flex; justify-content: space-between; align-items: center; padding: 6px 12px; font-family: var(--font-heading); font-size: 0.66rem; letter-spacing: 0.1em; text-transform: uppercase; }
// // //         .mlab-cb-bar--top { border-bottom: 1px solid #30363d; }
// // //         .mlab-cb-bar--bottom { border-top: 1px solid #30363d; justify-content: center; }
// // //         .hub-code-btn { background: rgba(255,255,255,0.08); border: none; color: #c9d1d9; cursor: pointer; font-family: var(--font-heading); font-size: 0.62rem; font-weight: 700; letter-spacing: 0.08em; text-transform: uppercase; padding: 3px 8px; display: flex; align-items: center; gap: 4px; border-radius: 0; }
// // //         .hub-code-btn:hover { background: rgba(255,255,255,0.16); }
// // //         .hub-code-btn.ok { background: #238636; color: #fff; }
// // //         .hub-code-link { background: transparent; border: none; color: #58a6ff; cursor: pointer; font-family: var(--font-heading); font-size: 0.68rem; font-weight: 700; letter-spacing: 0.08em; text-transform: uppercase; display: flex; align-items: center; gap: 5px; }

// // //         /* ── WYSIWYG composer editor ── */
// // //         .mlab-composer-editor { background: var(--mlab-white) !important; color: var(--mlab-blue) !important; font-family: var(--font-body); flex: 1 1 auto !important; min-width: 0; min-height: 22px; max-height: 120px; overflow-y: auto; outline: none; white-space: pre-wrap; word-break: break-word; font-size: 0.88rem; line-height: 1.45; }
// // //         .mlab-composer-editor:empty::before { content: attr(data-placeholder); color: var(--mlab-grey-lt); pointer-events: none; }
// // //         .mlab-composer-editor[contenteditable="false"] { cursor: not-allowed; opacity: 0.6; }
// // //         .mlab-composer-editor code { background: var(--mlab-light-blue); padding: 1px 5px; border-radius: 0; font-family: Consolas, Monaco, monospace; font-size: 0.85em; }
// // //         .mlab-composer-editor pre { background: #0d1117 !important; color: #e6edf3 !important; font-family: Consolas, Monaco, "Courier New", monospace; font-size: 0.8rem; line-height: 1.4; padding: 8px 10px; border-radius: 0; border-left: 4px solid var(--mlab-green); margin: 4px 0; max-height: 160px; overflow: auto; white-space: pre-wrap; word-break: break-word; }
// // //         .mlab-composer-editor ul, .mlab-composer-editor ol { padding-left: 22px; margin: 4px 0; }
// // //         .mlab-composer-editor ul { list-style-type: disc; }
// // //         .mlab-composer-editor ol { list-style-type: decimal; }
// // //         .mlab-composer-editor blockquote { border-left: 3px solid var(--mlab-green); background: var(--mlab-green-bg); padding: 3px 10px; margin: 4px 0; color: var(--mlab-blue); }
// // //         .mlab-composer-editor a { color: #0369a1; text-decoration: underline; }

// // //         /* ═══════════════════════════════════════════════════════════
// // //            SOFT-CORNER + MOTION LAYER
// // //            Same tokens, same Oswald/Trebuchet language and blue/green
// // //            accents — corners are now gently rounded and everything
// // //            eases instead of snapping. Scoped to the hub + its modals so
// // //            LearnerFormModal elsewhere is untouched.
// // //            ═══════════════════════════════════════════════════════════ */
// // //         @keyframes hub-fade { from { opacity: 0; } to { opacity: 1; } }
// // //         @keyframes hub-pop { from { opacity: 0; transform: translateY(10px) scale(0.97); } to { opacity: 1; transform: none; } }
// // //         @keyframes hub-pop-sm { from { opacity: 0; transform: translateY(4px) scale(0.96); } to { opacity: 1; transform: none; } }
// // //         @keyframes hub-slide-in { from { opacity: 0; transform: translateX(24px); } to { opacity: 1; transform: none; } }
// // //         @keyframes hub-msg-in { from { opacity: 0; transform: translate(-10px, 6px); } to { opacity: 1; transform: none; } }
// // //         @keyframes hub-msg-in-r { from { opacity: 0; transform: translate(10px, 6px); } to { opacity: 1; transform: none; } }
// // //         @keyframes hub-badge-pop { 0% { transform: scale(0.4); } 70% { transform: scale(1.18); } 100% { transform: scale(1); } }
// // //         @keyframes hub-react-bump { 0% { transform: scale(1); } 40% { transform: scale(1.35); } 100% { transform: scale(1); } }
// // //         @media (prefers-reduced-motion: reduce) {
// // //             .mlab-hub-root *, .hub-modal-scope * { animation: none !important; transition: none !important; }
// // //         }

// // //         /* buttons + inputs */
// // //         .mlab-hub-root .lfm-btn, .hub-modal-scope .lfm-btn { border-radius: 6px; transition: background 0.15s, color 0.15s, border-color 0.15s, transform 0.12s cubic-bezier(.2,.8,.2,1), box-shadow 0.15s; }
// // //         .mlab-hub-root .lfm-btn:hover:not(:disabled), .hub-modal-scope .lfm-btn:hover:not(:disabled) { transform: translateY(-1px); box-shadow: 0 3px 8px rgba(5,46,58,0.18); }
// // //         .mlab-hub-root .lfm-btn:active:not(:disabled), .hub-modal-scope .lfm-btn:active:not(:disabled) { transform: translateY(0) scale(0.98); box-shadow: none; }
// // //         .mlab-hub-root .lfm-input, .hub-modal-scope .lfm-input { border-radius: 6px; transition: border-color 0.15s, box-shadow 0.15s; }
// // //         .mlab-hub-root .lfm-input:focus, .hub-modal-scope .lfm-input:focus { box-shadow: 0 0 0 3px rgba(148,199,61,0.3); }
// // //         .mlab-hub-root .lfm-flags-panel, .hub-modal-scope .lfm-flags-panel { border-radius: 8px; }
// // //         .mlab-hub-root .lfm-error-banner, .hub-modal-scope .lfm-error-banner { border-radius: 8px; }
// // //         .mlab-hub-root .lfm-tab:first-child, .hub-modal-scope .lfm-tab:first-child { border-top-left-radius: 8px; }
// // //         .mlab-hub-root .lfm-tab:last-child, .hub-modal-scope .lfm-tab:last-child { border-top-right-radius: 8px; }
// // //         .mlab-skeleton { border-radius: 6px; }

// // //         /* modals */
// // //         .hub-modal-scope.lfm-overlay { animation: hub-fade 0.18s ease both; }
// // //         .hub-modal-scope .lfm-modal { border-radius: 14px; box-shadow: 0 24px 60px rgba(5,46,58,0.4); animation: hub-pop 0.24s cubic-bezier(.2,.8,.2,1) both; }
// // //         .hub-modal-scope .lfm-close-btn { border-radius: 6px; transition: background 0.15s, color 0.15s; }
// // //         .hub-modal-scope .lfm-close-btn:hover:not(:disabled) { background: rgba(255,255,255,0.12); }

// // //         /* workspace chrome */
// // //         .mlab-hub-root .hub-chip { border-radius: 6px; }
// // //         .mlab-hub-root .hub-cohort { border-radius: 8px; overflow: hidden; }
// // //         .mlab-hub-root .hub-add-btn { border-radius: 6px; transition: background 0.15s, transform 0.12s; }
// // //         .mlab-hub-root .hub-add-btn:hover { transform: rotate(90deg); }
// // //         .mlab-hub-root .hub-collapse { display: inline-flex; align-items: center; gap: 0.5rem; background: none; border: none; padding: 0; cursor: pointer; font: inherit; letter-spacing: inherit; text-transform: inherit; color: inherit; }
// // //         .mlab-hub-root .hub-collapse .hub-chev { transition: transform 0.2s cubic-bezier(.2,.8,.2,1); color: var(--mlab-grey); }
// // //         .mlab-hub-root .hub-collapse.collapsed .hub-chev { transform: rotate(-90deg); }
// // //         .mlab-hub-root .hub-bar-sub { font-family: var(--font-body); font-size: 0.68rem; font-weight: 400; letter-spacing: 0; text-transform: none; color: rgba(255,255,255,0.7); padding-left: 0.6rem; margin-left: 0.2rem; border-left: 1px solid rgba(255,255,255,0.25); white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }

// // //         /* nav rows → pill rows with a green indicator */
// // //         .mlab-hub-root .hub-nav-item { border-radius: 8px; border-left: none; padding-left: 0.8rem; margin: 1px 0; position: relative; transition: background 0.15s, transform 0.15s cubic-bezier(.2,.8,.2,1); }
// // //         .mlab-hub-root .hub-nav-item:hover:not(.active) { transform: translateX(2px); }
// // //         .mlab-hub-root .hub-nav-item::before { content: ""; position: absolute; left: 0; top: 50%; width: 3px; height: 0; background: var(--mlab-green); border-radius: 0 3px 3px 0; transform: translateY(-50%); transition: height 0.18s cubic-bezier(.2,.8,.2,1); }
// // //         .mlab-hub-root .hub-nav-item.active::before { height: 60%; }
// // //         .mlab-hub-root .hub-badge { border-radius: 999px; padding: 1px 7px; animation: hub-badge-pop 0.3s cubic-bezier(.2,.8,.2,1); }

// // //         /* avatars + tags */
// // //         .mlab-hub-root .hub-avatar { border-radius: 8px; transition: transform 0.15s cubic-bezier(.2,.8,.2,1), box-shadow 0.15s; }
// // //         .mlab-hub-root button.hub-avatar:hover { transform: scale(1.06); box-shadow: 0 2px 8px rgba(5,46,58,0.25); }
// // //         .mlab-hub-root .hub-drawer .hub-avatar { border-radius: 18px; }
// // //         .mlab-hub-root .hub-presence { width: 9px; height: 9px; border-radius: 50%; border: 2px solid var(--mlab-white); right: -2px; bottom: -2px; }
// // //         .mlab-hub-root .hub-presence.on { animation: none; box-shadow: 0 0 0 0 rgba(148,199,61,0.6); }
// // //         .mlab-hub-root .hub-tag { border-radius: 4px; }

// // //         /* messages: top-aligned avatar, grouped follow-ups, soft bubbles */
// // //         .mlab-hub-root .hub-msg-row { align-items: flex-start; padding: 8px 0 2px; }
// // //         .mlab-hub-root .hub-msg-row--grouped { padding-top: 1px; }
// // //         .mlab-hub-root .hub-msg-row.mlab-fade-in { animation: hub-msg-in 0.26s cubic-bezier(.2,.8,.2,1) both; }
// // //         .mlab-hub-root .hub-msg-row--own.mlab-fade-in { animation-name: hub-msg-in-r; }
// // //         .mlab-hub-root .hub-pending .hub-bubble { opacity: 0.6; }
// // //         .hub-avatar-spacer { width: 34px; flex-shrink: 0; position: relative; }
// // //         .hub-ghost-time { position: absolute; top: 7px; right: 0; font-size: 0.58rem; color: var(--mlab-grey-lt); white-space: nowrap; opacity: 0; transition: opacity 0.15s; }
// // //         .hub-msg-row--own .hub-ghost-time { right: auto; left: 0; }
// // //         .hub-msg-row:hover .hub-ghost-time { opacity: 1; }
// // //         .mlab-hub-root .hub-bubble { background: var(--mlab-white); border: 1px solid var(--mlab-border); border-radius: 4px 14px 14px 14px; box-shadow: inset 3px 0 0 var(--mlab-blue), 0 1px 2px rgba(5,46,58,0.05); padding: 8px 14px 8px 15px; transition: box-shadow 0.15s; }
// // //         .mlab-hub-root .hub-bubble--own { background: var(--mlab-light-blue); border-radius: 14px 4px 14px 14px; box-shadow: inset -3px 0 0 var(--mlab-green), 0 1px 2px rgba(5,46,58,0.05); padding: 8px 15px 8px 14px; }
// // //         .mlab-hub-root .hub-bubble--grouped { border-radius: 14px; }
// // //         .mlab-hub-root .hub-quote, .mlab-hub-root .hub-chip-link, .mlab-hub-root .hub-file { border-radius: 8px; }
// // //         .mlab-hub-root .hub-chip-link { transition: background 0.15s, transform 0.15s; }
// // //         .mlab-hub-root .hub-chip-link:hover { transform: translateX(2px); }
// // //         .mlab-hub-root .hub-mention { border-radius: 4px; border-bottom: none; background: rgba(148,199,61,0.28); }

// // //         /* hover action bar + quick reactions */
// // //         .mlab-hub-root .hub-hover-bar { top: -18px; border: 1px solid var(--mlab-border); border-radius: 10px; padding: 3px; gap: 1px; box-shadow: 0 6px 18px rgba(5,46,58,0.18); animation: hub-pop-sm 0.14s cubic-bezier(.2,.8,.2,1) both; align-items: center; }
// // //         .mlab-hub-root .hub-hover-bar button { border-radius: 7px; min-width: 28px; height: 28px; justify-content: center; transition: background 0.12s, transform 0.12s; }
// // //         .mlab-hub-root .hub-hover-bar button:hover { background: var(--mlab-light-blue); transform: scale(1.15); }
// // //         .mlab-hub-root .hub-hover-bar button.on { background: var(--mlab-green-bg); }
// // //         .mlab-hub-root .hub-hover-bar button.danger { width: auto; padding: 0 8px; background: #fef2f2; color: #991b1b; font-family: var(--font-heading); font-size: 0.64rem; font-weight: 700; letter-spacing: 0.08em; text-transform: uppercase; transform: none; }
// // //         .hub-hover-sep { width: 1px; height: 16px; background: var(--mlab-border); margin: 0 3px; }
// // //         .hub-react-picker { position: absolute; top: calc(100% + 6px); right: 0; background: var(--mlab-white); border: 1px solid var(--mlab-border); border-radius: 12px; padding: 6px; display: grid; grid-template-columns: repeat(8, 1fr); gap: 2px; box-shadow: 0 10px 28px rgba(5,46,58,0.22); animation: hub-pop-sm 0.16s cubic-bezier(.2,.8,.2,1) both; z-index: 40; }
// // //         .hub-msg-row--own .hub-react-picker { right: auto; left: 0; }
// // //         .mlab-hub-root .hub-react-picker button { font-size: 1.1rem; min-width: 30px; height: 30px; }

// // //         /* reactions + who-reacted tooltip */
// // //         .hub-reactions { display: flex; gap: 5px; flex-wrap: wrap; align-items: center; margin-top: 2px; }
// // //         .hub-react-wrap { position: relative; display: inline-flex; }
// // //         .mlab-hub-root .hub-reaction { display: inline-flex; align-items: center; gap: 5px; border-radius: 999px; padding: 2px 9px 2px 7px; background: var(--mlab-white); transition: background 0.15s, border-color 0.15s, transform 0.12s cubic-bezier(.2,.8,.2,1), box-shadow 0.15s; }
// // //         .mlab-hub-root .hub-reaction:hover { border-color: var(--mlab-green); background: var(--mlab-green-bg); transform: translateY(-2px); box-shadow: 0 3px 8px rgba(5,46,58,0.15); }
// // //         .mlab-hub-root .hub-reaction.mine { background: var(--mlab-green-bg); border-color: var(--mlab-green); box-shadow: inset 0 0 0 1px var(--mlab-green); }
// // //         .mlab-hub-root .hub-reaction--add { padding: 3px 7px; color: var(--mlab-grey); border-style: dashed; opacity: 0; transition: opacity 0.15s, background 0.15s, transform 0.12s; }
// // //         .hub-msg-row:hover .hub-reaction--add { opacity: 1; }
// // //         .hub-react-emoji { font-size: 0.95rem; line-height: 1; }
// // //         .hub-react-count { font-family: var(--font-heading); font-weight: 600; font-size: 0.72rem; color: var(--mlab-blue); display: inline-block; animation: hub-react-bump 0.28s cubic-bezier(.2,.8,.2,1); }
// // //         .hub-react-tip { position: absolute; bottom: calc(100% + 9px); left: 50%; transform: translateX(-50%); background: var(--mlab-blue-dark); color: #fff; border-radius: 10px; padding: 8px 12px; min-width: 120px; max-width: 240px; width: max-content; text-align: center; box-shadow: 0 10px 28px rgba(5,46,58,0.4); z-index: 50; pointer-events: none; animation: hub-pop-sm 0.14s cubic-bezier(.2,.8,.2,1) both; display: flex; flex-direction: column; align-items: center; gap: 2px; }
// // //         .hub-react-tip::after { content: ""; position: absolute; top: 100%; left: 50%; margin-left: -6px; border: 6px solid transparent; border-top-color: var(--mlab-blue-dark); }
// // //         .hub-react-tip-emoji { font-size: 1.7rem; line-height: 1.1; }
// // //         .hub-react-tip-names { font-size: 0.78rem; font-weight: 700; line-height: 1.35; color: var(--mlab-white); overflow-wrap: anywhere; }
// // //         .hub-react-tip-sub { font-family: var(--font-heading); font-size: 0.6rem; letter-spacing: 0.12em; text-transform: uppercase; color: var(--mlab-green); }

// // //         /* date separators + jump-to-latest */
// // //         .hub-date-sep { display: flex; align-items: center; gap: 12px; margin: 16px 0 8px; }
// // //         .hub-date-sep::before, .hub-date-sep::after { content: ""; flex: 1; height: 1px; background: var(--mlab-border); }
// // //         .hub-date-sep span { font-family: var(--font-heading); font-size: 0.62rem; font-weight: 600; letter-spacing: 0.14em; text-transform: uppercase; color: var(--mlab-grey); background: var(--mlab-white); border: 1px solid var(--mlab-border); border-radius: 999px; padding: 3px 14px; box-shadow: 0 1px 3px rgba(5,46,58,0.08); }
// // //         .mlab-hub-root .hub-float-btn { border-radius: 999px; box-shadow: 0 6px 16px rgba(5,46,58,0.3); animation: hub-pop-sm 0.18s cubic-bezier(.2,.8,.2,1) both; }
// // //         .hub-jump { position: absolute; right: 18px; bottom: 14px; width: 38px; height: 38px; border-radius: 50%; background: var(--mlab-blue); color: var(--mlab-white); border: 2px solid var(--mlab-green); display: flex; align-items: center; justify-content: center; cursor: pointer; z-index: 6; box-shadow: 0 6px 16px rgba(5,46,58,0.3); animation: hub-pop-sm 0.18s cubic-bezier(.2,.8,.2,1) both; transition: transform 0.15s; }
// // //         .hub-jump:hover { transform: translateY(-2px); }
// // //         .hub-jump svg { color: var(--mlab-green); }
// // //         .mlab-hub-root .hub-empty-icon { border-radius: 18px; animation: hub-pop 0.3s cubic-bezier(.2,.8,.2,1) both; }

// // //         /* composer */
// // //         .mlab-hub-root .hub-composer { padding: 0.8rem 1.1rem 0.9rem; }
// // //         .mlab-hub-root .hub-editor-frame { border-radius: 12px; transition: box-shadow 0.18s, border-color 0.18s; }
// // //         .mlab-hub-root .hub-editor-frame:focus-within { box-shadow: 0 0 0 4px rgba(148,199,61,0.28); }
// // //         .mlab-hub-root .hub-toolbar { border-radius: 10px 10px 0 0; }
// // //         .mlab-hub-root .hub-tool { border-radius: 6px; transition: background 0.12s, transform 0.12s; }
// // //         .mlab-hub-root .hub-tool:hover:not(:disabled) { transform: translateY(-1px); }
// // //         .mlab-hub-root .hub-popover { border-radius: 12px; border-width: 1px; border-color: var(--mlab-border); box-shadow: 0 10px 28px rgba(5,46,58,0.22); animation: hub-pop-sm 0.16s cubic-bezier(.2,.8,.2,1) both; overflow: hidden; }
// // //         .mlab-hub-root .hub-popover-item { border-left: none; transition: background 0.12s; }
// // //         .mlab-hub-root .hub-emoji-btn { border-radius: 6px; transition: transform 0.12s, background 0.12s; }
// // //         .mlab-hub-root .hub-emoji-btn:hover { transform: scale(1.25); }

// // //         /* code blocks, lists, drawer */
// // //         .mlab-codeblock { border-radius: 8px; }
// // //         .hub-code-btn, .hub-code-link { border-radius: 5px; }
// // //         .hub-modal-scope .hub-member-row, .hub-modal-scope .hub-list-btn, .hub-modal-scope .hub-pick-panel, .mlab-hub-root .hub-member-row { border-radius: 8px; transition: background 0.15s, transform 0.15s; }
// // //         .hub-modal-scope .hub-list-btn:hover { transform: translateX(3px); }
// // //         .mlab-hub-root .hub-drawer { animation: hub-slide-in 0.26s cubic-bezier(.2,.8,.2,1) both; }
// // //         .mlab-composer-editor pre { border-radius: 8px; }
// // //         .mlab-composer-editor code, .mlab-md code { border-radius: 4px !important; }
// // //         .mlab-hub-root .lfm-section-hdr .hub-add-btn svg { color: var(--mlab-blue); }
// // //         .mlab-hub-root .hub-jump { background: var(--mlab-blue); border: 2px solid var(--mlab-green); }
// // //         .mlab-hub-root .hub-jump svg { color: white; }
// // //     `}</style>
// // // ));

// // // /* ============================================================
// // //    SKELETONS + LOAD GATE
// // //    ============================================================ */

// // // const SkeletonBlock: React.FC<{
// // //     width: string | number; height: string | number; style?: React.CSSProperties;
// // // }> = ({ width, height, style }) => (
// // //     <div className="mlab-skeleton" style={{ width, height, flexShrink: 0, ...style }} />
// // // );

// // // const MessageSkeletonRow: React.FC<{ isOwn?: boolean; widthVariance?: number }> = ({ isOwn = false, widthVariance = 1 }) => (
// // //     <div className={`hub-msg-row ${isOwn ? 'hub-msg-row--own' : ''}`} style={{ minHeight: 90 }}>
// // //         <SkeletonBlock width="34px" height="34px" />
// // //         <div className="hub-msg-col">
// // //             <div className="hub-msg-head">
// // //                 <SkeletonBlock width="110px" height="12px" />
// // //                 <SkeletonBlock width="40px" height="10px" />
// // //             </div>
// // //             <SkeletonBlock width={`${Math.round((isOwn ? 220 : 280) * widthVariance)}px`} height="52px" />
// // //         </div>
// // //     </div>
// // // );

// // // const ChannelSkeletonItem: React.FC = () => (
// // //     <div style={{ display: 'flex', alignItems: 'center', gap: 8, padding: '10px 12px', marginBottom: 4 }}>
// // //         <SkeletonBlock width="16px" height="16px" />
// // //         <SkeletonBlock width="120px" height="11px" />
// // //     </div>
// // // );

// // // const DmSkeletonItem: React.FC = () => (
// // //     <div style={{ display: 'flex', alignItems: 'center', gap: 8, padding: '8px 10px', marginBottom: 2 }}>
// // //         <SkeletonBlock width="24px" height="24px" />
// // //         <SkeletonBlock width="130px" height="10px" />
// // //     </div>
// // // );

// // // const MemberRowSkeleton: React.FC = () => (
// // //     <div className="hub-member-row">
// // //         <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
// // //             <SkeletonBlock width="32px" height="32px" />
// // //             <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
// // //                 <SkeletonBlock width="120px" height="10px" />
// // //                 <SkeletonBlock width="70px" height="8px" />
// // //             </div>
// // //         </div>
// // //         <SkeletonBlock width="82px" height="28px" />
// // //     </div>
// // // );

// // // const KpiSkeleton: React.FC<{ width: string }> = ({ width }) => (
// // //     <SkeletonBlock width={width} height="14px" />
// // // );

// // // const LoadGate: React.FC<{
// // //     status: LoadStatus;
// // //     onRetry: () => void;
// // //     skeleton: React.ReactNode;
// // //     errorLabel: string;
// // //     children: React.ReactNode;
// // // }> = ({ status, onRetry, skeleton, errorLabel, children }) => {
// // //     if (status === 'loading') return <>{skeleton}</>;
// // //     if (status === 'timeout' || status === 'error') {
// // //         return (
// // //             <div role="alert" style={{ padding: '1rem' }}>
// // //                 <div className="lfm-error-banner">
// // //                     <WifiOff size={16} />
// // //                     <span>
// // //                         {status === 'timeout'
// // //                             ? 'This is taking longer than expected. Check your connection and try again.'
// // //                             : `We couldn’t load ${errorLabel}.`}
// // //                     </span>
// // //                 </div>
// // //                 <button type="button" className="lfm-btn lfm-btn--ghost lfm-btn--sm" onClick={onRetry} style={{ marginTop: '0.75rem' }}>
// // //                     <RefreshCw size={12} /> Retry
// // //                 </button>
// // //             </div>
// // //         );
// // //     }
// // //     return <>{children}</>;
// // // };

// // // /* ============================================================
// // //    CODE BLOCK (syntax highlighter is lazy-loaded)
// // //    ============================================================ */

// // // interface HighlighterProps { code: string; language: string; showLineNumbers?: boolean; padding?: number }

// // // const LazyHighlighter = lazy<React.ComponentType<HighlighterProps>>(async () => {
// // //     const [{ Prism }, styleMod] = await Promise.all([
// // //         import('react-syntax-highlighter'),
// // //         // @ts-ignore – deep import of a single theme
// // //         import('react-syntax-highlighter/dist/esm/styles/prism/vsc-dark-plus'),
// // //     ]);
// // //     const style = (styleMod as any).default;
// // //     const Highlighter: React.FC<HighlighterProps> = ({ code, language, showLineNumbers, padding = 12 }) => (
// // //         <Prism
// // //             style={style}
// // //             language={language}
// // //             PreTag="div"
// // //             showLineNumbers={showLineNumbers}
// // //             customStyle={{ margin: 0, padding, background: '#0d1117', fontSize: '0.85rem', lineHeight: '1.4', fontFamily: 'Consolas, Monaco, "Courier New", monospace' }}
// // //         >
// // //             {code}
// // //         </Prism>
// // //     );
// // //     return { default: Highlighter };
// // // });

// // // const CodeFallback: React.FC<{ code: string; padding?: number }> = ({ code, padding = 12 }) => (
// // //     <pre style={{ margin: 0, padding, background: '#0d1117', color: '#c9d1d9', fontSize: '0.85rem', lineHeight: 1.4, fontFamily: 'Consolas, Monaco, "Courier New", monospace', whiteSpace: 'pre', overflowX: 'auto' }}>{code}</pre>
// // // );

// // // const HighlightedCode: React.FC<HighlighterProps> = props => (
// // //     <Suspense fallback={<CodeFallback code={props.code} padding={props.padding} />}>
// // //         <LazyHighlighter {...props} />
// // //     </Suspense>
// // // );

// // // interface ChatCodeBlockProps {
// // //     language: string;
// // //     codeString: string;
// // //     onOpenModal: (code: string, language: string, lineCount: number) => void;
// // // }

// // // const ChatCodeBlock: React.FC<ChatCodeBlockProps> = memo(({ language, codeString, onOpenModal }) => {
// // //     const [isExpanded, setIsExpanded] = useState(false);
// // //     const [isCopied, setIsCopied] = useState(false);
// // //     const lineCount = codeString.split('\n').length;
// // //     const isMedium = lineCount > 12 && lineCount <= 26;
// // //     const isClipped = lineCount > 12 && !isExpanded;

// // //     useEffect(() => {
// // //         if (!isCopied) return;
// // //         const t = setTimeout(() => setIsCopied(false), 2000);
// // //         return () => clearTimeout(t);
// // //     }, [isCopied]);

// // //     const copy = () => {
// // //         navigator.clipboard.writeText(codeString).then(() => setIsCopied(true)).catch(() => { });
// // //     };

// // //     return (
// // //         <div className="mlab-codeblock">
// // //             <div className="mlab-cb-bar mlab-cb-bar--top">
// // //                 <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
// // //                     <span style={{ fontWeight: 700 }}>{language}</span>
// // //                     <span style={{ opacity: 0.7 }}>({lineCount} lines)</span>
// // //                 </div>
// // //                 <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
// // //                     {lineCount > 12 && (
// // //                         <button type="button" className="hub-code-btn" onClick={() => onOpenModal(codeString, language, lineCount)} title="Expand in modal">
// // //                             <Maximize2 size={11} /> Expand
// // //                         </button>
// // //                     )}
// // //                     <button type="button" className={`hub-code-btn ${isCopied ? 'ok' : ''}`} onClick={copy}>
// // //                         {isCopied && <Check size={12} />}
// // //                         {isCopied ? 'Copied' : 'Copy'}
// // //                     </button>
// // //                 </div>
// // //             </div>

// // //             <div style={{ position: 'relative', maxHeight: isClipped ? 240 : 'none', overflow: isClipped ? 'hidden' : 'visible' }}>
// // //                 <div style={{ overflowX: 'auto' }}>
// // //                     <HighlightedCode code={codeString} language={language} />
// // //                 </div>
// // //                 {isClipped && (
// // //                     <div style={{ position: 'absolute', bottom: 0, left: 0, right: 0, height: 65, background: 'linear-gradient(to bottom, transparent, #0d1117)', pointerEvents: 'none' }} />
// // //                 )}
// // //             </div>

// // //             {lineCount > 12 && (
// // //                 <div className="mlab-cb-bar mlab-cb-bar--bottom">
// // //                     {isMedium ? (
// // //                         <button type="button" className="hub-code-link" onClick={() => setIsExpanded(p => !p)}>
// // //                             {isExpanded ? <><ChevronUp size={13} /> Collapse</> : <><ChevronDown size={13} /> Show more ({lineCount - 12} more lines)</>}
// // //                         </button>
// // //                     ) : (
// // //                         <button type="button" className="hub-code-link" onClick={() => onOpenModal(codeString, language, lineCount)}>
// // //                             <Maximize2 size={12} /> View all {lineCount} lines in modal
// // //                         </button>
// // //                     )}
// // //                 </div>
// // //             )}
// // //         </div>
// // //     );
// // // });

// // // /* ============================================================
// // //    SHARED MODAL SHELL (LearnerFormModal anatomy: overlay → modal → header/body/footer)
// // //    ============================================================ */

// // // const ModalShell: React.FC<{
// // //     title: React.ReactNode;
// // //     onClose: () => void;
// // //     width?: number;
// // //     height?: number | string;
// // //     footer?: React.ReactNode;
// // //     children: React.ReactNode;
// // // }> = ({ title, onClose, width = 520, height, footer, children }) => {
// // //     useEffect(() => {
// // //         const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') onClose(); };
// // //         window.addEventListener('keydown', onKey);
// // //         return () => window.removeEventListener('keydown', onKey);
// // //     }, [onClose]);

// // //     return createPortal(
// // //         <div className="lfm-overlay hub-modal-scope" onClick={onClose} style={{ zIndex: 9999 }}>
// // //             <div
// // //                 role="dialog"
// // //                 aria-modal="true"
// // //                 className="lfm-modal"
// // //                 onClick={e => e.stopPropagation()}
// // //                 style={{ maxWidth: width, height }}
// // //             >
// // //                 <div className="lfm-header">
// // //                     <h2 className="lfm-header__title">{title}</h2>
// // //                     <button type="button" className="lfm-close-btn" onClick={onClose} aria-label="Close"><X size={20} /></button>
// // //                 </div>
// // //                 <div className="lfm-body" style={{ minHeight: 0 }}>{children}</div>
// // //                 {footer && <div className="lfm-footer">{footer}</div>}
// // //             </div>
// // //         </div>,
// // //         document.body
// // //     );
// // // };

// // // const getRoleBadge = (role: string) => {
// // //     const r = (role || '').toLowerCase();
// // //     if (r === 'facilitator') return <span className="hub-tag hub-tag--facilitator"><ShieldCheck size={10} /> Facilitator</span>;
// // //     if (r === 'assessor' || r === 'moderator') return <span className="hub-tag hub-tag--assessor"><Bot size={10} /> Assessor</span>;
// // //     if (r === 'admin') return <span className="hub-tag hub-tag--admin">Admin</span>;
// // //     return <span className="hub-tag">Learner</span>;
// // // };

// // // /* ============================================================
// // //    SLACK-STYLE LIVE LINK UNFURLED PREVIEW CARD
// // //    ============================================================ */

// // // const LinkPreviewCard: React.FC<{
// // //     url: string;
// // //     compact?: boolean;
// // //     showRawUrlToggle?: boolean;
// // //     rawUrlVisible?: boolean;
// // //     onToggleRawUrl?: () => void;
// // //     onResolved?: (hasPreview: boolean) => void;
// // //     onDismiss?: () => void;
// // // }> = memo(({
// // //     url,
// // //     compact = false,
// // //     showRawUrlToggle = false,
// // //     rawUrlVisible = false,
// // //     onToggleRawUrl,
// // //     onResolved,
// // //     onDismiss,
// // // }) => {
// // //     const [data, setData] = useState<LinkPreviewData | null>(() =>
// // //         linkPreviewCache.has(url) ? (linkPreviewCache.get(url) ?? null) : buildFallbackPreview(url)
// // //     );
// // //     const [loading, setLoading] = useState<boolean>(() => !linkPreviewCache.has(url));
// // //     const [imgFailed, setImgFailed] = useState(false);
// // //     const [logoFailed, setLogoFailed] = useState(false);

// // //     useEffect(() => {
// // //         let cancelled = false;
// // //         setImgFailed(false);
// // //         setLogoFailed(false);
// // //         if (linkPreviewCache.has(url)) {
// // //             const cached = linkPreviewCache.get(url) ?? null;
// // //             setData(cached);
// // //             setLoading(false);
// // //             onResolved?.(!!cached);
// // //             return;
// // //         }
// // //         setLoading(true);
// // //         fetchLinkPreview(url).then(res => {
// // //             if (cancelled) return;
// // //             setData(res);
// // //             setLoading(false);
// // //             onResolved?.(!!res);
// // //         });
// // //         return () => { cancelled = true; };
// // //     }, [url, onResolved]);

// // //     if (!data) return null;

// // //     const hasBanner = Boolean(data.image && !imgFailed);
// // //     const hasLogo = Boolean(data.favicon && !logoFailed);

// // //     return (
// // //         <div className="hub-unfurl">
// // //             <div className="hub-unfurl-body">
// // //                 <div className="hub-unfurl-site">
// // //                     {hasLogo && (
// // //                         <img
// // //                             src={data.favicon}
// // //                             alt=""
// // //                             width={16}
// // //                             height={16}
// // //                             style={{ flexShrink: 0, borderRadius: 3, objectFit: 'contain' }}
// // //                             onError={() => setLogoFailed(true)}
// // //                         />
// // //                     )}
// // //                     <span>{data.siteName || url}</span>
// // //                     {loading && <Loader2 size={11} className="lfm-spin" style={{ marginLeft: 4 }} />}
// // //                     {showRawUrlToggle && onToggleRawUrl && (
// // //                         <button
// // //                             type="button"
// // //                             onClick={onToggleRawUrl}
// // //                             className="hub-unfurl-dismiss"
// // //                             style={{ marginLeft: onDismiss ? 4 : 'auto', fontSize: '0.62rem', fontFamily: 'var(--font-heading)', letterSpacing: '0.06em', textTransform: 'uppercase', padding: '1px 6px' }}
// // //                         >
// // //                             {rawUrlVisible ? 'Hide URL' : 'Show URL'}
// // //                         </button>
// // //                     )}
// // //                     {onDismiss && (
// // //                         <button
// // //                             type="button"
// // //                             onClick={onDismiss}
// // //                             aria-label="Dismiss link preview"
// // //                             title="Remove link preview"
// // //                             className="hub-unfurl-dismiss"
// // //                         >
// // //                             <X size={13} />
// // //                         </button>
// // //                     )}
// // //                 </div>

// // //                 <a
// // //                     href={url}
// // //                     target="_blank"
// // //                     rel="noopener noreferrer"
// // //                     className="hub-unfurl-title"
// // //                 >
// // //                     {data.title}
// // //                 </a>

// // //                 {!compact && data.description && (
// // //                     <p className="hub-unfurl-desc">{data.description}</p>
// // //                 )}

// // //                 {!compact && hasBanner && (
// // //                     <a href={url} target="_blank" rel="noopener noreferrer" className="hub-unfurl-media">
// // //                         <img
// // //                             src={data.image}
// // //                             alt={data.title}
// // //                             loading="lazy"
// // //                             onError={() => setImgFailed(true)}
// // //                         />
// // //                     </a>
// // //                 )}
// // //             </div>

// // //             {compact && hasBanner ? (
// // //                 <a href={url} target="_blank" rel="noopener noreferrer" className="hub-unfurl-thumb">
// // //                     <img
// // //                         src={data.image}
// // //                         alt={data.title}
// // //                         loading="lazy"
// // //                         onError={() => setImgFailed(true)}
// // //                     />
// // //                 </a>
// // //             ) : !hasBanner && hasLogo ? (
// // //                 <a
// // //                     href={url}
// // //                     target="_blank"
// // //                     rel="noopener noreferrer"
// // //                     className="hub-unfurl-logo"
// // //                     title={data.siteName || data.title}
// // //                 >
// // //                     <img
// // //                         src={data.favicon}
// // //                         alt={`${data.siteName || 'Website'} logo`}
// // //                         loading="lazy"
// // //                         onError={() => setLogoFailed(true)}
// // //                     />
// // //                 </a>
// // //             ) : null}
// // //         </div>
// // //     );
// // // });

// // // /* ============================================================
// // //    MEMOISED ROWS
// // //    ============================================================ */

// // // interface MessageRowProps {
// // //     msg: ChatMessage;
// // //     isOwn: boolean;
// // //     grouped: boolean;
// // //     showNewDivider: boolean;
// // //     canDelete: boolean;
// // //     myUid: string;
// // //     myName: string;
// // //     nameByUid: Map<string, string>;
// // //     photoByUid: Map<string, string>;
// // //     registerEl: (id: string, el: HTMLDivElement | null) => void;
// // //     onToggleReaction: (messageId: string, emoji: string, hasReacted: boolean) => void;
// // //     onReply: (msg: ChatMessage) => void;
// // //     onForward: (msg: ChatMessage) => void;
// // //     onDelete: (messageId: string) => void;
// // //     onPreview: (att: AttachmentItem) => void;
// // //     onOpenCode: (code: string, language: string, lineCount: number) => void;
// // //     onInspectProfile: (uid: string, fallbackName: string, fallbackRole: string) => void;
// // // }

// // // const NEEDS_MARKDOWN = /[`*_#>[\]~|]|^\s*([-+]|\d+\.)\s/m;

// // // /** Reaction pill. Hovering shows who reacted (names resolved from the roster, current user = "You"). */
// // // const ReactionChip: React.FC<{
// // //     emoji: string;
// // //     uids: string[];
// // //     mine: boolean;
// // //     myUid: string;
// // //     nameByUid: Map<string, string>;
// // //     onClick: () => void;
// // // }> = ({ emoji, uids, mine, myUid, nameByUid, onClick }) => {
// // //     const [open, setOpen] = useState(false);
// // //     const safeUids = Array.isArray(uids) ? uids : [];
// // //     const names = useMemo(() => {
// // //         const list = safeUids.filter(u => u !== myUid).map(u => nameByUid.get(u) || pseudonymFor(u));
// // //         return safeUids.includes(myUid) ? ['You', ...list] : list;
// // //     }, [safeUids, myUid, nameByUid]);

// // //     return (
// // //         <span className="hub-react-wrap"
// // //             onMouseEnter={() => setOpen(true)} onMouseLeave={() => setOpen(false)}
// // //             onFocus={() => setOpen(true)} onBlur={() => setOpen(false)}>
// // //             <button type="button" className={`hub-reaction ${mine ? 'mine' : ''}`} onClick={onClick}
// // //                 aria-label={`${emoji} reacted by ${joinNames(names)}. ${mine ? 'Click to remove your reaction' : 'Click to add yours'}`}>
// // //                 <span className="hub-react-emoji">{emoji}</span>
// // //                 <span key={uids.length} className="hub-react-count">{uids.length}</span>
// // //             </button>
// // //             {open && (
// // //                 <span role="tooltip" className="hub-react-tip">
// // //                     <span className="hub-react-tip-emoji">{emoji}</span>
// // //                     <span className="hub-react-tip-names">{joinNames(names)}</span>
// // //                     <span className="hub-react-tip-sub">reacted with {emoji}</span>
// // //                 </span>
// // //             )}
// // //         </span>
// // //     );
// // // };

// // // const MessageRowInner: React.FC<MessageRowProps> = ({
// // //     msg, isOwn, grouped, showNewDivider, canDelete, myUid, myName, nameByUid, photoByUid,
// // //     registerEl, onToggleReaction, onReply, onForward, onDelete, onPreview, onOpenCode, onInspectProfile
// // // }) => {
// // //     const [hovered, setHovered] = useState(false);
// // //     const [pickerOpen, setPickerOpen] = useState(false);
// // //     const [confirmDelete, setConfirmDelete] = useState(false);
// // //     const [previewReady, setPreviewReady] = useState(true);
// // //     const [showRawUrl, setShowRawUrl] = useState(false);
// // //     const name = safeName(msg.senderName, msg.senderId);
// // //     const avatarUrl = photoByUid.get(msg.senderId);
// // //     const safeText = typeof msg.text === 'string' ? msg.text : '';
// // //     const urls = useMemo(() => extractUrls(safeText), [safeText]);
// // //     const linkOnly = useMemo(() => isLinkOnlyMessage(safeText, urls), [safeText, urls]);
// // //     const hideRawLinkText = linkOnly && previewReady && !showRawUrl;

// // //     // Strip lines that consist solely of a previewed URL so commentary ("helow rodl") sits cleanly above the card
// // //     const displayText = useMemo(() => {
// // //         if (!safeText || hideRawLinkText) return '';
// // //         if (!previewReady || showRawUrl || urls.length === 0) return safeText;
// // //         const previewSet = new Set(urls.slice(0, 2));
// // //         return safeText
// // //             .split('\n')
// // //             .filter(line => !previewSet.has(line.trim()))
// // //             .join('\n')
// // //             .trim();
// // //     }, [safeText, hideRawLinkText, previewReady, showRawUrl, urls]);
// // //     const reactions = Object.entries(msg.reactions || {}).filter(
// // //         ([, uids]) => Array.isArray(uids) && uids.length > 0
// // //     );
// // //     const timeLabel = msg.createdAt ? formatTime(getMsgTimeMs(msg)) : 'sending…';

// // //     useEffect(() => {
// // //         if (!hovered) { setPickerOpen(false); setConfirmDelete(false); }
// // //     }, [hovered]);
// // //     useEffect(() => {
// // //         if (!confirmDelete) return;
// // //         const t = setTimeout(() => setConfirmDelete(false), 3000);
// // //         return () => clearTimeout(t);
// // //     }, [confirmDelete]);

// // //     const mentionNames = useMemo(() => {
// // //         const out: string[] = [];
// // //         const list = Array.isArray(msg.mentions) ? msg.mentions : [];
// // //         list.forEach(uid => {
// // //             if (uid === myUid) out.push(myName);
// // //             else { const n = nameByUid.get(uid); if (n) out.push(n); }
// // //         });
// // //         return out;
// // //     }, [msg.mentions, nameByUid, myUid, myName]);

// // //     const markdownComponents = useMemo(() => ({
// // //         a: ({ href, children }: any) => {
// // //             if (href === '#mention') return <span className="hub-mention">{children}</span>;
// // //             const childStr = Array.isArray(children) ? children.join('') : String(children ?? '');
// // //             const displayLabel = href && childStr === href ? formatShortUrlLabel(href) : children;
// // //             return (
// // //                 <a href={href} title={href} target="_blank" rel="noopener noreferrer">
// // //                     {displayLabel}
// // //                 </a>
// // //             );
// // //         },
// // //         code: ({ inline, className, children }: any) => {
// // //             const codeString = String(children).replace(/\n$/, '');
// // //             const match = /language-(\w+)/.exec(className || '');
// // //             const isBlock = inline === false || !!match || codeString.includes('\n');
// // //             if (!isBlock) {
// // //                 return <code style={{ fontFamily: 'Consolas, monospace', fontSize: '0.85em' }}>{children}</code>;
// // //             }
// // //             return <ChatCodeBlock language={match ? match[1] : 'text'} codeString={codeString} onOpenModal={onOpenCode} />;
// // //         },
// // //         pre: ({ children }: any) => <>{children}</>,
// // //         p: ({ children }: any) => <p style={{ margin: '0 0 4px' }}>{children}</p>
// // //     }), [onOpenCode]);

// // //     const body = useMemo(() => {
// // //         if (!displayText) return null;
// // //         if (mentionNames.length === 0 && !NEEDS_MARKDOWN.test(displayText) && urls.length === 0) {
// // //             return <div className="mlab-md" style={{ whiteSpace: 'pre-wrap' }}>{displayText}</div>;
// // //         }
// // //         return (
// // //             <div className="mlab-md">
// // //                 <ReactMarkdown components={markdownComponents as any}>
// // //                     {formatChatText(displayText, mentionNames)}
// // //                 </ReactMarkdown>
// // //             </div>
// // //         );
// // //     }, [displayText, urls.length, mentionNames, markdownComponents]);

// // //     return (
// // //         <>
// // //             {showNewDivider && <div className="hub-divider-new">NEW MESSAGES</div>}
// // //             <div
// // //                 className={`hub-msg-row mlab-fade-in ${isOwn ? 'hub-msg-row--own' : ''} ${grouped ? 'hub-msg-row--grouped' : ''} ${!msg.createdAt ? 'hub-pending' : ''}`}
// // //                 data-msg-id={msg.id}
// // //                 ref={el => registerEl(msg.id, el)}
// // //                 onMouseEnter={() => setHovered(true)}
// // //                 onMouseLeave={() => setHovered(false)}
// // //                 onTouchStart={() => setHovered(true)}
// // //             >
// // //                 {grouped ? (
// // //                     <div className="hub-avatar-spacer" aria-hidden><span className="hub-ghost-time">{timeLabel}</span></div>
// // //                 ) : (
// // //                     <button
// // //                         type="button"
// // //                         className={`hub-avatar ${isOwn ? 'hub-avatar--own' : ''}`}
// // //                         onClick={() => onInspectProfile(msg.senderId, name, msg.senderRole)}
// // //                         title={`View ${name}'s profile`}
// // //                         style={{ width: 34, height: 34, fontSize: '0.72rem', cursor: 'pointer' }}
// // //                     >
// // //                         {avatarUrl ? <img src={avatarUrl} alt={name} /> : initials(name)}
// // //                     </button>
// // //                 )}

// // //                 <div className="hub-msg-col">
// // //                     {!grouped && (
// // //                         <div className="hub-msg-head">
// // //                             <button type="button" className="hub-name-btn" onClick={() => onInspectProfile(msg.senderId, name, msg.senderRole)}>
// // //                                 {isOwn ? 'You' : name}
// // //                             </button>
// // //                             {msg.senderRole?.toLowerCase() !== 'learner' && getRoleBadge(msg.senderRole)}
// // //                             <span className="hub-time">{timeLabel}</span>
// // //                         </div>
// // //                     )}

// // //                     <div className={`hub-bubble ${isOwn ? 'hub-bubble--own' : ''} ${grouped ? 'hub-bubble--grouped' : ''}`}>
// // //                         {msg.forwardedFrom && (
// // //                             <div className="hub-meta">
// // //                                 <Share2 size={11} /> Forwarded from {safeName(msg.forwardedFrom.originalSender, '')} in {msg.forwardedFrom.channelName}
// // //                             </div>
// // //                         )}
// // //                         {msg.replyTo && (
// // //                             <div className="hub-quote">
// // //                                 <strong>{safeName(msg.replyTo.senderName, '')}</strong>
// // //                                 <div style={{ whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis', maxWidth: 320 }}>{redactDigits(msg.replyTo.text)}</div>
// // //                             </div>
// // //                         )}

// // //                         {body}

// // //                         {urls.length > 0 && (
// // //                             <div style={{ display: 'flex', flexDirection: 'column', gap: 4, marginTop: hideRawLinkText ? 0 : 4 }}>
// // //                                 {urls.slice(0, 2).map((u, idx) => (
// // //                                     <LinkPreviewCard
// // //                                         key={u}
// // //                                         url={u}
// // //                                         showRawUrlToggle={idx === 0 && displayText !== safeText}
// // //                                         rawUrlVisible={showRawUrl}
// // //                                         onToggleRawUrl={() => setShowRawUrl(v => !v)}
// // //                                         onResolved={idx === 0 ? setPreviewReady : undefined}
// // //                                     />
// // //                                 ))}
// // //                             </div>
// // //                         )}

// // //                         {(msg.attachments || []).filter(a => isSafeHttpUrl(a.url)).map(att => {
// // //                             const isImage = att.type?.startsWith('image/');
// // //                             return (
// // //                                 <div key={att.url} style={{ marginTop: 6 }}>
// // //                                     {isImage && (
// // //                                         <img src={att.url} alt={att.name} loading="lazy" decoding="async" onClick={() => onPreview(att)}
// // //                                             style={{ maxWidth: 260, maxHeight: 200, cursor: 'zoom-in', display: 'block', marginBottom: 4, border: '1px solid var(--mlab-border)', borderRadius: 8 }} />
// // //                                     )}
// // //                                     <div className="hub-file">
// // //                                         {isImage ? <ImageIcon size={14} /> : <FileText size={14} />}
// // //                                         <button type="button" onClick={() => onPreview(att)}>{att.name}</button>
// // //                                         <span className="hub-file-size">{formatBytes(att.size)}</span>
// // //                                         <a href={att.url} target="_blank" rel="noopener noreferrer" download aria-label={`Download ${att.name}`}><Download size={13} /></a>
// // //                                     </div>
// // //                                 </div>
// // //                             );
// // //                         })}

// // //                         {hovered && (
// // //                             <div className="hub-hover-bar" style={{ [isOwn ? 'left' : 'right']: 8 }}>
// // //                                 {QUICK_REACTIONS.map(emo => {
// // //                                     const raw = msg.reactions?.[emo];
// // //                                     const has = Array.isArray(raw) && raw.includes(myUid);
// // //                                     return (
// // //                                         <button key={emo} type="button" className={has ? 'on' : ''} aria-label={`React ${emo}`}
// // //                                             onClick={() => onToggleReaction(msg.id, emo, has)}>{emo}</button>
// // //                                     );
// // //                                 })}
// // //                                 <button type="button" title="Add reaction" aria-label="Add reaction" onClick={() => setPickerOpen(p => !p)}><SmilePlus size={15} /></button>
// // //                                 <span className="hub-hover-sep" />
// // //                                 <button type="button" title="Reply" aria-label="Reply" onClick={() => onReply(msg)}><CornerUpLeft size={14} /></button>
// // //                                 <button type="button" title="Forward" aria-label="Forward" onClick={() => onForward(msg)}><Share2 size={14} /></button>
// // //                                 {canDelete && (confirmDelete ? (
// // //                                     <button type="button" className="danger" onClick={() => onDelete(msg.id)}>Delete?</button>
// // //                                 ) : (
// // //                                     <button type="button" title="Delete message" aria-label="Delete message" onClick={() => setConfirmDelete(true)}><Trash2 size={14} /></button>
// // //                                 ))}
// // //                                 {pickerOpen && (
// // //                                     <div className="hub-react-picker">
// // //                                         {PICKER_EMOJIS.map(emo => {
// // //                                             const raw = msg.reactions?.[emo];
// // //                                             const has = Array.isArray(raw) && raw.includes(myUid);
// // //                                             return (
// // //                                                 <button key={emo} type="button" onClick={() => {
// // //                                                     onToggleReaction(msg.id, emo, has);
// // //                                                     setPickerOpen(false);
// // //                                                 }}>{emo}</button>
// // //                                             );
// // //                                         })}
// // //                                     </div>
// // //                                 )}
// // //                             </div>
// // //                         )}
// // //                     </div>

// // //                     {reactions.length > 0 && (
// // //                         <div className="hub-reactions">
// // //                             {reactions.map(([emoji, uids]) => (
// // //                                 <ReactionChip key={emoji} emoji={emoji} uids={uids} mine={uids.includes(myUid)} myUid={myUid}
// // //                                     nameByUid={nameByUid} onClick={() => onToggleReaction(msg.id, emoji, uids.includes(myUid))} />
// // //                             ))}
// // //                             <button type="button" className="hub-reaction hub-reaction--add" aria-label="Add reaction"
// // //                                 onClick={() => { setHovered(true); setPickerOpen(true); }}>
// // //                                 <SmilePlus size={13} />
// // //                             </button>
// // //                         </div>
// // //                     )}
// // //                 </div>
// // //             </div>
// // //         </>
// // //     );
// // // };

// // // const MessageRow = memo(MessageRowInner, (p, n) =>
// // //     p.msg.id === n.msg.id &&
// // //     p.msg.text === n.msg.text &&
// // //     (p.msg.createdAt == null) === (n.msg.createdAt == null) &&
// // //     JSON.stringify(p.msg.reactions || {}) === JSON.stringify(n.msg.reactions || {}) &&
// // //     (p.msg.attachments?.length || 0) === (n.msg.attachments?.length || 0) &&
// // //     p.isOwn === n.isOwn &&
// // //     p.grouped === n.grouped &&
// // //     p.canDelete === n.canDelete &&
// // //     p.showNewDivider === n.showNewDivider &&
// // //     p.nameByUid === n.nameByUid &&
// // //     p.photoByUid === n.photoByUid &&
// // //     p.myName === n.myName &&
// // //     p.onToggleReaction === n.onToggleReaction &&
// // //     p.onDelete === n.onDelete &&
// // //     p.onOpenCode === n.onOpenCode &&
// // //     p.onInspectProfile === n.onInspectProfile
// // // );

// // // interface DmRowProps {
// // //     person: Person;
// // //     dmId: string;
// // //     active: boolean;
// // //     online: boolean;
// // //     unread: number;
// // //     onOpen: (p: Person) => void;
// // //     onInspect: (p: Person) => void;
// // // }

// // // const DmRow = memo<DmRowProps>(({ person, active, online, unread, onOpen, onInspect }) => (
// // //     <div className={`hub-nav-item hub-dm-row ${active ? 'active' : ''} ${unread ? 'unread' : ''}`}>
// // //         <button type="button" className="hub-dm-main" onClick={() => onOpen(person)}>
// // //             <span className="hub-avatar" style={{ width: 24, height: 24, fontSize: '0.62rem' }}>
// // //                 {person.photoURL ? <img src={person.photoURL} alt={person.fullName} /> : initials(person.fullName)}
// // //                 <span className={`hub-presence ${online ? 'on' : ''}`} aria-label={online ? 'Online' : 'Offline'} />
// // //             </span>
// // //             <span className="hub-nav-label">{person.fullName}</span>
// // //             {unread > 0 && !active && <span className="hub-badge">{unread > 99 ? '99+' : unread}</span>}
// // //         </button>
// // //         <button type="button" className="hub-dm-info" onClick={() => onInspect(person)}
// // //             title={`View ${person.fullName}'s profile`} aria-label={`View ${person.fullName}'s profile`}>
// // //             <UserIcon size={13} />
// // //         </button>
// // //     </div>
// // // ));

// // // /* ============================================================
// // //    PROFILE INSPECTOR DRAWER
// // //    ============================================================ */

// // // interface ProfileInspectorProps {
// // //     person: Person;
// // //     isOnline: boolean;
// // //     cohortName: string;
// // //     isSelf: boolean;
// // //     canSeeEmail: boolean;
// // //     onClose: () => void;
// // //     onMessageUser: (p: Person) => void;
// // // }

// // // const ProfileInspectorDrawer: React.FC<ProfileInspectorProps> = memo(({
// // //     person, isOnline, cohortName, isSelf, canSeeEmail, onClose, onMessageUser
// // // }) => (
// // //     <aside aria-label="Member profile" className="hub-drawer">
// // //         <div className="lfm-header hub-bar">
// // //             <h2 className="lfm-header__title"><UserIcon size={14} /> Profile</h2>
// // //             <button type="button" className="lfm-close-btn" onClick={onClose} aria-label="Close profile panel"><X size={18} /></button>
// // //         </div>

// // //         <div className="hub-drawer-body">
// // //             <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'center', textAlign: 'center', paddingBottom: '1rem', borderBottom: '2px solid var(--mlab-border)' }}>
// // //                 <div className="hub-avatar hub-avatar--own" style={{ width: 88, height: 88, fontSize: '1.6rem', borderWidth: 2, borderBottom: '4px solid var(--mlab-green)', marginBottom: '0.75rem' }}>
// // //                     {person.photoURL ? <img src={person.photoURL} alt={person.fullName} /> : initials(person.fullName)}
// // //                 </div>

// // //                 <div style={{ fontFamily: 'var(--font-heading)', fontSize: '1.05rem', fontWeight: 700, letterSpacing: '0.05em', textTransform: 'uppercase', color: 'var(--mlab-blue)' }}>
// // //                     {person.fullName} {isSelf && '(You)'}
// // //                 </div>

// // //                 <div style={{ display: 'flex', alignItems: 'center', gap: 8, marginTop: 6 }}>
// // //                     {getRoleBadge(person.role)}
// // //                     <span style={{ display: 'inline-flex', alignItems: 'center', gap: 5, fontFamily: 'var(--font-heading)', fontSize: '0.68rem', fontWeight: 700, letterSpacing: '0.08em', textTransform: 'uppercase', color: isOnline ? 'var(--mlab-green-dark)' : 'var(--mlab-grey)' }}>
// // //                         <span style={{ width: 8, height: 8, background: isOnline ? 'var(--mlab-green)' : 'var(--mlab-grey-lt)', display: 'inline-block' }} />
// // //                         {isOnline ? 'Active now' : 'Offline'}
// // //                     </span>
// // //                 </div>
// // //             </div>

// // //             {!isSelf && (
// // //                 <button type="button" className="lfm-btn lfm-btn--primary lfm-btn--block" onClick={() => onMessageUser(person)}>
// // //                     <MessageSquare size={14} color="var(--mlab-green)" /> Direct Message
// // //                 </button>
// // //             )}

// // //             <div>
// // //                 <div className="lfm-section-hdr"><FileText size={13} /> About / Bio</div>
// // //                 <div className="lfm-flags-panel" style={{ fontSize: '0.84rem', lineHeight: 1.5, color: person.bio ? 'var(--mlab-blue)' : 'var(--mlab-grey)', fontStyle: person.bio ? 'normal' : 'italic' }}>
// // //                     {person.bio || 'No bio added yet.'}
// // //                 </div>
// // //             </div>

// // //             <div>
// // //                 <div className="lfm-section-hdr"><Layers size={13} /> Cohort &amp; Info</div>
// // //                 <div style={{ display: 'flex', flexDirection: 'column', gap: '0.65rem' }}>
// // //                     <div className="lfm-flags-panel" style={{ gap: '0.2rem' }}>
// // //                         <span className="hub-drawer-label">Assigned Cohort</span>
// // //                         <span style={{ fontWeight: 700, color: 'var(--mlab-blue)', fontSize: '0.88rem' }}>
// // //                             {person.cohortName || cohortName || 'Active Cohort'}
// // //                         </span>
// // //                     </div>

// // //                     {canSeeEmail && person.email && (
// // //                         <div className="lfm-flags-panel" style={{ flexDirection: 'row', alignItems: 'center', gap: 8 }}>
// // //                             <Mail size={13} color="var(--mlab-blue)" style={{ flexShrink: 0 }} />
// // //                             <span style={{ color: 'var(--mlab-blue)', fontSize: '0.82rem', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{person.email}</span>
// // //                         </div>
// // //                     )}
// // //                 </div>
// // //             </div>
// // //         </div>
// // //     </aside>
// // // ));

// // // /* ============================================================
// // //    SMALL SHARED UI
// // //    ============================================================ */

// // // const CohortSelect: React.FC<{
// // //     cohorts: Array<{ id: string; name: string }>;
// // //     value: string;
// // //     onChange: (id: string) => void;
// // // }> = ({ cohorts, value, onChange }) => (
// // //     <label className="hub-cohort">
// // //         <span>Cohort:</span>
// // //         <select aria-label="Select cohort" className="lfm-select mlab-hub-input" value={value} onChange={e => onChange(e.target.value)}>
// // //             {cohorts.map(c => <option key={c.id} value={c.id}>{c.name}</option>)}
// // //         </select>
// // //     </label>
// // // );

// // // /* ============================================================
// // //    ERROR BOUNDARY
// // //    ============================================================ */

// // // class HubErrorBoundary extends React.Component<{ children: React.ReactNode }, { hasError: boolean }> {
// // //     state = { hasError: false };
// // //     static getDerivedStateFromError() { return { hasError: true }; }
// // //     componentDidCatch(err: unknown) { console.error('[CommunityHub] render crash:', err); }
// // //     render() {
// // //         if (this.state.hasError) {
// // //             return (
// // //                 <div role="alert" style={{ padding: '2rem' }}>
// // //                     <div className="lfm-error-banner">
// // //                         <AlertCircle size={16} />
// // //                         <span>Something went wrong loading the Community Hub.</span>
// // //                     </div>
// // //                     <button type="button" className="lfm-btn lfm-btn--primary" onClick={() => this.setState({ hasError: false })} style={{ marginTop: '1rem' }}>
// // //                         <RefreshCw size={13} /> Try again
// // //                     </button>
// // //                 </div>
// // //             );
// // //         }
// // //         return this.props.children;
// // //     }
// // // }

// // // /* ============================================================
// // //    MAIN COMPONENT
// // //    ============================================================ */

// // // const CommunityHubInner: React.FC<CommunityHubProps> = ({ cohortId, user, cohorts = [], onCohortChange }) => {
// // //     const [initialUrl] = useState<HubUrlState>(readHubUrlState);
// // //     const [localCohortId, setLocalCohortId] = useState<string>(initialUrl.cohort || cohortId || '');
// // //     const effectiveCohortId = localCohortId || cohortId || '';
// // //     const urlChannelRef = useRef(initialUrl.channel);
// // //     const urlDmRef = useRef(initialUrl.dm);

// // //     /* The cohort in the URL is authoritative on first load. The parent page often re-applies its own
// // //        default cohort after mounting (once its cohort list loads), which used to overwrite the one in the
// // //        address bar. So: remember the URL cohort as "pending", keep local state on it, and (re)ask the parent
// // //        to adopt it until it does. Capped retries so a parent that refuses can't cause a loop. */
// // //     const urlCohortRef = useRef(initialUrl.cohort);
// // //     const urlCohortTriesRef = useRef(0);
// // //     useEffect(() => {
// // //         const want = urlCohortRef.current;
// // //         if (want) {
// // //             if (cohortId === want) {
// // //                 urlCohortRef.current = ''; // parent adopted it — done
// // //             } else if (cohorts.length > 0 && !cohorts.some(c => c.id === want)) {
// // //                 urlCohortRef.current = ''; // not one of this user's cohorts — ignore the URL value
// // //             } else if (urlCohortTriesRef.current < 6) {
// // //                 urlCohortTriesRef.current += 1;
// // //                 try { onCohortChange?.(want); } catch (err) { console.error('[CommunityHub] onCohortChange threw:', err); }
// // //                 return; // keep local on the URL cohort for now
// // //             } else {
// // //                 urlCohortRef.current = ''; // parent keeps refusing — fall back to its choice
// // //             }
// // //         }
// // //         if (cohortId && cohortId !== localCohortId) setLocalCohortId(cohortId);
// // //         // eslint-disable-next-line react-hooks/exhaustive-deps
// // //     }, [cohortId, cohorts]);

// // //     useEffect(() => {
// // //         if (cohorts.length === 0) return;
// // //         const ids = cohorts.map(c => c.id);
// // //         if (ids.includes(effectiveCohortId)) return;
// // //         const target = ids.includes(cohortId) ? cohortId : ids[0];
// // //         dlog('cohort not in list, correcting →', target);
// // //         urlChannelRef.current = '';
// // //         urlDmRef.current = '';
// // //         urlCohortRef.current = '';
// // //         setLocalCohortId(target);
// // //         if (target !== cohortId) { try { onCohortChange?.(target); } catch { /* ignore */ } }
// // //         // eslint-disable-next-line react-hooks/exhaustive-deps
// // //     }, [cohorts, effectiveCohortId, cohortId]);

// // //     const myName = safeName(user.fullName, user.uid);
// // //     const isStaff = STAFF_ROLES.includes(user.role?.toLowerCase());

// // //     /* ── Core data state ── */
// // //     const [channels, setChannels] = useState<Channel[]>([]);
// // //     const [channelsStatus, setChannelsStatus] = useState<LoadStatus>('loading');
// // //     const [channelsRetryNonce, setChannelsRetryNonce] = useState(0);
// // //     const channelsRef = useRef<Channel[]>([]);
// // //     useEffect(() => { channelsRef.current = channels; }, [channels]);

// // //     const [activeChannel, setActiveChannel] = useState<string>('');
// // //     const [activeDmUser, setActiveDmUser] = useState<Person | null>(null);

// // //     const PAGE_SIZE = 35;
// // //     const [liveMessages, setLiveMessages] = useState<ChatMessage[]>([]);
// // //     const [olderMessages, setOlderMessages] = useState<ChatMessage[]>([]);
// // //     const [isLoadingOlder, setIsLoadingOlder] = useState(false);
// // //     const [hasMoreHistory, setHasMoreHistory] = useState(false);
// // //     const oldestCursorRef = useRef<QueryDocumentSnapshot | null>(null);
// // //     const loadingOlderLockRef = useRef(false);
// // //     const scrollRestoreRef = useRef<{ prevHeight: number; prevTop: number } | null>(null);

// // //     // Merge paginated older messages + real-time tail without duplicates
// // //     const messages = useMemo(() => {
// // //         if (olderMessages.length === 0) return liveMessages;
// // //         const liveIds = new Set(liveMessages.map(m => m.id));
// // //         const filteredOlder = olderMessages.filter(m => !liveIds.has(m.id));
// // //         return [...filteredOlder, ...liveMessages];
// // //     }, [olderMessages, liveMessages]);

// // //     const [feedStatus, setFeedStatus] = useState<LoadStatus>('loading');
// // //     const [feedRetryNonce, setFeedRetryNonce] = useState(0);

// // //     const [rosterStatus, setRosterStatus] = useState<LoadStatus>('loading');
// // //     const [rosterRetryNonce, setRosterRetryNonce] = useState(0);
// // //     const [cohortUsers, setCohortUsers] = useState<Person[]>([]);
// // //     const [cohortStaff, setCohortStaff] = useState<Person[]>([]);
// // //     const [staffLoaded, setStaffLoaded] = useState(false);
// // //     const rosterLoadedAtRef = useRef(0);
// // //     const [rosterPartial, setRosterPartial] = useState(false);

// // //     const [unreadStubs, setUnreadStubs] = useState<UnreadStub[]>([]);
// // //     const [bgEnabled, setBgEnabled] = useState(false);
// // //     const [readTick, setReadTick] = useState(0);
// // //     const [onlineUserIds, setOnlineUserIds] = useState<Set<string>>(new Set());

// // //     /* ── Composer state ── */
// // //     const [hasDraft, setHasDraft] = useState(false);
// // //     const [draftPreviewUrl, setDraftPreviewUrl] = useState<string | null>(null);
// // //     const [dismissedPreviewUrls, setDismissedPreviewUrls] = useState<Set<string>>(new Set());
// // //     const [isSending, setIsSending] = useState(false);
// // //     const [replyingTo, setReplyingTo] = useState<ChatMessage | null>(null);
// // //     const [stagedAttachment, setStagedAttachment] = useState<File | null>(null);
// // //     const [isUploadingAttachment, setIsUploadingAttachment] = useState(false);
// // //     const [uploadProgress, setUploadProgress] = useState(0);
// // //     const [attachmentError, setAttachmentError] = useState<string | null>(null);
// // //     const [mentionSearch, setMentionSearch] = useState<string | null>(null);
// // //     const [showEmojiPopover, setShowEmojiPopover] = useState(false);
// // //     const [activeFormats, setActiveFormats] = useState({
// // //         bold: false, italic: false, strike: false, ul: false, ol: false, quote: false, code: false, codeBlock: false,
// // //     });
// // //     const [mentionSelectedIdx, setMentionSelectedIdx] = useState(0);

// // //     /* ── UI & Profile Drawer state ── */
// // //     const [isChatFullscreen, setIsChatFullscreen] = useState(false);
// // //     const [inspectedPerson, setInspectedPerson] = useState<Person | null>(null);
// // //     const [dmSearch, setDmSearch] = useState(initialUrl.q);
// // //     const [showJump, setShowJump] = useState(false);
// // //     const [channelsCollapsed, setChannelsCollapsed] = useState(false);
// // //     const [dmsCollapsed, setDmsCollapsed] = useState(false);
// // //     const [dmVisibleCount, setDmVisibleCount] = useState(DM_PAGE_SIZE);

// // //     const [showCreateModal, setShowCreateModal] = useState(false);
// // //     const [newChannelName, setNewChannelName] = useState('');
// // //     const [isNewChannelPrivate, setIsNewChannelPrivate] = useState(false);
// // //     const [isCreatingChannel, setIsCreatingChannel] = useState(false);
// // //     const [selectedMembers, setSelectedMembers] = useState<string[]>([]);

// // //     const [showManageMembersModal, setShowManageMembersModal] = useState(false);
// // //     const [memberSearchQuery, setMemberSearchQuery] = useState('');
// // //     const [memberFilterTab, setMemberFilterTab] = useState<'all' | 'in_channel' | 'available'>('all');
// // //     const [updatingMemberId, setUpdatingMemberId] = useState<string | null>(null);

// // //     const [forwardingMsg, setForwardingMsg] = useState<ChatMessage | null>(null);
// // //     const [previewFile, setPreviewFile] = useState<AttachmentItem | null>(null);
// // //     const [activeCodeModal, setActiveCodeModal] = useState<{ code: string; language: string; lineCount: number } | null>(null);

// // //     const [showSnippetModal, setShowSnippetModal] = useState(false);
// // //     const [snippetLanguage, setSnippetLanguage] = useState('html');
// // //     const [snippetCode, setSnippetCode] = useState('');
// // //     const [snippetComment, setSnippetComment] = useState('');

// // //     useEffect(() => {
// // //         if (!isChatFullscreen) return;
// // //         const prevOverflow = document.body.style.overflow;
// // //         document.body.style.overflow = 'hidden';

// // //         const onKeyDown = (e: KeyboardEvent) => {
// // //             if (
// // //                 e.key === 'Escape' &&
// // //                 !showCreateModal && !showManageMembersModal && !forwardingMsg &&
// // //                 !showSnippetModal && !activeCodeModal && !previewFile
// // //             ) {
// // //                 setIsChatFullscreen(false);
// // //             }
// // //         };
// // //         window.addEventListener('keydown', onKeyDown);
// // //         return () => {
// // //             document.body.style.overflow = prevOverflow;
// // //             window.removeEventListener('keydown', onKeyDown);
// // //         };
// // //     }, [isChatFullscreen, showCreateModal, showManageMembersModal, forwardingMsg, showSnippetModal, activeCodeModal, previewFile]);

// // //     /* ── Unread state ── */
// // //     const [unreadIds, setUnreadIds] = useState<Set<string>>(new Set());
// // //     const [initialUnreadId, setInitialUnreadId] = useState<string | null>(null);
// // //     const [unreadAboveCount, setUnreadAboveCount] = useState(0);
// // //     const [unreadBelowCount, setUnreadBelowCount] = useState(0);

// // //     /* ── Refs ── */
// // //     const fileInputRef = useRef<HTMLInputElement>(null);
// // //     const feedContainerRef = useRef<HTMLDivElement>(null);
// // //     const editorRef = useRef<HTMLDivElement>(null);
// // //     const mentionRangeRef = useRef<{ node: Text; start: number; end: number } | null>(null);
// // //     const messageElementsRef = useRef(new Map<string, HTMLDivElement>());
// // //     const activeChannelRef = useRef<string>(activeChannel);
// // //     useEffect(() => { activeChannelRef.current = activeChannel; }, [activeChannel]);
// // //     const nearBottomRef = useRef(true);
// // //     const initialScrollPendingRef = useRef(true);
// // //     const prevLastIdRef = useRef<string | null>(null);
// // //     const scrollRafRef = useRef<number | null>(null);
// // //     const lastSendAtRef = useRef(0);
// // //     const dmCreatedRef = useRef<Set<string>>(new Set());

// // //     /* ── Derived ── */
// // //     const activeCohortName = useMemo(
// // //         () => cohorts.find(c => c.id === effectiveCohortId)?.name || `Cohort #${effectiveCohortId.slice(0, 8).toUpperCase()}`,
// // //         [cohorts, effectiveCohortId]
// // //     );
// // //     const activeChannelData = channels.find(c => c.id === activeChannel);
// // //     const rosterReady = rosterStatus === 'ready';
// // //     const feedReady = feedStatus === 'ready';
// // //     const visibleChannels = useMemo(() => channels.filter(c => !c.isDirect), [channels]);

// // //     const allMentionableUsers = useMemo(() => {
// // //         const seen = new Set<string>();
// // //         const out: Person[] = [];
// // //         [...cohortStaff, ...cohortUsers].forEach(p => {
// // //             if (p.uid === user.uid || seen.has(p.uid)) return;
// // //             seen.add(p.uid);
// // //             out.push(p);
// // //         });
// // //         return out;
// // //     }, [cohortStaff, cohortUsers, user.uid]);

// // //     const personByUid = useMemo(() => {
// // //         const m = new Map<string, Person>();
// // //         allMentionableUsers.forEach(p => m.set(p.uid, p));
// // //         const selfProf = profileCache.get(user.uid);
// // //         m.set(user.uid, {
// // //             uid: user.uid,
// // //             fullName: myName,
// // //             role: user.role || 'learner',
// // //             photoURL: selfProf?.photoURL,
// // //             bio: selfProf?.bio,
// // //             email: selfProf?.email,
// // //         });
// // //         return m;
// // //     }, [allMentionableUsers, user.uid, user.role, myName]);

// // //     const nameByUid = useMemo(() => {
// // //         const m = new Map<string, string>();
// // //         allMentionableUsers.forEach(p => m.set(p.uid, p.fullName));
// // //         return m;
// // //     }, [allMentionableUsers]);

// // //     const photoByUid = useMemo(() => {
// // //         const m = new Map<string, string>();
// // //         personByUid.forEach((p, uid) => { if (p.photoURL) m.set(uid, p.photoURL); });
// // //         return m;
// // //     }, [personByUid]);

// // //     const filteredMentionUsers = useMemo(
// // //         () => (mentionSearch !== null && rosterReady)
// // //             ? allMentionableUsers.filter(u => u.fullName.toLowerCase().includes(mentionSearch.toLowerCase())).slice(0, 8)
// // //             : [],
// // //         [mentionSearch, allMentionableUsers, rosterReady]
// // //     );

// // //     const cohortMemberCount = cohortUsers.length + cohortStaff.filter(s => !cohortUsers.some(u => u.uid === s.uid)).length + 1;
// // //     const cohortOnlineCount = useMemo(() => {
// // //         const ids = new Set<string>([...cohortUsers, ...cohortStaff].map(u => u.uid));
// // //         ids.add(user.uid);
// // //         let n = 0;
// // //         onlineUserIds.forEach(id => { if (ids.has(id)) n++; });
// // //         return n;
// // //     }, [onlineUserIds, cohortUsers, cohortStaff, user.uid]);

// // //     const filteredDmUsers = useMemo(() => {
// // //         const q = dmSearch.trim().toLowerCase();
// // //         return q ? cohortUsers.filter(u => u.fullName.toLowerCase().includes(q)) : cohortUsers;
// // //     }, [cohortUsers, dmSearch]);

// // //     /* ── Read-timestamp helpers ── */
// // //     const readMapKey = `mlab_last_read_${user.uid}`;
// // //     const loadReadMap = (key: string): Record<string, number> => {
// // //         try { return JSON.parse(localStorage.getItem(key) || '{}') || {}; } catch { return {}; }
// // //     };
// // //     const lastReadRef = useRef<Record<string, number> | null>(null);
// // //     if (lastReadRef.current === null) lastReadRef.current = loadReadMap(readMapKey);
// // //     useEffect(() => { lastReadRef.current = loadReadMap(readMapKey); setReadTick(t => t + 1); }, [readMapKey]);
// // //     const persistTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

// // //     const getLastReadTimestamp = useCallback((channelId: string): number => lastReadRef.current?.[channelId] || 0, []);

// // //     const setLastReadTimestamp = useCallback((channelId: string, time: number) => {
// // //         const map = lastReadRef.current!;
// // //         if ((map[channelId] || 0) >= time - 1000) return;
// // //         map[channelId] = time;
// // //         setReadTick(t => t + 1);
// // //         if (persistTimerRef.current) clearTimeout(persistTimerRef.current);
// // //         persistTimerRef.current = setTimeout(() => {
// // //             try { localStorage.setItem(readMapKey, JSON.stringify(map)); } catch { /* ignore */ }
// // //         }, 600);
// // //     }, [readMapKey]);

// // //     useEffect(() => () => { if (persistTimerRef.current) clearTimeout(persistTimerRef.current); }, []);

// // //     const unreadByChannel = useMemo(() => {
// // //         const map = lastReadRef.current || {};
// // //         const counts: Record<string, number> = {};
// // //         unreadStubs.forEach(m => {
// // //             if (m.senderId === user.uid) return;
// // //             if (m.ms > (map[m.channelId] || 0)) counts[m.channelId] = (counts[m.channelId] || 0) + 1;
// // //         });
// // //         return counts;
// // //         // eslint-disable-next-line react-hooks/exhaustive-deps
// // //     }, [unreadStubs, readTick, user.uid]);

// // //     const scrollToBottom = useCallback((smooth = true) => {
// // //         const el = feedContainerRef.current;
// // //         if (el) el.scrollTo({ top: el.scrollHeight, behavior: smooth ? 'smooth' : 'auto' });
// // //     }, []);

// // //     const getDmChannelId = useCallback((targetUid: string) => {
// // //         const sorted = [user.uid, targetUid].sort();
// // //         return `dm_${sorted[0]}_${sorted[1]}`;
// // //     }, [user.uid]);

// // //     /* ============================================================
// // //        EFFECTS
// // //        ============================================================ */

// // //     useEffect(() => {
// // //         if (!user.uid) return;
// // //         getProfiles([user.uid]).catch(() => { });
// // //         const userRef = doc(db, 'users', user.uid);
// // //         const mark = (isOnline: boolean) => {
// // //             setDoc(userRef, { isOnline, lastActiveAt: serverTimestamp() }, { merge: true }).catch(() => { });
// // //         };
// // //         mark(true);
// // //         const interval = setInterval(() => { if (document.visibilityState === 'visible') mark(true); }, PRESENCE_HEARTBEAT_MS);
// // //         const onVis = () => mark(document.visibilityState === 'visible');
// // //         const onUnload = () => mark(false);
// // //         window.addEventListener('beforeunload', onUnload);
// // //         document.addEventListener('visibilitychange', onVis);
// // //         return () => {
// // //             clearInterval(interval);
// // //             mark(false);
// // //             window.removeEventListener('beforeunload', onUnload);
// // //             document.removeEventListener('visibilitychange', onVis);
// // //         };
// // //     }, [user.uid]);

// // //     // Presence — a light poll instead of a live listener on EVERY online user platform-wide
// // //     // (that listener re-fired on every heartbeat from every user and downloaded their full profile docs).
// // //     useEffect(() => {
// // //         if (!rosterReady) return;
// // //         let cancelled = false;
// // //         const poll = async () => {
// // //             if (document.visibilityState !== 'visible') return;
// // //             try {
// // //                 const snap = await timed('presence', getDocs(query(collection(db, 'users'), where('isOnline', '==', true))), 10000);
// // //                 if (cancelled) return;
// // //                 const now = Date.now();
// // //                 const set = new Set<string>();
// // //                 snap.docs.forEach(d => {
// // //                     const la = d.get('lastActiveAt');
// // //                     if (!la || now - toMs(la) < PRESENCE_STALE_MS) set.add(d.id);
// // //                 });
// // //                 setOnlineUserIds(prev => (sameSet(prev, set) ? prev : set));
// // //             } catch { /* presence is non-critical */ }
// // //         };
// // //         poll();
// // //         const interval = setInterval(poll, PRESENCE_POLL_MS);
// // //         const onVis = () => { if (document.visibilityState === 'visible') poll(); };
// // //         document.addEventListener('visibilitychange', onVis);
// // //         return () => { cancelled = true; clearInterval(interval); document.removeEventListener('visibilitychange', onVis); };
// // //     }, [rosterReady]);

// // //     useEffect(() => {
// // //         if (unreadIds.size === 0 && initialUnreadId !== null) {
// // //             const t = setTimeout(() => setInitialUnreadId(null), 1500);
// // //             return () => clearTimeout(t);
// // //         }
// // //     }, [unreadIds.size, initialUnreadId]);

// // //     useLayoutEffect(() => {
// // //         dlog('reset for cohort', effectiveCohortId);
// // //         const cachedRoster = rosterCache.get(effectiveCohortId);
// // //         const cachedStaff = staffCache.get(effectiveCohortId);

// // //         setActiveChannel(
// // //             urlDmRef.current ? '' : (urlChannelRef.current || (effectiveCohortId ? `${effectiveCohortId}_general` : ''))
// // //         );
// // //         setActiveDmUser(null);
// // //         setInspectedPerson(null);
// // //         setChannels([]);
// // //         setChannelsStatus('loading');
// // //         setCohortUsers(cachedRoster ? cachedRoster.members : []);
// // //         setRosterStatus(cachedRoster ? 'ready' : 'loading');
// // //         setRosterPartial(false);
// // //         setCohortStaff(cachedStaff ? cachedStaff.staff : []);
// // //         setStaffLoaded(!!cachedStaff);
// // //         setUnreadStubs([]);
// // //         setBgEnabled(false);
// // //         setLiveMessages([]);
// // //         setOlderMessages([]);
// // //         setFeedStatus('loading');
// // //         setUnreadIds(new Set());
// // //         setInitialUnreadId(null);
// // //         setUnreadAboveCount(0);
// // //         setUnreadBelowCount(0);
// // //         setReplyingTo(null);
// // //         setDmSearch('');
// // //         setDmVisibleCount(DM_PAGE_SIZE);
// // //         initialScrollPendingRef.current = true;
// // //         prevLastIdRef.current = null;
// // //     }, [effectiveCohortId]);

// // //     useEffect(() => { setDmVisibleCount(DM_PAGE_SIZE); }, [dmSearch]);

// // //     useEffect(() => {
// // //         const t = setTimeout(() => setBgEnabled(true), 4000);
// // //         return () => clearTimeout(t);
// // //     }, [effectiveCohortId]);

// // //     useEffect(() => {
// // //         const t = setTimeout(() => {
// // //             const pendingChannel = urlChannelRef.current;
// // //             const pendingDm = urlDmRef.current;
// // //             writeHubUrlParams({
// // //                 cohort: effectiveCohortId,
// // //                 channel: pendingChannel
// // //                     || (!pendingDm && !activeDmUser && activeChannel && !activeChannel.startsWith('dm_') ? activeChannel : ''),
// // //                 dm: pendingDm || (activeDmUser ? activeDmUser.uid : ''),
// // //                 q: dmSearch,
// // //             });
// // //         }, 250);
// // //         return () => clearTimeout(t);
// // //     }, [effectiveCohortId, activeChannel, activeDmUser, dmSearch]);

// // //     const accessibleChannelIdsKey = useMemo(
// // //         () => channels.map(c => c.id).sort().join(','),
// // //         [channels]
// // //     );

// // //     useEffect(() => {
// // //         if (!effectiveCohortId || !bgEnabled || !accessibleChannelIdsKey) {
// // //             setUnreadStubs([]);
// // //             return;
// // //         }
// // //         const channelIds = accessibleChannelIdsKey.split(',').filter(Boolean);
// // //         if (channelIds.length === 0) return;

// // //         let cancelled = false;
// // //         const stubsByChunk = new Map<number, UnreadStub[]>();
// // //         const unsubs: Array<() => void> = [];

// // //         const emitMerged = () => {
// // //             if (cancelled) return;
// // //             const merged: UnreadStub[] = [];
// // //             stubsByChunk.forEach(list => merged.push(...list));
// // //             setUnreadStubs(merged);
// // //         };

// // //         chunk(channelIds, 30).forEach((idsChunk, idx) => {
// // //             const q = query(
// // //                 collection(db, 'community_messages'),
// // //                 where('cohortId', '==', effectiveCohortId),
// // //                 where('channelId', 'in', idsChunk),
// // //                 limit(150)
// // //             );
// // //             const unsub = onSnapshot(q, snap => {
// // //                 stubsByChunk.set(idx, snap.docs.map(d => ({
// // //                     channelId: d.get('channelId') as string,
// // //                     senderId: d.get('senderId') as string,
// // //                     ms: toMs(d.get('createdAt')),
// // //                 })));
// // //                 emitMerged();
// // //             }, err => {
// // //                 console.warn('[CommunityHub] unread chunk skipped:', err?.message);
// // //             });
// // //             unsubs.push(unsub);
// // //         });

// // //         return () => {
// // //             cancelled = true;
// // //             unsubs.forEach(fn => fn());
// // //         };
// // //     }, [effectiveCohortId, bgEnabled, accessibleChannelIdsKey]);

// // //     // Channels
// // //     useEffect(() => {
// // //         if (!effectiveCohortId) return;
// // //         let cancelled = false;
// // //         setChannelsStatus(prev => (channelsRef.current.length > 0 ? prev : 'loading'));

// // //         const watchdog = setTimeout(() => {
// // //             if (!cancelled) setChannelsStatus(prev => (prev === 'loading' ? 'timeout' : prev));
// // //         }, LOAD_TIMEOUT_MS);

// // //         const publicMap = new Map<string, Channel>();
// // //         const memberMap = new Map<string, Channel>();
// // //         let publicLoaded = false;
// // //         let memberLoaded = false;

// // //         const reconcile = () => {
// // //             if (cancelled || !publicLoaded || !memberLoaded) return;
// // //             const merged = new Map<string, Channel>([...publicMap, ...memberMap]);
// // //             const accessible = Array.from(merged.values()).filter(c =>
// // //                 c.isDirect
// // //                     ? !!c.members?.includes(user.uid)
// // //                     : (!c.isPrivate || !!c.members?.includes(user.uid) || isStaff)
// // //             );

// // //             if (!accessible.some(c => c.name === 'general')) {
// // //                 setDoc(doc(db, 'community_channels', `${effectiveCohortId}_general`), {
// // //                     cohortId: effectiveCohortId, name: 'general', isPrivate: false, isDirect: false, members: [], createdBy: 'system', createdAt: serverTimestamp()
// // //                 }, { merge: true }).catch(() => { });

// // //                 accessible.unshift({
// // //                     id: `${effectiveCohortId}_general`,
// // //                     name: 'general',
// // //                     isPrivate: false,
// // //                     isDirect: false,
// // //                     members: [],
// // //                     createdBy: 'system',
// // //                 });
// // //             }

// // //             clearTimeout(watchdog);
// // //             accessible.sort((a, b) => collator.compare(a.name, b.name));
// // //             setChannels(accessible);
// // //             setChannelsStatus('ready');

// // //             const current = activeChannelRef.current;
// // //             if (!accessible.some(c => c.id === current) && !current.startsWith('dm_') && !urlDmRef.current) {
// // //                 const general = accessible.find(c => c.name === 'general');
// // //                 setActiveChannel(general ? general.id : (accessible[0]?.id || ''));
// // //             }
// // //             urlChannelRef.current = '';
// // //         };

// // //         const onErr = (err: any) => {
// // //             if (cancelled) return;
// // //             clearTimeout(watchdog);
// // //             console.error('[CommunityHub] channels failed:', err?.message);
// // //             setChannelsStatus('error');
// // //         };

// // //         // 1. Public channels (or all non-DM channels for staff)
// // //         const unsubPublic = onSnapshot(
// // //             query(
// // //                 collection(db, 'community_channels'),
// // //                 where('cohortId', '==', effectiveCohortId),
// // //                 where('isPrivate', '==', false)
// // //             ),
// // //             snap => {
// // //                 publicMap.clear();
// // //                 snap.docs.forEach(d => publicMap.set(d.id, { id: d.id, ...d.data() } as Channel));
// // //                 publicLoaded = true;
// // //                 reconcile();
// // //             },
// // //             onErr
// // //         );

// // //         // 2. Private channels & DMs where current user is a member
// // //         const unsubMember = onSnapshot(
// // //             query(
// // //                 collection(db, 'community_channels'),
// // //                 where('cohortId', '==', effectiveCohortId),
// // //                 where('members', 'array-contains', user.uid)
// // //             ),
// // //             snap => {
// // //                 memberMap.clear();
// // //                 snap.docs.forEach(d => memberMap.set(d.id, { id: d.id, ...d.data() } as Channel));
// // //                 memberLoaded = true;
// // //                 reconcile();
// // //             },
// // //             onErr
// // //         );

// // //         return () => {
// // //             cancelled = true;
// // //             clearTimeout(watchdog);
// // //             unsubPublic();
// // //             unsubMember();
// // //         };
// // //     }, [effectiveCohortId, user.uid, isStaff, channelsRetryNonce]);

// // //     // Cohort staff
// // //     useEffect(() => {
// // //         if (!effectiveCohortId) return;
// // //         const cached = staffCache.get(effectiveCohortId);
// // //         if (cached && Date.now() - cached.at < ROSTER_TTL_MS) return;
// // //         let cancelled = false;
// // //         loadStaff(effectiveCohortId)
// // //             .then(staff => {
// // //                 if (cancelled) return;
// // //                 staffCache.set(effectiveCohortId, { staff, at: Date.now() });
// // //                 setCohortStaff(staff);
// // //             })
// // //             .catch(err => console.warn('[CommunityHub] staff fetch failed:', err?.message))
// // //             .finally(() => { if (!cancelled) setStaffLoaded(true); });
// // //         return () => { cancelled = true; };
// // //     }, [effectiveCohortId]);

// // //     // Active channel messages (live tail + cursor setup for older pages)
// // //     useEffect(() => {
// // //         if (!effectiveCohortId || !activeChannel) {
// // //             setLiveMessages([]);
// // //             setOlderMessages([]);
// // //             setHasMoreHistory(false);
// // //             oldestCursorRef.current = null;
// // //             setUnreadIds(new Set());
// // //             setInitialUnreadId(null);
// // //             return;
// // //         }
// // //         let cancelled = false;
// // //         setFeedStatus('loading');
// // //         setLiveMessages([]);
// // //         setOlderMessages([]);
// // //         setHasMoreHistory(false);
// // //         oldestCursorRef.current = null;
// // //         loadingOlderLockRef.current = false;
// // //         scrollRestoreRef.current = null;
// // //         setUnreadIds(new Set());
// // //         setInitialUnreadId(null);
// // //         setUnreadAboveCount(0);
// // //         setUnreadBelowCount(0);
// // //         initialScrollPendingRef.current = true;
// // //         prevLastIdRef.current = null;
// // //         nearBottomRef.current = true;
// // //         setShowJump(false);

// // //         const watchdog = setTimeout(() => {
// // //             if (!cancelled) setFeedStatus(prev => (prev === 'loading' ? 'timeout' : prev));
// // //         }, LOAD_TIMEOUT_MS);

// // //         const q = query(
// // //             collection(db, 'community_messages'),
// // //             where('cohortId', '==', effectiveCohortId),
// // //             where('channelId', '==', activeChannel),
// // //             orderBy('createdAt', 'desc'),
// // //             limit(PAGE_SIZE)
// // //         );

// // //         let firstSnapshot = true;
// // //         const unsub = onSnapshot(q, snapshot => {
// // //             if (cancelled) return;
// // //             clearTimeout(watchdog);
// // //             const lastRead = getLastReadTimestamp(activeChannel);
// // //             const docs = snapshot.docs;
// // //             const chronological = (docs.map(d => ({ id: d.id, ...d.data() })) as ChatMessage[]).reverse();

// // //             // Set initial pagination cursor from the oldest doc in the first snapshot
// // //             if (firstSnapshot) {
// // //                 oldestCursorRef.current = docs.length > 0 ? docs[docs.length - 1] : null;
// // //                 setHasMoreHistory(docs.length === PAGE_SIZE);
// // //             }

// // //             const unread = new Set<string>();
// // //             let firstUnread: string | null = null;
// // //             chronological.forEach(m => {
// // //                 if (m.senderId !== user.uid && getMsgTimeMs(m) > lastRead) {
// // //                     unread.add(m.id);
// // //                     if (!firstUnread) firstUnread = m.id;
// // //                 }
// // //             });

// // //             setLiveMessages(chronological);
// // //             setUnreadIds(unread);
// // //             if (firstSnapshot) setInitialUnreadId(firstUnread);
// // //             setFeedStatus('ready');
// // //             if (firstSnapshot) { setBgEnabled(true); firstSnapshot = false; }
// // //         }, err => {
// // //             if (cancelled) return;
// // //             clearTimeout(watchdog);
// // //             console.error('[CommunityHub] messages failed:', err?.message);
// // //             setFeedStatus('error');
// // //         });

// // //         return () => { cancelled = true; clearTimeout(watchdog); unsub(); };
// // //         // eslint-disable-next-line react-hooks/exhaustive-deps
// // //     }, [effectiveCohortId, activeChannel, feedRetryNonce]);

// // //     // Fetch next page of older messages using startAfter cursor
// // //     const loadOlderMessages = useCallback(async () => {
// // //         if (
// // //             !effectiveCohortId ||
// // //             !activeChannel ||
// // //             !hasMoreHistory ||
// // //             !oldestCursorRef.current ||
// // //             loadingOlderLockRef.current
// // //         ) return;

// // //         loadingOlderLockRef.current = true;
// // //         setIsLoadingOlder(true);

// // //         try {
// // //             const q = query(
// // //                 collection(db, 'community_messages'),
// // //                 where('cohortId', '==', effectiveCohortId),
// // //                 where('channelId', '==', activeChannel),
// // //                 orderBy('createdAt', 'desc'),
// // //                 startAfter(oldestCursorRef.current),
// // //                 limit(PAGE_SIZE)
// // //             );
// // //             const snap = await getDocs(q);
// // //             const docs = snap.docs;

// // //             if (docs.length > 0) {
// // //                 oldestCursorRef.current = docs[docs.length - 1];
// // //                 const olderBatch = (docs.map(d => ({ id: d.id, ...d.data() })) as ChatMessage[]).reverse();

// // //                 const el = feedContainerRef.current;
// // //                 if (el) {
// // //                     scrollRestoreRef.current = { prevHeight: el.scrollHeight, prevTop: el.scrollTop };
// // //                 }
// // //                 setOlderMessages(prev => [...olderBatch, ...prev]);
// // //             }
// // //             setHasMoreHistory(docs.length === PAGE_SIZE);
// // //         } catch (err) {
// // //             console.error('[CommunityHub] failed to load older messages:', err);
// // //         } finally {
// // //             loadingOlderLockRef.current = false;
// // //             setIsLoadingOlder(false);
// // //         }
// // //     }, [effectiveCohortId, activeChannel, hasMoreHistory]);

// // //     // Restore exact scroll offset after prepending older messages so the view doesn't jump
// // //     useLayoutEffect(() => {
// // //         const pending = scrollRestoreRef.current;
// // //         const el = feedContainerRef.current;
// // //         if (pending && el) {
// // //             const delta = el.scrollHeight - pending.prevHeight;
// // //             el.scrollTop = pending.prevTop + delta;
// // //             scrollRestoreRef.current = null;
// // //         }
// // //     }, [olderMessages]);

// // //     useLayoutEffect(() => {
// // //         if (feedStatus !== 'ready') return;
// // //         const last = messages[messages.length - 1];
// // //         if (initialScrollPendingRef.current) {
// // //             scrollToBottom(false);
// // //             initialScrollPendingRef.current = false;
// // //         } else if (last && last.id !== prevLastIdRef.current && (nearBottomRef.current || last.senderId === user.uid)) {
// // //             scrollToBottom(true);
// // //         }
// // //         prevLastIdRef.current = last?.id ?? null;
// // //     }, [messages, feedStatus, scrollToBottom, user.uid]);

// // //     // Roster — two phases so a slow profile lookup can never block the screen:
// // //     //   1) enrollments → members usable immediately (cached / stored names or pseudonyms; never IDs)
// // //     //   2) profile + idNumber enrichment in the background (names, avatars, bios)
// // //     useEffect(() => {
// // //         if (!effectiveCohortId) return;
// // //         let cancelled = false;
// // //         const cached = rosterCache.get(effectiveCohortId);
// // //         const fresh = !!cached && Date.now() - cached.at < ROSTER_TTL_MS;
// // //         if (fresh && rosterRetryNonce === 0) { rosterLoadedAtRef.current = cached!.at; return; }
// // //         if (!cached) setRosterStatus('loading');

// // //         (async () => {
// // //             let draft: RosterDraft;
// // //             try {
// // //                 draft = await timed('roster:enrollments', fetchEnrollmentDraft(effectiveCohortId, user.uid), ENROLLMENT_TIMEOUT_MS);
// // //             } catch (err: any) {
// // //                 if (!cancelled && !cached) setRosterStatus(err?.message === 'TIMEOUT' ? 'timeout' : 'error');
// // //                 return;
// // //             }
// // //             if (cancelled) return;

// // //             if (!cached) {
// // //                 setCohortUsers(draftToPeople(draft));
// // //                 setRosterStatus('ready');
// // //             }

// // //             try {
// // //                 const full = await timed('roster:profiles', enrichDraft(draft, user.uid), ENRICH_TIMEOUT_MS);
// // //                 if (cancelled) return;
// // //                 const at = Date.now();
// // //                 rosterCache.set(effectiveCohortId, { members: full, at });
// // //                 rosterLoadedAtRef.current = at;
// // //                 setCohortUsers(full);
// // //                 setRosterStatus('ready');
// // //                 setRosterPartial(false);
// // //             } catch {
// // //                 if (!cancelled) setRosterPartial(true); // list is usable; names/avatars still loading
// // //             }
// // //         })();

// // //         return () => { cancelled = true; };
// // //     }, [effectiveCohortId, user.uid, rosterRetryNonce]);

// // //     useEffect(() => {
// // //         const onVis = () => {
// // //             if (document.visibilityState === 'visible' && rosterLoadedAtRef.current && Date.now() - rosterLoadedAtRef.current > ROSTER_TTL_MS) {
// // //                 setRosterRetryNonce(n => n + 1);
// // //             }
// // //         };
// // //         document.addEventListener('visibilitychange', onVis);
// // //         return () => document.removeEventListener('visibilitychange', onVis);
// // //     }, []);

// // //     const openDirectMessage = useCallback((target: Person) => {
// // //         urlChannelRef.current = '';
// // //         const dmId = getDmChannelId(target.uid);
// // //         if (!dmCreatedRef.current.has(dmId) && !channelsRef.current.some(c => c.id === dmId)) {
// // //             dmCreatedRef.current.add(dmId);
// // //             setDoc(doc(db, 'community_channels', dmId), {
// // //                 cohortId: effectiveCohortId, name: target.fullName, isPrivate: true, isDirect: true,
// // //                 members: [user.uid, target.uid], createdBy: user.uid, createdAt: serverTimestamp()
// // //             }, { merge: true }).catch(err => {
// // //                 dmCreatedRef.current.delete(dmId);
// // //                 console.error('[CommunityHub] failed to establish DM channel:', err);
// // //             });
// // //         }
// // //         setActiveDmUser(target);
// // //         setActiveChannel(dmId);
// // //         setInspectedPerson(target);
// // //         setReplyingTo(null);
// // //     }, [effectiveCohortId, user.uid, getDmChannelId]);

// // //     useEffect(() => {
// // //         const wantUid = urlDmRef.current;
// // //         if (!wantUid || rosterStatus === 'loading' || !staffLoaded) return;
// // //         urlDmRef.current = '';
// // //         const person = rosterStatus === 'ready' ? [...cohortStaff, ...cohortUsers].find(p => p.uid === wantUid) : undefined;
// // //         if (person) {
// // //             openDirectMessage(person);
// // //         } else {
// // //             writeHubUrlParams({ dm: '' });
// // //             setActiveChannel(urlChannelRef.current || `${effectiveCohortId}_general`);
// // //         }
// // //     }, [rosterStatus, staffLoaded, cohortUsers, cohortStaff, openDirectMessage, effectiveCohortId]);

// // //     useEffect(() => {
// // //         const container = feedContainerRef.current;
// // //         if (!container || !activeChannel || messages.length === 0) return;
// // //         const observer = new IntersectionObserver(entries => {
// // //             const batch: string[] = [];
// // //             entries.forEach(e => {
// // //                 if (e.isIntersecting) {
// // //                     const id = e.target.getAttribute('data-msg-id');
// // //                     if (id) batch.push(id);
// // //                 }
// // //             });
// // //             if (batch.length > 0) {
// // //                 setUnreadIds(prev => {
// // //                     const next = new Set(prev);
// // //                     let changed = false;
// // //                     batch.forEach(id => { if (next.delete(id)) changed = true; });
// // //                     return changed ? next : prev;
// // //                 });
// // //                 setLastReadTimestamp(activeChannel, Date.now());
// // //             }
// // //         }, { root: container, threshold: 0.1 });
// // //         messageElementsRef.current.forEach(el => observer.observe(el));
// // //         return () => observer.disconnect();
// // //     }, [messages, activeChannel, setLastReadTimestamp]);

// // //     const updateUnreadScrollPositions = useCallback(() => {
// // //         const container = feedContainerRef.current;
// // //         if (!container || unreadIds.size === 0) {
// // //             setUnreadAboveCount(0);
// // //             setUnreadBelowCount(0);
// // //             return;
// // //         }
// // //         const rect = container.getBoundingClientRect();
// // //         let above = 0, below = 0;
// // //         unreadIds.forEach(id => {
// // //             const el = messageElementsRef.current.get(id);
// // //             if (!el) return;
// // //             const r = el.getBoundingClientRect();
// // //             if (r.bottom < rect.top + 10) above++;
// // //             else if (r.top > rect.bottom - 10) below++;
// // //         });
// // //         setUnreadAboveCount(above);
// // //         setUnreadBelowCount(below);
// // //     }, [unreadIds]);

// // //     useEffect(() => { updateUnreadScrollPositions(); }, [unreadIds, messages, updateUnreadScrollPositions]);

// // //     const handleFeedScroll = useCallback(() => {
// // //         const el = feedContainerRef.current;
// // //         if (el) {
// // //             const near = el.scrollHeight - el.scrollTop - el.clientHeight < 120;
// // //             nearBottomRef.current = near;
// // //             setShowJump(prev => (prev === !near ? prev : !near));

// // //             if (el.scrollTop < 80 && hasMoreHistory && !loadingOlderLockRef.current) {
// // //                 loadOlderMessages();
// // //             }
// // //         }
// // //         if (scrollRafRef.current != null) return;
// // //         scrollRafRef.current = requestAnimationFrame(() => {
// // //             scrollRafRef.current = null;
// // //             updateUnreadScrollPositions();
// // //         });
// // //     }, [updateUnreadScrollPositions, hasMoreHistory, loadOlderMessages]);

// // //     useEffect(() => () => {
// // //         if (scrollRafRef.current != null) cancelAnimationFrame(scrollRafRef.current);
// // //         messageElementsRef.current.clear();
// // //     }, []);

// // //     /* ============================================================
// // //        STABLE CALLBACKS
// // //        ============================================================ */

// // //     const registerEl = useCallback((id: string, el: HTMLDivElement | null) => {
// // //         if (el) messageElementsRef.current.set(id, el);
// // //         else messageElementsRef.current.delete(id);
// // //     }, []);

// // //     const toggleReaction = useCallback(async (messageId: string, emoji: string, hasReacted: boolean) => {
// // //         try {
// // //             await updateDoc(doc(db, 'community_messages', messageId), {
// // //                 [`reactions.${emoji}`]: hasReacted ? arrayRemove(user.uid) : arrayUnion(user.uid)
// // //             });
// // //         } catch (err) {
// // //             console.error('[CommunityHub] failed to toggle reaction:', err);
// // //         }
// // //     }, [user.uid]);

// // //     const handleReply = useCallback((msg: ChatMessage) => {
// // //         setReplyingTo(msg);
// // //         editorRef.current?.focus();
// // //     }, []);
// // //     const handleForward = useCallback((msg: ChatMessage) => setForwardingMsg(msg), []);
// // //     const handleDeleteMessage = useCallback(async (messageId: string) => {
// // //         try { await deleteDoc(doc(db, 'community_messages', messageId)); }
// // //         catch (err) { console.error('[CommunityHub] failed to delete message:', err); }
// // //     }, []);
// // //     const handlePreview = useCallback((att: AttachmentItem) => setPreviewFile(att), []);
// // //     const handleOpenCode = useCallback((code: string, language: string, lineCount: number) => {
// // //         setActiveCodeModal({ code, language, lineCount });
// // //     }, []);
// // //     const closeCodeModal = useCallback(() => setActiveCodeModal(null), []);
// // //     const closePreview = useCallback(() => setPreviewFile(null), []);

// // //     const handleInspectProfileByUid = useCallback((uid: string, fallbackName: string, fallbackRole: string) => {
// // //         const existing = personByUid.get(uid);
// // //         if (existing) {
// // //             setInspectedPerson({ ...existing, cohortName: activeCohortName });
// // //             return;
// // //         }
// // //         setInspectedPerson({
// // //             uid,
// // //             fullName: safeName(fallbackName, uid),
// // //             role: fallbackRole || 'learner',
// // //             cohortName: activeCohortName,
// // //         });
// // //         getProfiles([uid]).then(map => {
// // //             const prof = map.get(uid);
// // //             if (prof) {
// // //                 setInspectedPerson(prev => (prev && prev.uid === uid ? {
// // //                     ...prev,
// // //                     fullName: safeName(prof.name || prev.fullName, uid),
// // //                     role: prof.role || prev.role,
// // //                     photoURL: prof.photoURL,
// // //                     bio: prof.bio,
// // //                     email: prof.email,
// // //                 } : prev));
// // //             }
// // //         }).catch(() => { });
// // //     }, [personByUid, activeCohortName]);

// // //     const handleInspectPerson = useCallback((p: Person) => {
// // //         setInspectedPerson({ ...p, cohortName: activeCohortName });
// // //     }, [activeCohortName]);

// // //     const handleCohortSelect = useCallback((next: string) => {
// // //         if (!next || next === effectiveCohortId) return;
// // //         urlCohortRef.current = '';
// // //         setLocalCohortId(next);
// // //         urlChannelRef.current = '';
// // //         urlDmRef.current = '';
// // //         try { onCohortChange?.(next); } catch (err) { console.error('[CommunityHub] onCohortChange threw:', err); }
// // //     }, [effectiveCohortId, onCohortChange]);

// // //     /* ============================================================
// // //        ACTIONS
// // //        ============================================================ */

// // //     const scrollToFirstUnread = () => {
// // //         const target = initialUnreadId || Array.from(unreadIds)[0];
// // //         if (target) messageElementsRef.current.get(target)?.scrollIntoView({ behavior: 'smooth', block: 'center' });
// // //     };

// // //     const openChannel = (id: string) => {
// // //         urlDmRef.current = '';
// // //         setActiveDmUser(null);
// // //         setActiveChannel(id);
// // //         setReplyingTo(null);
// // //     };

// // //     const executeForward = async (destinationChannelId: string) => {
// // //         if (!forwardingMsg) return;
// // //         try {
// // //             await addDoc(collection(db, 'community_messages'), {
// // //                 cohortId: effectiveCohortId,
// // //                 channelId: destinationChannelId,
// // //                 text: forwardingMsg.text,
// // //                 senderId: user.uid,
// // //                 senderName: myName,
// // //                 senderRole: user.role || 'learner',
// // //                 createdAt: serverTimestamp(),
// // //                 attachments: forwardingMsg.attachments || [],
// // //                 mentions: [],
// // //                 forwardedFrom: {
// // //                     channelName: activeDmUser ? 'a direct message' : (activeChannelData?.name || 'chat'),
// // //                     originalSender: safeName(forwardingMsg.senderName, forwardingMsg.senderId)
// // //                 }
// // //             });
// // //         } catch (err) {
// // //             console.error('[CommunityHub] failed to forward message:', err);
// // //         } finally {
// // //             setForwardingMsg(null);
// // //         }
// // //     };

// // //     const toggleMember = async (memberId: string, isCurrentlyMember: boolean) => {
// // //         if (!activeChannel) return;
// // //         setUpdatingMemberId(memberId);
// // //         try {
// // //             await updateDoc(doc(db, 'community_channels', activeChannel), {
// // //                 members: isCurrentlyMember ? arrayRemove(memberId) : arrayUnion(memberId)
// // //             });
// // //         } catch (err) {
// // //             console.error('[CommunityHub] failed to update members:', err);
// // //         } finally {
// // //             setUpdatingMemberId(null);
// // //         }
// // //     };

// // //     const handleFileSelect = (e: React.ChangeEvent<HTMLInputElement>) => {
// // //         const file = e.target.files?.[0];
// // //         setAttachmentError(null);
// // //         if (!file) return;
// // //         const ext = (file.name.split('.').pop() || '').toLowerCase();
// // //         if (BLOCKED_EXTENSIONS.has(ext)) {
// // //             setAttachmentError(`.${ext} files can’t be shared here.`);
// // //             if (fileInputRef.current) fileInputRef.current.value = '';
// // //             return;
// // //         }
// // //         if (file.size > MAX_ATTACHMENT_SIZE_BYTES) {
// // //             setAttachmentError(`File size exceeds 10MB limit (${formatBytes(file.size)})`);
// // //             if (fileInputRef.current) fileInputRef.current.value = '';
// // //             return;
// // //         }
// // //         setStagedAttachment(file);
// // //     };

// // //     /* ── WYSIWYG composer ── */
// // //     const isSelectionInTag = (tagName: string): boolean => {
// // //         const sel = window.getSelection();
// // //         if (!sel || sel.rangeCount === 0) return false;
// // //         let node: Node | null = sel.anchorNode;
// // //         while (node && node !== editorRef.current) {
// // //             if (node.nodeType === Node.ELEMENT_NODE && (node as HTMLElement).tagName.toLowerCase() === tagName) return true;
// // //             node = node.parentNode;
// // //         }
// // //         return false;
// // //     };

// // //     const updateActiveFormats = useCallback(() => {
// // //         const next = {
// // //             bold: document.queryCommandState('bold'),
// // //             italic: document.queryCommandState('italic'),
// // //             strike: document.queryCommandState('strikeThrough'),
// // //             ul: document.queryCommandState('insertUnorderedList'),
// // //             ol: document.queryCommandState('insertOrderedList'),
// // //             quote: isSelectionInTag('blockquote'),
// // //             code: isSelectionInTag('code'),
// // //             codeBlock: isSelectionInTag('pre'),
// // //         };
// // //         setActiveFormats(prev =>
// // //             prev.bold === next.bold && prev.italic === next.italic && prev.strike === next.strike &&
// // //                 prev.ul === next.ul && prev.ol === next.ol && prev.quote === next.quote &&
// // //                 prev.code === next.code && prev.codeBlock === next.codeBlock
// // //                 ? prev : next
// // //         );
// // //     }, []);

// // //     const draftUrlTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
// // //     useEffect(() => () => { if (draftUrlTimerRef.current) clearTimeout(draftUrlTimerRef.current); }, []);

// // //     const syncEditorState = useCallback(() => {
// // //         const el = editorRef.current;
// // //         if (!el) return;
// // //         if (el.innerHTML === '<br>') el.innerHTML = '';
// // //         const rawText = el.textContent || '';
// // //         setHasDraft(!!rawText.trim());
// // //         updateActiveFormats();

// // //         if (draftUrlTimerRef.current) clearTimeout(draftUrlTimerRef.current);
// // //         draftUrlTimerRef.current = setTimeout(() => {
// // //             const md = editorRef.current ? htmlToMarkdown(editorRef.current) : rawText;
// // //             const found = extractUrls(md).find(u => !dismissedPreviewUrls.has(u)) || null;
// // //             setDraftPreviewUrl(found);
// // //         }, 350);

// // //         const sel = window.getSelection();
// // //         if (sel && sel.rangeCount > 0 && sel.isCollapsed) {
// // //             const range = sel.getRangeAt(0);
// // //             if (range.startContainer.nodeType === Node.TEXT_NODE) {
// // //                 const textNode = range.startContainer as Text;
// // //                 const beforeCaret = (textNode.textContent || '').slice(0, range.startOffset);
// // //                 const match = beforeCaret.match(/@([a-zA-Z0-9_\s]*)$/);
// // //                 if (match) {
// // //                     setMentionSearch(match[1]);
// // //                     mentionRangeRef.current = { node: textNode, start: range.startOffset - match[0].length, end: range.startOffset };
// // //                     setMentionSelectedIdx(0);
// // //                     return;
// // //                 }
// // //             }
// // //         }
// // //         setMentionSearch(null);
// // //         mentionRangeRef.current = null;
// // //     }, [updateActiveFormats]);

// // //     const unwrapPre = (preEl: HTMLElement) => {
// // //         const parent = preEl.parentNode;
// // //         if (!parent) return;
// // //         const text = (preEl.innerText || preEl.textContent || '').replace(/\u00A0/g, ' ').replace(/\n+$/, '');
// // //         const lines = text.length ? text.split('\n') : [''];
// // //         const frag = document.createDocumentFragment();
// // //         const inserted: HTMLElement[] = [];
// // //         lines.forEach(line => {
// // //             const d = document.createElement('div');
// // //             if (line) d.textContent = line;
// // //             else d.appendChild(document.createElement('br'));
// // //             frag.appendChild(d);
// // //             inserted.push(d);
// // //         });
// // //         parent.replaceChild(frag, preEl);
// // //         const sel = window.getSelection();
// // //         if (sel && inserted.length) {
// // //             const r = document.createRange();
// // //             r.setStartBefore(inserted[0]);
// // //             r.setEndAfter(inserted[inserted.length - 1]);
// // //             sel.removeAllRanges();
// // //             sel.addRange(r);
// // //         }
// // //     };

// // //     const applyFormatting = (format: 'bold' | 'italic' | 'strike' | 'ul' | 'ol' | 'quote' | 'link' | 'clear' | 'code') => {
// // //         const el = editorRef.current;
// // //         if (!el || !feedReady) return;
// // //         el.focus();

// // //         if (format === 'bold' || format === 'italic') {
// // //             document.execCommand(format, false);
// // //             syncEditorState();
// // //             return;
// // //         }
// // //         if (format === 'strike') { document.execCommand('strikeThrough', false); syncEditorState(); return; }
// // //         if (format === 'ul') { document.execCommand('insertUnorderedList', false); syncEditorState(); return; }
// // //         if (format === 'ol') { document.execCommand('insertOrderedList', false); syncEditorState(); return; }
// // //         if (format === 'quote') {
// // //             document.execCommand('formatBlock', false, isSelectionInTag('blockquote') ? 'div' : 'blockquote');
// // //             syncEditorState();
// // //             return;
// // //         }
// // //         if (format === 'link') {
// // //             const url = window.prompt('Enter link URL (https://...):', 'https://');
// // //             if (url && isSafeHttpUrl(url.trim())) {
// // //                 const sel = window.getSelection();
// // //                 if (sel && sel.isCollapsed) {
// // //                     document.execCommand('insertHTML', false, `<a href="${url.trim()}">${url.trim()}</a>`);
// // //                 } else {
// // //                     document.execCommand('createLink', false, url.trim());
// // //                 }
// // //                 syncEditorState();
// // //             }
// // //             return;
// // //         }
// // //         if (format === 'clear') {
// // //             document.execCommand('removeFormat', false);
// // //             document.execCommand('formatBlock', false, 'div');
// // //             syncEditorState();
// // //             return;
// // //         }

// // //         const sel = window.getSelection();
// // //         if (!sel || sel.rangeCount === 0) return;
// // //         const range = sel.getRangeAt(0);

// // //         let blockAncestor: Node | null = range.commonAncestorContainer;
// // //         while (blockAncestor && blockAncestor !== el) {
// // //             if (blockAncestor.nodeType === Node.ELEMENT_NODE && (blockAncestor as HTMLElement).tagName.toLowerCase() === 'pre') {
// // //                 unwrapPre(blockAncestor as HTMLElement);
// // //                 syncEditorState();
// // //                 return;
// // //             }
// // //             blockAncestor = blockAncestor.parentNode;
// // //         }

// // //         if (range.toString().includes('\n')) {
// // //             const preEl = document.createElement('pre');
// // //             preEl.appendChild(range.extractContents());
// // //             range.insertNode(preEl);
// // //             const raw = (preEl.innerText || preEl.textContent || '').replace(/\u00A0/g, ' ');
// // //             preEl.textContent = raw.replace(/\n+$/, '') || 'code';
// // //             const newRange = document.createRange();
// // //             newRange.selectNodeContents(preEl);
// // //             sel.removeAllRanges();
// // //             sel.addRange(newRange);
// // //             syncEditorState();
// // //             return;
// // //         }

// // //         let ancestor: Node | null = range.commonAncestorContainer;
// // //         while (ancestor && ancestor !== el) {
// // //             if (ancestor.nodeType === Node.ELEMENT_NODE && (ancestor as HTMLElement).tagName.toLowerCase() === 'code') {
// // //                 const parent = ancestor.parentNode;
// // //                 if (parent) {
// // //                     const textNode = document.createTextNode(ancestor.textContent || '');
// // //                     parent.replaceChild(textNode, ancestor);
// // //                     const newRange = document.createRange();
// // //                     newRange.selectNodeContents(textNode);
// // //                     sel.removeAllRanges();
// // //                     sel.addRange(newRange);
// // //                 }
// // //                 syncEditorState();
// // //                 return;
// // //             }
// // //             ancestor = ancestor.parentNode;
// // //         }

// // //         const codeEl = document.createElement('code');
// // //         const selectedText = range.toString();
// // //         codeEl.textContent = selectedText || 'code';
// // //         range.deleteContents();
// // //         range.insertNode(codeEl);

// // //         const newRange = document.createRange();
// // //         if (selectedText) { newRange.setStartAfter(codeEl); newRange.collapse(true); }
// // //         else newRange.selectNodeContents(codeEl);
// // //         sel.removeAllRanges();
// // //         sel.addRange(newRange);
// // //         syncEditorState();
// // //     };

// // //     const insertMention = (person: { uid: string; fullName: string }) => {
// // //         const info = mentionRangeRef.current;
// // //         if (!info) return;
// // //         const range = document.createRange();
// // //         range.setStart(info.node, info.start);
// // //         range.setEnd(info.node, info.end);
// // //         range.deleteContents();

// // //         const mentionNode = document.createTextNode(`@${person.fullName} `);
// // //         range.insertNode(mentionNode);

// // //         const sel = window.getSelection();
// // //         if (sel) {
// // //             const after = document.createRange();
// // //             after.setStartAfter(mentionNode);
// // //             after.collapse(true);
// // //             sel.removeAllRanges();
// // //             sel.addRange(after);
// // //         }

// // //         setMentionSearch(null);
// // //         mentionRangeRef.current = null;
// // //         editorRef.current?.focus();
// // //         syncEditorState();
// // //     };

// // //     const handleEditorPaste = (e: React.ClipboardEvent<HTMLDivElement>) => {
// // //         e.preventDefault();
// // //         const text = e.clipboardData.getData('text/plain');
// // //         document.execCommand('insertText', false, text);
// // //         syncEditorState();
// // //     };

// // //     const handleSendMessage = async (e?: React.FormEvent) => {
// // //         e?.preventDefault();
// // //         const text = editorRef.current ? htmlToMarkdown(editorRef.current).trim() : '';
// // //         if ((!text && !stagedAttachment) || !effectiveCohortId || !user.uid || !activeChannel || isSending) return;

// // //         if (text.length > MAX_MESSAGE_LENGTH) {
// // //             setAttachmentError(`Message is too long (${text.length}/${MAX_MESSAGE_LENGTH} characters).`);
// // //             return;
// // //         }
// // //         const now = Date.now();
// // //         if (now - lastSendAtRef.current < MIN_SEND_INTERVAL_MS) return;
// // //         lastSendAtRef.current = now;

// // //         setAttachmentError(null);
// // //         setIsSending(true);
// // //         try {
// // //             const uploaded: AttachmentItem[] = [];
// // //             if (stagedAttachment) {
// // //                 setIsUploadingAttachment(true);
// // //                 const fileRef = ref(storage, `community_attachments/${effectiveCohortId}/${activeChannel}/${Date.now()}_${sanitizeFileName(stagedAttachment.name)}`);
// // //                 const task = uploadBytesResumable(fileRef, stagedAttachment);
// // //                 const url = await new Promise<string>((resolve, reject) => {
// // //                     task.on('state_changed',
// // //                         snap => setUploadProgress(Math.round((snap.bytesTransferred / snap.totalBytes) * 100)),
// // //                         err => reject(err),
// // //                         async () => resolve(await getDownloadURL(task.snapshot.ref))
// // //                     );
// // //                 });
// // //                 uploaded.push({ name: stagedAttachment.name, url, size: stagedAttachment.size, type: stagedAttachment.type });
// // //             }

// // //             const mentions = allMentionableUsers.filter(u => text.includes(`@${u.fullName}`)).map(u => u.uid);

// // //             await addDoc(collection(db, 'community_messages'), {
// // //                 cohortId: effectiveCohortId,
// // //                 channelId: activeChannel,
// // //                 text,
// // //                 senderId: user.uid,
// // //                 senderName: myName,
// // //                 senderRole: user.role || 'learner',
// // //                 createdAt: serverTimestamp(),
// // //                 attachments: uploaded,
// // //                 mentions,
// // //                 replyTo: replyingTo ? {
// // //                     id: replyingTo.id,
// // //                     senderName: safeName(replyingTo.senderName, replyingTo.senderId),
// // //                     text: redactDigits(replyingTo.text).slice(0, 100)
// // //                 } : null
// // //             });

// // //             if (editorRef.current) editorRef.current.innerHTML = '';
// // //             setHasDraft(false);
// // //             setDraftPreviewUrl(null);
// // //             setDismissedPreviewUrls(new Set());
// // //             setActiveFormats({ bold: false, italic: false, strike: false, ul: false, ol: false, quote: false, code: false, codeBlock: false });
// // //             setReplyingTo(null);
// // //             setStagedAttachment(null);
// // //             setUploadProgress(0);
// // //             if (fileInputRef.current) fileInputRef.current.value = '';

// // //             const unique = Array.from(new Set(mentions)).filter(uid => uid !== user.uid);
// // //             if (unique.length > 0) {
// // //                 const label = activeDmUser ? 'a direct message' : `#${activeChannelData?.name || 'channel'}`;
// // //                 const snippet = redactDigits(text);
// // //                 Promise.all(unique.map(uid =>
// // //                     addDoc(collection(db, 'notifications'), {
// // //                         userId: uid,
// // //                         recipientId: uid,
// // //                         title: `${myName} mentioned you`,
// // //                         message: `${myName} mentioned you in ${label}: "${snippet.slice(0, 90)}${snippet.length > 90 ? '...' : ''}"`,
// // //                         type: 'community_mention',
// // //                         channelId: activeChannel,
// // //                         cohortId: effectiveCohortId,
// // //                         read: false,
// // //                         senderId: user.uid,
// // //                         senderName: myName,
// // //                         createdAt: serverTimestamp()
// // //                     })
// // //                 )).catch(err => console.warn('[CommunityHub] mention notification failed:', err?.message));
// // //             }
// // //         } catch (err) {
// // //             console.error('[CommunityHub] send failed:', err);
// // //             setAttachmentError('Message failed to send. Please try again.');
// // //         } finally {
// // //             setIsUploadingAttachment(false);
// // //             setIsSending(false);
// // //         }
// // //     };

// // //     const handleEditorKeyDown = (e: React.KeyboardEvent<HTMLDivElement>) => {
// // //         if (mentionSearch !== null && filteredMentionUsers.length > 0) {
// // //             if (e.key === 'ArrowDown') { e.preventDefault(); setMentionSelectedIdx(p => (p + 1) % filteredMentionUsers.length); return; }
// // //             if (e.key === 'ArrowUp') { e.preventDefault(); setMentionSelectedIdx(p => (p - 1 + filteredMentionUsers.length) % filteredMentionUsers.length); return; }
// // //             if (e.key === 'Enter' || e.key === 'Tab') { e.preventDefault(); insertMention(filteredMentionUsers[mentionSelectedIdx]); return; }
// // //             if (e.key === 'Escape') { e.preventDefault(); setMentionSearch(null); return; }
// // //         }
// // //         if ((e.ctrlKey || e.metaKey) && !e.shiftKey && !e.altKey) {
// // //             const k = e.key.toLowerCase();
// // //             if (k === 'b') { e.preventDefault(); applyFormatting('bold'); return; }
// // //             if (k === 'i') { e.preventDefault(); applyFormatting('italic'); return; }
// // //             if (k === 'e') { e.preventDefault(); applyFormatting('code'); return; }
// // //         }
// // //         if (e.key === 'Enter' && !e.shiftKey && isSelectionInTag('pre')) {
// // //             e.preventDefault();
// // //             if (!document.execCommand('insertLineBreak')) document.execCommand('insertHTML', false, '<br>');
// // //             syncEditorState();
// // //             return;
// // //         }
// // //         if (e.key === 'Enter' && !e.shiftKey && (isSelectionInTag('li') || isSelectionInTag('blockquote'))) {
// // //             setTimeout(syncEditorState, 0);
// // //             return;
// // //         }
// // //         if (e.key === 'Enter' && !e.shiftKey) {
// // //             e.preventDefault();
// // //             handleSendMessage();
// // //         }
// // //     };

// // //     const handleCreateChannel = async (e: React.FormEvent) => {
// // //         e.preventDefault();
// // //         const name = newChannelName.trim().toLowerCase().replace(/[^a-z0-9\s-]/g, '').replace(/\s+/g, '-');
// // //         if (!name || !effectiveCohortId) return;
// // //         setIsCreatingChannel(true);
// // //         try {
// // //             const docRef = await addDoc(collection(db, 'community_channels'), {
// // //                 cohortId: effectiveCohortId,
// // //                 name,
// // //                 isPrivate: isNewChannelPrivate,
// // //                 isDirect: false,
// // //                 members: isNewChannelPrivate ? Array.from(new Set([user.uid, ...selectedMembers])) : [],
// // //                 createdBy: user.uid,
// // //                 createdAt: serverTimestamp()
// // //             });
// // //             setShowCreateModal(false);
// // //             setNewChannelName('');
// // //             setIsNewChannelPrivate(false);
// // //             setSelectedMembers([]);
// // //             openChannel(docRef.id);
// // //         } catch (err) {
// // //             console.error('[CommunityHub] failed to create channel:', err);
// // //         } finally {
// // //             setIsCreatingChannel(false);
// // //         }
// // //     };

// // //     const handleSendSnippet = async (e: React.FormEvent) => {
// // //         e.preventDefault();
// // //         const code = snippetCode.trim();
// // //         if (!code || !effectiveCohortId || !user.uid || !activeChannel) return;
// // //         if (code.length > MAX_MESSAGE_LENGTH * 4) { setAttachmentError('Snippet is too large.'); return; }
// // //         setIsSending(true);
// // //         try {
// // //             const fenced = `\`\`\`${snippetLanguage}\n${code}\n\`\`\``;
// // //             await addDoc(collection(db, 'community_messages'), {
// // //                 cohortId: effectiveCohortId,
// // //                 channelId: activeChannel,
// // //                 text: snippetComment.trim() ? `${snippetComment.trim()}\n\n${fenced}` : fenced,
// // //                 senderId: user.uid,
// // //                 senderName: myName,
// // //                 senderRole: user.role || 'learner',
// // //                 createdAt: serverTimestamp(),
// // //                 attachments: [],
// // //                 mentions: []
// // //             });
// // //             setShowSnippetModal(false);
// // //             setSnippetCode('');
// // //             setSnippetComment('');
// // //         } catch (err) {
// // //             console.error('[CommunityHub] failed to send snippet:', err);
// // //         } finally {
// // //             setIsSending(false);
// // //         }
// // //     };

// // //     /* ============================================================
// // //        RENDER DERIVATIONS
// // //        ============================================================ */

// // //     const activeTitle = activeDmUser
// // //         ? activeDmUser.fullName
// // //         : (activeChannelData?.name || (activeChannel.endsWith('_general') ? 'general' : ''));
// // //     const canManageMembers = !!activeChannelData && activeChannelData.isPrivate && !activeChannelData.isDirect &&
// // //         (isStaff || activeChannelData.createdBy === user.uid);

// // //     const retryFeed = () => setFeedRetryNonce(n => n + 1);

// // //     const memberList = useMemo(() => {
// // //         const inChannel = new Set(activeChannelData?.members || []);
// // //         const q = memberSearchQuery.trim().toLowerCase();
// // //         return allMentionableUsers
// // //             .filter(u => !q || u.fullName.toLowerCase().includes(q))
// // //             .filter(u => memberFilterTab === 'all' ? true : memberFilterTab === 'in_channel' ? inChannel.has(u.uid) : !inChannel.has(u.uid));
// // //     }, [allMentionableUsers, activeChannelData, memberSearchQuery, memberFilterTab]);

// // //     const visibleDmUsers = filteredDmUsers.slice(0, dmVisibleCount);

// // //     // Slack/Teams-style feed: date separators + consecutive messages from one sender collapse together
// // //     const feedItems = useMemo(() => {
// // //         const out: Array<{ msg: ChatMessage; grouped: boolean; dateLabel: string | null }> = [];
// // //         let prev: ChatMessage | null = null;
// // //         let prevDay = '';
// // //         messages.forEach(m => {
// // //             const ms = getMsgTimeMs(m);
// // //             const dayKey = new Date(ms).toDateString();
// // //             const dateLabel = dayKey !== prevDay ? formatDayLabel(ms) : null;
// // //             const grouped = !!prev && !dateLabel && prev.senderId === m.senderId &&
// // //                 ms - getMsgTimeMs(prev) < GROUP_WINDOW_MS && !m.replyTo && !m.forwardedFrom;
// // //             out.push({ msg: m, grouped, dateLabel });
// // //             prev = m;
// // //             prevDay = dayKey;
// // //         });
// // //         return out;
// // //     }, [messages]);

// // //     const headerSub = activeDmUser
// // //         ? (onlineUserIds.has(activeDmUser.uid) ? 'Active now' : 'Offline')
// // //         : activeChannelData?.isPrivate
// // //             ? `Private · ${activeChannelData.members?.length || 0} member${(activeChannelData.members?.length || 0) === 1 ? '' : 's'}`
// // //             : `Everyone in ${activeCohortName}`;

// // //     const drawerPerson = inspectedPerson || activeDmUser || personByUid.get(user.uid) || {
// // //         uid: user.uid, fullName: myName, role: user.role || 'learner', cohortName: activeCohortName,
// // //     };

// // //     const toolbarGroups: Array<Array<{ key: 'bold' | 'italic' | 'strike' | 'link' | 'ul' | 'ol' | 'quote' | 'code' | 'clear'; title: string; icon: React.ReactNode; on: boolean }>> = [
// // //         [
// // //             { key: 'bold', title: 'Bold (Ctrl+B)', icon: <Bold size={14} />, on: activeFormats.bold },
// // //             { key: 'italic', title: 'Italic (Ctrl+I)', icon: <Italic size={14} />, on: activeFormats.italic },
// // //             { key: 'strike', title: 'Strikethrough', icon: <Strikethrough size={14} />, on: activeFormats.strike },
// // //             { key: 'link', title: 'Insert link', icon: <Link2 size={14} />, on: false },
// // //         ],
// // //         [
// // //             { key: 'ul', title: 'Bulleted list', icon: <List size={14} />, on: activeFormats.ul },
// // //             { key: 'ol', title: 'Numbered list', icon: <ListOrdered size={14} />, on: activeFormats.ol },
// // //             { key: 'quote', title: 'Blockquote', icon: <Quote size={14} />, on: activeFormats.quote },
// // //             { key: 'code', title: 'Inline code / code block (Ctrl+E)', icon: <Code size={14} />, on: activeFormats.code || activeFormats.codeBlock },
// // //             { key: 'clear', title: 'Clear formatting', icon: <RemoveFormatting size={14} />, on: false },
// // //         ],
// // //     ];

// // //     /* ============================================================
// // //        RENDER
// // //        ============================================================ */

// // //     return (
// // //         <div
// // //             className="mlab-hub-root"
// // //             style={
// // //                 isChatFullscreen
// // //                     ? { position: 'fixed', inset: 0, width: '100vw', height: '100dvh', zIndex: 9000, display: 'flex', flexDirection: 'column', background: 'var(--mlab-white)' }
// // //                     : { display: 'flex', flexDirection: 'column', height: 'calc(100vh - 200px)', minHeight: 580, maxHeight: 860, gap: 16 }
// // //             }
// // //         >
// // //             <HubStyles />

// // //             {/* ── PAGE HEADER (app-level; hidden in full screen) ── */}
// // //             {!isChatFullscreen && (
// // //                 <div className="wm-page-header">
// // //                     <div className="wm-page-header__left">
// // //                         <div className="wm-page-header__icon"><Users size={22} /></div>
// // //                         <div>
// // //                             <h1 className="wm-page-header__title">Community Hub</h1>
// // //                             <div className="wm-page-header__desc" style={{ display: 'flex', alignItems: 'center', gap: 8, marginTop: 2 }}>
// // //                                 <span style={{ display: 'inline-flex', minWidth: 110 }}>
// // //                                     {rosterReady ? <>{cohortMemberCount} Total Members</> : <KpiSkeleton width="110px" />}
// // //                                 </span>
// // //                                 <span>•</span>
// // //                                 <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
// // //                                     <span style={{ width: 8, height: 8, background: 'var(--mlab-green)', display: 'inline-block' }} />
// // //                                     <span style={{ fontWeight: 700, minWidth: 85, display: 'inline-flex' }}>
// // //                                         {rosterReady ? <>{cohortOnlineCount} Online Now</> : <KpiSkeleton width="85px" />}
// // //                                     </span>
// // //                                 </div>
// // //                             </div>
// // //                         </div>
// // //                     </div>

// // //                     <div className="wm-page-header__right" style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
// // //                         <span className="hub-chip" style={{ minWidth: 92 }}>
// // //                             <Hash size={12} />
// // //                             {channelsStatus === 'ready' ? <>{visibleChannels.length} Channels</> : <KpiSkeleton width="50px" />}
// // //                         </span>
// // //                         {cohorts.length > 0 && <CohortSelect cohorts={cohorts} value={effectiveCohortId} onChange={handleCohortSelect} />}
// // //                         <span className="hub-chip hub-chip--green">#{effectiveCohortId.slice(0, 8).toUpperCase()}</span>
// // //                     </div>
// // //                 </div>
// // //             )}

// // //             {/* ── FULL-SCREEN WORKSPACE BAR (same anatomy as the modal header) ── */}
// // //             {isChatFullscreen && (
// // //                 <div className="lfm-header hub-bar" style={{ flexWrap: 'wrap' }}>
// // //                     <h2 className="lfm-header__title"><Users size={18} /> Community Hub</h2>
// // //                     <span className="hub-chip" style={{ border: 'none', background: 'transparent', padding: 0, textTransform: 'none', letterSpacing: 0, fontFamily: 'var(--font-body)', fontWeight: 400, color: 'rgba(255,255,255,0.8)' }}>
// // //                         {rosterReady ? <>{cohortMemberCount} Members</> : <KpiSkeleton width="80px" />}
// // //                         <span>•</span>
// // //                         <span style={{ width: 7, height: 7, background: 'var(--mlab-green)', display: 'inline-block' }} />
// // //                         <strong style={{ color: '#fff' }}>{rosterReady ? `${cohortOnlineCount} Online` : '…'}</strong>
// // //                     </span>
// // //                     <div className="hub-bar-actions" style={{ marginLeft: 'auto' }}>
// // //                         {cohorts.length > 0 && <CohortSelect cohorts={cohorts} value={effectiveCohortId} onChange={handleCohortSelect} />}
// // //                         <button type="button" className="lfm-btn lfm-btn--green lfm-btn--sm" onClick={() => setIsChatFullscreen(false)} title="Exit full screen (Esc)">
// // //                             <Minimize2 size={13} /> Exit Full Screen
// // //                         </button>
// // //                     </div>
// // //                 </div>
// // //             )}

// // //             {/* ── 3-COLUMN WORKSPACE ── */}
// // //             <div style={{ display: 'flex', flex: 1, minHeight: 0, background: 'var(--mlab-white)', border: isChatFullscreen ? 'none' : '2px solid var(--mlab-blue)', borderRadius: isChatFullscreen ? 0 : 12, overflow: 'hidden' }}>

// // //                 {/* ── COLUMN 1: SIDEBAR ── */}
// // //                 <aside style={{ width: isChatFullscreen ? 280 : 270, flexShrink: 0, borderRight: '2px solid var(--mlab-blue)', background: 'var(--mlab-bg)', display: 'flex', flexDirection: 'column', minHeight: 0 }}>
// // //                     <div style={{ padding: '1rem 0.85rem 0.5rem' }}>
// // //                         <div className="lfm-section-hdr" style={{ justifyContent: 'space-between' }}>
// // //                             <button type="button" className={`hub-collapse ${channelsCollapsed ? 'collapsed' : ''}`} onClick={() => setChannelsCollapsed(v => !v)} aria-expanded={!channelsCollapsed}><ChevronDown size={12} className="hub-chev" /><Hash size={13} /> Channels</button>
// // //                             <button type="button" className="hub-add-btn" onClick={() => setShowCreateModal(true)} title="Create channel" aria-label="Create channel">
// // //                                 <Plus size={14} color="var(--mlab-blue)" strokeWidth={2.75} />
// // //                             </button>
// // //                         </div>
// // //                         <div style={{ maxHeight: 200, overflowY: 'auto', display: channelsCollapsed ? 'none' : undefined }}>
// // //                             <LoadGate
// // //                                 status={channelsStatus}
// // //                                 onRetry={() => setChannelsRetryNonce(n => n + 1)}
// // //                                 errorLabel="channels"
// // //                                 skeleton={<>{[0, 1, 2].map(i => <ChannelSkeletonItem key={i} />)}</>}
// // //                             >
// // //                                 {visibleChannels.map(c => {
// // //                                     const active = c.id === activeChannel && !activeDmUser;
// // //                                     const unread = unreadByChannel[c.id] || 0;
// // //                                     return (
// // //                                         <button key={c.id} type="button" onClick={() => openChannel(c.id)} aria-current={active ? 'true' : undefined}
// // //                                             className={`hub-nav-item ${active ? 'active' : ''} ${unread ? 'unread' : ''}`}>
// // //                                             {c.isPrivate ? <Lock size={14} /> : <Hash size={14} />}
// // //                                             <span className="hub-nav-label">{c.name}</span>
// // //                                             {unread > 0 && !active && <span className="hub-badge">{unread > 99 ? '99+' : unread}</span>}
// // //                                         </button>
// // //                                     );
// // //                                 })}
// // //                             </LoadGate>
// // //                         </div>
// // //                     </div>

// // //                     <div style={{ padding: '0.5rem 0.85rem 0', display: 'flex', flexDirection: 'column', flex: 1, minHeight: 0 }}>
// // //                         <div className="lfm-section-hdr"><button type="button" className={`hub-collapse ${dmsCollapsed ? 'collapsed' : ''}`} onClick={() => setDmsCollapsed(v => !v)} aria-expanded={!dmsCollapsed}><ChevronDown size={12} className="hub-chev" /><MessageSquare size={13} /> Direct Messages</button></div>
// // //                         {rosterReady && !dmsCollapsed && (
// // //                             <div className="hub-search">
// // //                                 <Search size={13} />
// // //                                 <input className="lfm-input mlab-hub-input" aria-label="Search members" value={dmSearch} maxLength={60} onChange={e => setDmSearch(e.target.value)} placeholder="Search members…" />
// // //                             </div>
// // //                         )}
// // //                         {rosterReady && rosterPartial && !dmsCollapsed && (
// // //                             <button type="button" className="lfm-btn lfm-btn--ghost lfm-btn--sm lfm-btn--block" onClick={() => setRosterRetryNonce(n => n + 1)} style={{ marginBottom: 8 }}>
// // //                                 <RefreshCw size={12} /> Some names still loading — retry
// // //                             </button>
// // //                         )}
// // //                         <div style={{ flex: 1, overflowY: 'auto', paddingBottom: 12, display: dmsCollapsed ? 'none' : undefined }}>
// // //                             <LoadGate
// // //                                 status={rosterStatus}
// // //                                 onRetry={() => setRosterRetryNonce(n => n + 1)}
// // //                                 errorLabel="the member list"
// // //                                 skeleton={<>{Array.from({ length: 8 }).map((_, i) => <DmSkeletonItem key={i} />)}</>}
// // //                             >
// // //                                 {filteredDmUsers.length === 0 ? (
// // //                                     <p style={{ fontSize: '0.78rem', color: 'var(--mlab-grey)', padding: 8 }}>No members found.</p>
// // //                                 ) : (
// // //                                     <>
// // //                                         {visibleDmUsers.map(u => {
// // //                                             const dmId = getDmChannelId(u.uid);
// // //                                             return (
// // //                                                 <DmRow
// // //                                                     key={u.uid}
// // //                                                     person={u}
// // //                                                     dmId={dmId}
// // //                                                     active={activeChannel === dmId}
// // //                                                     online={onlineUserIds.has(u.uid)}
// // //                                                     unread={unreadByChannel[dmId] || 0}
// // //                                                     onOpen={openDirectMessage}
// // //                                                     onInspect={handleInspectPerson}
// // //                                                 />
// // //                                             );
// // //                                         })}
// // //                                         {filteredDmUsers.length > dmVisibleCount && (
// // //                                             <button type="button" className="lfm-btn lfm-btn--ghost lfm-btn--sm lfm-btn--block" onClick={() => setDmVisibleCount(c => c + DM_PAGE_SIZE)} style={{ marginTop: 6 }}>
// // //                                                 Show more ({filteredDmUsers.length - dmVisibleCount} remaining)
// // //                                             </button>
// // //                                         )}
// // //                                     </>
// // //                                 )}
// // //                             </LoadGate>
// // //                         </div>
// // //                     </div>
// // //                 </aside>

// // //                 {/* ── COLUMN 2: CHAT ── */}
// // //                 <section style={{ flex: 1, display: 'flex', flexDirection: 'column', minWidth: 0 }}>
// // //                     <div className="lfm-header hub-bar">
// // //                         <h2 className="lfm-header__title">
// // //                             {!activeTitle ? (
// // //                                 <SkeletonBlock width="140px" height="16px" />
// // //                             ) : (
// // //                                 <>
// // //                                     {activeDmUser ? <MessageSquare size={16} /> : activeChannelData?.isPrivate ? <Lock size={16} /> : <Hash size={16} />}
// // //                                     <span style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{activeTitle}</span>
// // //                                     <span className="hub-bar-sub">{headerSub}</span>
// // //                                 </>
// // //                             )}
// // //                         </h2>
// // //                         <div className="hub-bar-actions">
// // //                             {canManageMembers && rosterReady && (
// // //                                 <button type="button" className="lfm-btn lfm-btn--ghost lfm-btn--sm" onClick={() => setShowManageMembersModal(true)}>
// // //                                     <UserPlus size={13} /> Manage members
// // //                                 </button>
// // //                             )}
// // //                             <button
// // //                                 type="button"
// // //                                 className={`lfm-btn lfm-btn--sm ${inspectedPerson ? 'lfm-btn--green' : 'lfm-btn--ghost'}`}
// // //                                 onClick={() => setInspectedPerson(prev => (prev ? null : drawerPerson))}
// // //                                 title={inspectedPerson ? 'Hide profile panel' : 'View member profile'}
// // //                             >
// // //                                 <UserIcon size={13} /> Profile
// // //                             </button>
// // //                             {!isChatFullscreen && (
// // //                                 <button type="button" className="lfm-btn lfm-btn--green lfm-btn--sm" onClick={() => setIsChatFullscreen(true)}
// // //                                     title="Expand workspace to full screen" aria-label="Expand workspace to full screen">
// // //                                     <Maximize2 size={13} /> Full Screen
// // //                                 </button>
// // //                             )}
// // //                         </div>
// // //                     </div>

// // //                     {/* Feed */}
// // //                     <div style={{ position: 'relative', flex: 1, minHeight: 0 }}>
// // //                         {unreadAboveCount > 0 && (
// // //                             <button type="button" className="hub-float-btn" onClick={scrollToFirstUnread} style={{ top: 10 }}>
// // //                                 <ChevronUp size={12} /> {unreadAboveCount} unread above
// // //                             </button>
// // //                         )}
// // //                         {unreadBelowCount > 0 && (
// // //                             <button type="button" className="hub-float-btn" onClick={() => scrollToBottom()} style={{ bottom: 10 }}>
// // //                                 <ChevronDown size={12} /> {unreadBelowCount} unread below
// // //                             </button>
// // //                         )}
// // //                         {showJump && unreadBelowCount === 0 && (
// // //                             <button
// // //                                 type="button"
// // //                                 className="hub-jump"
// // //                                 onClick={() => scrollToBottom()}
// // //                                 aria-label="Jump to latest message"
// // //                                 title="Jump to latest"
// // //                             >
// // //                                 <ArrowDown size={16} strokeWidth={2.75} style={{ width: 16, height: 16, flexShrink: 0 }} />
// // //                             </button>
// // //                         )}

// // //                         <div ref={feedContainerRef} onScroll={handleFeedScroll} role="log" aria-live="polite" aria-label="Messages"
// // //                             style={{ position: 'absolute', inset: 0, overflowY: 'auto', padding: '1.1rem 1.4rem' }}>
// // //                             <LoadGate
// // //                                 status={feedStatus}
// // //                                 onRetry={retryFeed}
// // //                                 errorLabel="messages"
// // //                                 skeleton={
// // //                                     <>
// // //                                         <MessageSkeletonRow widthVariance={1} />
// // //                                         <MessageSkeletonRow isOwn widthVariance={0.8} />
// // //                                         <MessageSkeletonRow widthVariance={1.15} />
// // //                                         <MessageSkeletonRow isOwn widthVariance={0.9} />
// // //                                     </>
// // //                                 }
// // //                             >
// // //                                 {messages.length === 0 ? (
// // //                                     <div className="hub-empty">
// // //                                         <div className="hub-empty-icon"><MessageSquare size={26} /></div>
// // //                                         <strong>{activeDmUser ? `Start a conversation with ${activeDmUser.fullName}` : `Welcome to #${activeTitle || 'general'}`}</strong>
// // //                                         <span>Be the first to start the conversation.</span>
// // //                                     </div>
// // //                                 ) : (
// // //                                     <>
// // //                                         {hasMoreHistory ? (
// // //                                             <div style={{ display: 'flex', justifyContent: 'center', padding: '4px 0 12px' }}>
// // //                                                 <button
// // //                                                     type="button"
// // //                                                     className="lfm-btn lfm-btn--ghost lfm-btn--sm"
// // //                                                     onClick={loadOlderMessages}
// // //                                                     disabled={isLoadingOlder}
// // //                                                 >
// // //                                                     {isLoadingOlder ? (
// // //                                                         <><Loader2 size={12} className="lfm-spin" /> Loading older messages…</>
// // //                                                     ) : (
// // //                                                         <><ChevronUp size={12} /> Load older messages</>
// // //                                                     )}
// // //                                                 </button>
// // //                                             </div>
// // //                                         ) : messages.length >= PAGE_SIZE && (
// // //                                             <div className="hub-date-sep"><span>Beginning of conversation</span></div>
// // //                                         )}
// // //                                         {feedItems.map(({ msg: m, grouped, dateLabel }) => (
// // //                                             <React.Fragment key={m.id}>
// // //                                                 {dateLabel && <div className="hub-date-sep"><span>{dateLabel}</span></div>}
// // //                                                 <MessageRow
// // //                                                     msg={m}
// // //                                                     isOwn={m.senderId === user.uid}
// // //                                                     grouped={grouped}
// // //                                                     canDelete={m.senderId === user.uid || isStaff}
// // //                                                     showNewDivider={initialUnreadId === m.id && unreadIds.size > 0}
// // //                                                     myUid={user.uid}
// // //                                                     myName={myName}
// // //                                                     nameByUid={nameByUid}
// // //                                                     photoByUid={photoByUid}
// // //                                                     registerEl={registerEl}
// // //                                                     onToggleReaction={toggleReaction}
// // //                                                     onReply={handleReply}
// // //                                                     onForward={handleForward}
// // //                                                     onDelete={handleDeleteMessage}
// // //                                                     onPreview={handlePreview}
// // //                                                     onOpenCode={handleOpenCode}
// // //                                                     onInspectProfile={handleInspectProfileByUid}
// // //                                                 />
// // //                                             </React.Fragment>
// // //                                         ))}
// // //                                     </>
// // //                                 )}
// // //                             </LoadGate>
// // //                         </div>
// // //                     </div>

// // //                     {/* Composer (footer region, same surface as .lfm-footer) */}
// // //                     <div className="hub-composer">
// // //                         {mentionSearch !== null && filteredMentionUsers.length > 0 && (
// // //                             <div role="listbox" className="hub-popover" style={{ position: 'absolute', bottom: '100%', left: 20, right: 20, maxHeight: 220, overflowY: 'auto' }}>
// // //                                 {filteredMentionUsers.map((u, i) => (
// // //                                     <button key={u.uid} type="button" role="option" aria-selected={i === mentionSelectedIdx}
// // //                                         className={`hub-popover-item ${i === mentionSelectedIdx ? 'active' : ''}`}
// // //                                         onMouseDown={e => { e.preventDefault(); insertMention(u); }}>
// // //                                         <AtSign size={13} color="var(--mlab-green-dark)" /> <span style={{ flex: 1, fontWeight: 700 }}>{u.fullName}</span> {getRoleBadge(u.role)}
// // //                                     </button>
// // //                                 ))}
// // //                             </div>
// // //                         )}

// // //                         {replyingTo && (
// // //                             <div className="lfm-flags-panel" style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', marginBottom: 8, padding: '0.5rem 0.85rem', fontSize: '0.78rem', color: 'var(--mlab-blue)' }}>
// // //                                 <span style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
// // //                                     Replying to <strong>{safeName(replyingTo.senderName, replyingTo.senderId)}</strong>: {redactDigits(replyingTo.text).slice(0, 80)}
// // //                                 </span>
// // //                                 <button type="button" className="lfm-close-btn" onClick={() => setReplyingTo(null)} aria-label="Cancel reply" style={{ color: 'var(--mlab-grey)' }}><X size={14} /></button>
// // //                             </div>
// // //                         )}

// // //                         {stagedAttachment && (
// // //                             <div className="lfm-flags-panel" style={{ flexDirection: 'row', alignItems: 'center', gap: 8, marginBottom: 8, padding: '0.5rem 0.85rem', fontSize: '0.78rem', borderLeftColor: 'var(--mlab-green)' }}>
// // //                                 <FileText size={14} color="var(--mlab-blue)" />
// // //                                 <span style={{ flex: 1, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', color: 'var(--mlab-blue)' }}>{stagedAttachment.name} ({formatBytes(stagedAttachment.size)})</span>
// // //                                 {isUploadingAttachment && <span style={{ fontFamily: 'var(--font-heading)', fontWeight: 700, color: 'var(--mlab-blue)' }}>{uploadProgress}%</span>}
// // //                                 {!isUploadingAttachment && (
// // //                                     <button type="button" className="lfm-close-btn" onClick={() => { setStagedAttachment(null); if (fileInputRef.current) fileInputRef.current.value = ''; }} aria-label="Remove attachment" style={{ color: 'var(--mlab-grey)' }}><X size={14} /></button>
// // //                                 )}
// // //                             </div>
// // //                         )}
// // //                         {attachmentError && (
// // //                             <div role="alert" className="lfm-error-banner" style={{ marginBottom: 8, padding: '0.5rem 0.85rem', fontSize: '0.78rem' }}>
// // //                                 <AlertCircle size={14} /><span>{attachmentError}</span>
// // //                             </div>
// // //                         )}

// // //                         {draftPreviewUrl && (
// // //                             <div style={{ marginBottom: 8 }}>
// // //                                 <LinkPreviewCard
// // //                                     url={draftPreviewUrl}
// // //                                     compact
// // //                                     onDismiss={() => {
// // //                                         setDismissedPreviewUrls(prev => new Set(prev).add(draftPreviewUrl));
// // //                                         setDraftPreviewUrl(null);
// // //                                     }}
// // //                                 />
// // //                             </div>
// // //                         )}

// // //                         <div className="hub-editor-frame">
// // //                             {showEmojiPopover && (
// // //                                 <div className="hub-popover" style={{ position: 'absolute', bottom: 'calc(100% + 6px)', left: 10, padding: '6px 8px', display: 'flex', flexWrap: 'wrap', gap: 4, maxWidth: 280 }}>
// // //                                     {PICKER_EMOJIS.map(emo => (
// // //                                         <button key={emo} type="button" className="hub-emoji-btn" onMouseDown={e => e.preventDefault()}
// // //                                             onClick={() => {
// // //                                                 editorRef.current?.focus();
// // //                                                 document.execCommand('insertText', false, emo);
// // //                                                 syncEditorState();
// // //                                                 setShowEmojiPopover(false);
// // //                                             }}>
// // //                                             {emo}
// // //                                         </button>
// // //                                     ))}
// // //                                 </div>
// // //                             )}

// // //                             <div className="hub-toolbar">
// // //                                 {toolbarGroups.map((group, gi) => (
// // //                                     <React.Fragment key={gi}>
// // //                                         {gi > 0 && <span className="hub-toolbar-sep" />}
// // //                                         {group.map(b => (
// // //                                             <button key={b.key} type="button" className={`hub-tool ${b.on ? 'active' : ''}`}
// // //                                                 title={b.title} aria-label={b.title} aria-pressed={b.on} disabled={!feedReady}
// // //                                                 onMouseDown={e => e.preventDefault()} onClick={() => applyFormatting(b.key)}>
// // //                                                 {b.icon}
// // //                                             </button>
// // //                                         ))}
// // //                                     </React.Fragment>
// // //                                 ))}

// // //                                 <span className="hub-toolbar-sep" />

// // //                                 <button type="button" className="hub-tool" title="Mention someone (@)" aria-label="Mention someone" disabled={!feedReady}
// // //                                     onMouseDown={e => e.preventDefault()}
// // //                                     onClick={() => { editorRef.current?.focus(); document.execCommand('insertText', false, '@'); syncEditorState(); }}>
// // //                                     <AtSign size={14} />
// // //                                 </button>
// // //                                 <button type="button" className={`hub-tool ${showEmojiPopover ? 'active' : ''}`} title="Insert emoji" aria-label="Insert emoji" disabled={!feedReady}
// // //                                     onMouseDown={e => e.preventDefault()} onClick={() => setShowEmojiPopover(p => !p)}>
// // //                                     <Smile size={14} />
// // //                                 </button>

// // //                                 <button type="button" className="lfm-btn lfm-btn--primary lfm-btn--sm" onClick={() => setShowSnippetModal(true)} disabled={!feedReady} style={{ marginLeft: 6, padding: '0.25rem 0.7rem' }}>
// // //                                     <Terminal size={12} color="var(--mlab-green)" /> Snippet
// // //                                 </button>
// // //                             </div>

// // //                             <div className="hub-editor-row">
// // //                                 <input ref={fileInputRef} type="file" onChange={handleFileSelect} style={{ display: 'none' }} />
// // //                                 <button type="button" className="hub-tool" onClick={() => fileInputRef.current?.click()} disabled={!feedReady} aria-label="Attach file" style={{ padding: 6 }}><Paperclip size={18} /></button>
// // //                                 <div
// // //                                     ref={editorRef}
// // //                                     role="textbox"
// // //                                     aria-label="Message"
// // //                                     aria-multiline="true"
// // //                                     contentEditable={feedReady}
// // //                                     suppressContentEditableWarning
// // //                                     className="mlab-composer-editor"
// // //                                     data-placeholder={`Message ${activeDmUser ? activeDmUser.fullName : '#' + (activeTitle || 'general')} (type @ to mention)...`}
// // //                                     onInput={syncEditorState}
// // //                                     onKeyDown={handleEditorKeyDown}
// // //                                     onKeyUp={updateActiveFormats}
// // //                                     onMouseUp={updateActiveFormats}
// // //                                     onPaste={handleEditorPaste}
// // //                                 />
// // //                                 <button type="button" className="lfm-btn lfm-btn--green" onClick={() => handleSendMessage()}
// // //                                     disabled={isSending || !feedReady || (!hasDraft && !stagedAttachment)} aria-label="Send">
// // //                                     {isSending ? <Loader2 size={15} className="lfm-spin" /> : <><Send size={14} /> Send</>}
// // //                                 </button>
// // //                             </div>
// // //                         </div>
// // //                         <div className="hub-hint">
// // //                             Return to send • Shift + Return for new line • Ctrl+B / I / E to format • Click a name or avatar to view a profile
// // //                         </div>
// // //                     </div>
// // //                 </section>

// // //                 {/* ── COLUMN 3: PROFILE DRAWER ── */}
// // //                 {inspectedPerson && (
// // //                     <ProfileInspectorDrawer
// // //                         person={inspectedPerson}
// // //                         isOnline={onlineUserIds.has(inspectedPerson.uid)}
// // //                         cohortName={activeCohortName}
// // //                         isSelf={inspectedPerson.uid === user.uid}
// // //                         canSeeEmail={isStaff}
// // //                         onClose={() => setInspectedPerson(null)}
// // //                         onMessageUser={openDirectMessage}
// // //                     />
// // //                 )}
// // //             </div>

// // //             {/* ── CREATE CHANNEL MODAL ── */}
// // //             {showCreateModal && (
// // //                 <ModalShell
// // //                     title={<><Hash size={16} /> Create Channel</>}
// // //                     onClose={() => setShowCreateModal(false)}
// // //                     footer={
// // //                         <>
// // //                             <button type="button" className="lfm-btn lfm-btn--ghost" onClick={() => setShowCreateModal(false)}>Cancel</button>
// // //                             <button type="submit" form="hub-create-channel-form" className="lfm-btn lfm-btn--primary" disabled={isCreatingChannel || !newChannelName.trim()}>
// // //                                 {isCreatingChannel ? <><Loader2 size={13} className="lfm-spin" /> Creating…</> : <><Plus size={13} /> Create Channel</>}
// // //                             </button>
// // //                         </>
// // //                     }
// // //                 >
// // //                     <form id="hub-create-channel-form" onSubmit={handleCreateChannel} noValidate style={{ display: 'flex', flexDirection: 'column', gap: '1.25rem' }}>
// // //                         <div>
// // //                             <div className="lfm-section-hdr"><Hash size={13} /> Channel Details</div>
// // //                             <div className="lfm-fg">
// // //                                 <label htmlFor="hub-new-channel">Channel Name *</label>
// // //                                 <input id="hub-new-channel" autoFocus className="lfm-input mlab-hub-input" value={newChannelName} onChange={e => setNewChannelName(e.target.value)} placeholder="e.g. project-help" maxLength={40} />
// // //                             </div>
// // //                         </div>
// // //                         <div className="lfm-flags-panel">
// // //                             <label className="lfm-checkbox-row">
// // //                                 <input type="checkbox" checked={isNewChannelPrivate} onChange={e => setIsNewChannelPrivate(e.target.checked)} />
// // //                                 <Lock size={13} /> Make private (invite only)
// // //                             </label>
// // //                         </div>
// // //                         {isNewChannelPrivate && (
// // //                             <div>
// // //                                 <div className="lfm-section-hdr"><Users size={13} /> Invite Members</div>
// // //                                 <div className="hub-pick-panel">
// // //                                     <LoadGate status={rosterStatus} onRetry={() => setRosterRetryNonce(n => n + 1)} errorLabel="the member list"
// // //                                         skeleton={<>{[0, 1, 2, 3].map(i => <MemberRowSkeleton key={i} />)}</>}>
// // //                                         {allMentionableUsers.map(u => (
// // //                                             <label key={u.uid} className="lfm-checkbox-row" style={{ padding: '5px 4px' }}>
// // //                                                 <input type="checkbox" checked={selectedMembers.includes(u.uid)}
// // //                                                     onChange={e => setSelectedMembers(p => e.target.checked ? [...p, u.uid] : p.filter(x => x !== u.uid))} />
// // //                                                 {u.fullName}
// // //                                             </label>
// // //                                         ))}
// // //                                     </LoadGate>
// // //                                 </div>
// // //                             </div>
// // //                         )}
// // //                     </form>
// // //                 </ModalShell>
// // //             )}

// // //             {/* ── MANAGE MEMBERS MODAL ── */}
// // //             {showManageMembersModal && (
// // //                 <ModalShell
// // //                     title={<><Users size={16} /> Manage Members · #{activeChannelData?.name}</>}
// // //                     onClose={() => setShowManageMembersModal(false)}
// // //                     width={580}
// // //                     height={600}
// // //                     footer={<button type="button" className="lfm-btn lfm-btn--ghost" onClick={() => setShowManageMembersModal(false)}>Done</button>}
// // //                 >
// // //                     <div className="lfm-fg" style={{ flexShrink: 0 }}>
// // //                         <label>Filter Roster</label>
// // //                         <input className="lfm-input mlab-hub-input" aria-label="Search members" value={memberSearchQuery} onChange={e => setMemberSearchQuery(e.target.value)} placeholder="Search members…" />
// // //                     </div>
// // //                     <div className="lfm-tabs" style={{ flexShrink: 0 }}>
// // //                         {(['all', 'in_channel', 'available'] as const).map(t => (
// // //                             <button key={t} type="button" className={`lfm-tab ${memberFilterTab === t ? 'active' : ''}`} onClick={() => setMemberFilterTab(t)}>
// // //                                 {t === 'all' ? 'All' : t === 'in_channel' ? 'In Channel' : 'Available'}
// // //                             </button>
// // //                         ))}
// // //                     </div>
// // //                     <div style={{ flex: 1, minHeight: 0, overflowY: 'auto' }}>
// // //                         <LoadGate status={rosterStatus} onRetry={() => setRosterRetryNonce(n => n + 1)} errorLabel="the member list"
// // //                             skeleton={<>{[0, 1, 2, 3, 4].map(i => <MemberRowSkeleton key={i} />)}</>}>
// // //                             {memberList.length === 0 ? (
// // //                                 <div className="hub-empty" style={{ minHeight: 200 }}><span>No members match.</span></div>
// // //                             ) : memberList.slice(0, 200).map(u => {
// // //                                 const isMember = !!activeChannelData?.members?.includes(u.uid);
// // //                                 return (
// // //                                     <div key={u.uid} className="hub-member-row">
// // //                                         <div style={{ display: 'flex', alignItems: 'center', gap: 10, minWidth: 0 }}>
// // //                                             <span className="hub-avatar" style={{ width: 32, height: 32, fontSize: '0.72rem' }}>
// // //                                                 {u.photoURL ? <img src={u.photoURL} alt={u.fullName} /> : initials(u.fullName)}
// // //                                             </span>
// // //                                             <div style={{ minWidth: 0 }}>
// // //                                                 <div className="hub-member-name">{u.fullName}</div>
// // //                                                 <div className="hub-member-role">{u.role}</div>
// // //                                             </div>
// // //                                         </div>
// // //                                         <button type="button" className="lfm-btn lfm-btn--ghost lfm-btn--sm" disabled={updatingMemberId === u.uid} onClick={() => toggleMember(u.uid, isMember)}
// // //                                             style={isMember ? { color: '#991b1b', borderColor: '#fecaca' } : { borderColor: 'var(--mlab-green)' }}>
// // //                                             {updatingMemberId === u.uid ? <Loader2 size={12} className="lfm-spin" /> : isMember ? <UserMinus size={12} /> : <UserPlus size={12} />}
// // //                                             {isMember ? 'Remove' : 'Add'}
// // //                                         </button>
// // //                                     </div>
// // //                                 );
// // //                             })}
// // //                             {memberList.length > 200 && <p style={{ textAlign: 'center', color: 'var(--mlab-grey)', fontSize: '0.75rem' }}>Showing 200 of {memberList.length} — refine your search.</p>}
// // //                         </LoadGate>
// // //                     </div>
// // //                 </ModalShell>
// // //             )}

// // //             {/* ── FORWARD MODAL ── */}
// // //             {forwardingMsg && (
// // //                 <ModalShell
// // //                     title={<><Share2 size={16} /> Forward Message To…</>}
// // //                     onClose={() => setForwardingMsg(null)}
// // //                     width={420}
// // //                     footer={<button type="button" className="lfm-btn lfm-btn--ghost" onClick={() => setForwardingMsg(null)}>Cancel</button>}
// // //                 >
// // //                     <div className="lfm-section-hdr"><Hash size={13} /> Choose a channel</div>
// // //                     <div>
// // //                         {visibleChannels.map(c => (
// // //                             <button key={c.id} type="button" className="hub-list-btn" onClick={() => executeForward(c.id)}>
// // //                                 {c.isPrivate ? <Lock size={14} color="var(--mlab-green-dark)" /> : <Hash size={14} color="var(--mlab-green-dark)" />} {c.name}
// // //                             </button>
// // //                         ))}
// // //                     </div>
// // //                 </ModalShell>
// // //             )}

// // //             {/* ── SNIPPET MODAL ── */}
// // //             {showSnippetModal && (
// // //                 <ModalShell
// // //                     title={<><Terminal size={16} /> Share Code Snippet</>}
// // //                     onClose={() => setShowSnippetModal(false)}
// // //                     width={680}
// // //                     footer={
// // //                         <>
// // //                             <button type="button" className="lfm-btn lfm-btn--ghost" onClick={() => setShowSnippetModal(false)}>Cancel</button>
// // //                             <button type="submit" form="hub-snippet-form" className="lfm-btn lfm-btn--primary" disabled={isSending || !snippetCode.trim()}>
// // //                                 {isSending ? <><Loader2 size={13} className="lfm-spin" /> Sending…</> : <><Send size={13} /> Send Snippet</>}
// // //                             </button>
// // //                         </>
// // //                     }
// // //                 >
// // //                     <form id="hub-snippet-form" onSubmit={handleSendSnippet} noValidate style={{ display: 'flex', flexDirection: 'column', gap: '1rem' }}>
// // //                         <div className="lfm-grid">
// // //                             <div className="lfm-fg">
// // //                                 <label>Language</label>
// // //                                 <select className="lfm-input lfm-select mlab-hub-input" aria-label="Language" value={snippetLanguage} onChange={e => setSnippetLanguage(e.target.value)}>
// // //                                     {SNIPPET_LANGUAGES.map(l => <option key={l} value={l}>{l}</option>)}
// // //                                 </select>
// // //                             </div>
// // //                             <div className="lfm-fg">
// // //                                 <label>Comment (Optional)</label>
// // //                                 <input className="lfm-input mlab-hub-input" aria-label="Comment" value={snippetComment} onChange={e => setSnippetComment(e.target.value)} placeholder="Add a comment" maxLength={300} />
// // //                             </div>
// // //                             <div className="lfm-fg lfm-fg--full">
// // //                                 <label>Code *</label>
// // //                                 <textarea className="lfm-input mlab-snippet-code" aria-label="Code" value={snippetCode} onChange={e => setSnippetCode(e.target.value)} rows={12} placeholder="Paste your code here…" spellCheck={false} />
// // //                             </div>
// // //                         </div>
// // //                     </form>
// // //                 </ModalShell>
// // //             )}

// // //             {/* ── CODE VIEW MODAL ── */}
// // //             {activeCodeModal && (
// // //                 <ModalShell
// // //                     title={<><Code size={16} /> {activeCodeModal.language} · {activeCodeModal.lineCount} lines</>}
// // //                     onClose={closeCodeModal}
// // //                     width={920}
// // //                     height={740}
// // //                 >
// // //                     <div className="mlab-codeblock" style={{ flex: 1, overflow: 'auto', margin: 0 }}>
// // //                         <HighlightedCode code={activeCodeModal.code} language={activeCodeModal.language} showLineNumbers padding={14} />
// // //                     </div>
// // //                 </ModalShell>
// // //             )}

// // //             {/* ── ATTACHMENT PREVIEW MODAL ── */}
// // //             {previewFile && isSafeHttpUrl(previewFile.url) && (
// // //                 <ModalShell
// // //                     title={<><FileText size={16} /> {previewFile.name}</>}
// // //                     onClose={closePreview}
// // //                     width={920}
// // //                     height={740}
// // //                     footer={
// // //                         <>
// // //                             <button type="button" className="lfm-btn lfm-btn--ghost" onClick={closePreview}>Close</button>
// // //                             <a href={previewFile.url} target="_blank" rel="noopener noreferrer" download className="lfm-btn lfm-btn--primary" style={{ textDecoration: 'none' }}>
// // //                                 <Download size={13} /> Download
// // //                             </a>
// // //                         </>
// // //                     }
// // //                 >
// // //                     {previewFile.type?.startsWith('image/') ? (
// // //                         <img src={previewFile.url} alt={previewFile.name} style={{ maxWidth: '100%', maxHeight: '100%', display: 'block', margin: '0 auto', objectFit: 'contain' }} />
// // //                     ) : previewFile.type === 'application/pdf' ? (
// // //                         <iframe src={previewFile.url} title={previewFile.name} sandbox="allow-same-origin" style={{ width: '100%', flex: 1, minHeight: 480, border: '2px solid var(--mlab-border)' }} />
// // //                     ) : (
// // //                         <div className="hub-empty">
// // //                             <div className="hub-empty-icon"><FileText size={26} /></div>
// // //                             <strong>No preview available</strong>
// // //                             <span>{formatBytes(previewFile.size)} — download to open.</span>
// // //                         </div>
// // //                     )}
// // //                 </ModalShell>
// // //             )}
// // //         </div>
// // //     );
// // // };

// // // export const CommunityHub: React.FC<CommunityHubProps> = props => (
// // //     <HubErrorBoundary>
// // //         <CommunityHubInner {...props} />
// // //     </HubErrorBoundary>
// // // );

// // // export default CommunityHub;
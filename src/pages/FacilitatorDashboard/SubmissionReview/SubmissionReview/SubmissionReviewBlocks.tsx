// src/pages/FacilitatorDashboard/SubmissionReview/SubmissionReview/SubmissionReviewBlocks.tsx

import React, { useState, useEffect, useLayoutEffect, useRef, useMemo, useCallback } from 'react';
import { createPortal } from 'react-dom';
import {
    Check, CheckCircle, X, Edit3, Info, Layers, FileText, Mic,
    UploadCloud, Code, Link as LinkIcon, CalendarRange, Timer, Play, Square,
    ShieldCheck, Award as AwardIcon, BarChart, AlertCircle, Sigma, Lock, Loader2,
    ChevronDown, ChevronUp, ChevronLeft, ChevronRight, Globe, Github, Figma,
    Smartphone, ExternalLink, Image as ImageIcon, Maximize, ZoomIn, ZoomOut, Eye
} from 'lucide-react';
import { DocumentPreviewModal, type PreviewDocumentItem } from '../../../../components/common/DocumentPreviewModal/DocumentPreviewModal';
import moment from 'moment';
import { LogbookHoursTally } from './SubmissionReviewHelpers';
import { FilePreview, UrlPreview } from './SubmissionReviewPreviews';
import '../SubmissionReview';
import { CodeSandboxPlayer } from '../../../../components/common/CodeSandboxPlayer/CodeSandboxPlayer';

import { getStorage, ref as fbStorageRef, getBytes } from 'firebase/storage';
import { getFirestore, doc, updateDoc, setDoc } from 'firebase/firestore';
import { CartesianPlane } from '@zakq/axisjs';
import "mathlive";

import katex from "katex";
import "katex/dist/katex.min.css";

(window as any).katex = katex;

const POINT_COLORS = ["#ef4444", "#2563eb", "#94c73d", "#f59e0b", "#a855f7", "#0891b2"];

// ─── TYPES & SECAM EXTENSIONS ────────────────────────────────────────────────
export type SECAMLevel = 1 | 2 | 3 | 4;
export type CompetencyStatus = 'HC' | 'C' | 'DEV' | 'NYC' | '1' | '2' | '3' | '4' | null;

export interface CriterionResult {
    status: CompetencyStatus;
    level?: SECAMLevel | null;
    comment: string;
    startTime: string;
    endTime: string;
}

export interface WorkplaceActivityResult {
    status: CompetencyStatus;
    level?: SECAMLevel | null;
    comment: string;
}

export interface GradeData {
    score: number;
    feedback: string;
    isCorrect?: boolean | null;
    criteriaResults?: CriterionResult[];
    activityResults?: WorkplaceActivityResult[];
    obsDate?: string;
    obsStartTime?: string;
    obsEndTime?: string;
    obsDeclaration?: boolean;
}

// ─── PROPS INTERFACE ─────────────────────────────────────────────────────────
interface RenderBlocksProps {
    isSECAM?: boolean;
    assessment: any;
    submission: any;
    facBreakdown: Record<string, GradeData>;
    assBreakdown: Record<string, GradeData>;
    modBreakdown: Record<string, GradeData>;
    activeTabs: Record<string, string>;
    setActiveTabs: (tabs: Record<string, string>) => void;
    sectionTotals: Record<string, { total: number; awarded: number }>;

    // Flags
    isPrintMode: boolean;
    canFacilitatorMark: boolean;
    canGrade: boolean;
    canModerate: boolean;
    isFacDone: boolean;
    isAssDone: boolean;
    isModDone: boolean;
    isMentor: boolean;
    isWorkplaceModule: boolean;
    savedFacRole: string;
    facReadOnlyLabel: string;

    // Handlers
    handleVisualMark: (blockId: string, isCorrect: boolean, maxMarks: number) => void;
    handleScoreChange: (blockId: string, score: number, max: number) => void;
    handleFeedbackChange: (blockId: string, feedback: string) => void;
    handleCriterionChange: (blockId: string, index: number, field: keyof CriterionResult, value: any) => void;
    handleActivityStatusChange: (blockId: string, index: number, status: CompetencyStatus) => void;
    handleActivityCommentChange: (blockId: string, index: number, comment: string) => void;
    handleGlobalChecklistChange: (blockId: string, field: 'obsDate' | 'obsStartTime' | 'obsEndTime' | 'obsDeclaration', value: any) => void;
    handleSetToNow: (blockId: string, field: 'obsDate' | 'obsStartTime' | 'obsEndTime') => void;
}

const getAnswerString = (ans: any): string => {
    if (ans === null || ans === undefined) return '';
    if (typeof ans === 'string') return ans;
    if (typeof ans === 'number' || typeof ans === 'boolean') return String(ans);
    if (typeof ans === 'object') {
        return ans.text || ans.equation || ans.value || ans.content || ans.html || ans.url || ans.uploadUrl || ans.code || '';
    }
    return '';
};

// Uses \x26 (ASCII '&') so copy/paste never decodes HTML entities in source code
const NBSP_ENTITY_REGEX = /(\x26nbsp;|\x26#160;|\x26#xa0;|\u00A0|\u202F|\u2007)+/gi;
const ZERO_WIDTH_REGEX = /(\x26shy;|\x26#173;|\x26#xad;|\u00AD|\u200B|\u200C|\u200D|\u2060|\uFEFF)/gi;

const cleanRichText = (html?: any): string => {
    const str = getAnswerString(html);
    if (!str) return '';
    return str
        .replace(NBSP_ENTITY_REGEX, ' ')
        .replace(ZERO_WIDTH_REGEX, '');
};

const normalizeQuillHtml = (raw?: any): string => {
    const str = cleanRichText(raw);
    if (!str) return '';
    if (typeof document === 'undefined') return str;

    const temp = document.createElement('div');
    temp.innerHTML = str;

    // 1. Remove Quill v2 internal UI widget spans
    temp.querySelectorAll('.ql-ui').forEach((el) => el.remove());

    // 2. Convert Quill v2 <ol> or <ul> with <li data-list="bullet|ordered"> into semantic <ul> / <ol>
    Array.from(temp.querySelectorAll('ol, ul'))
        .reverse()
        .forEach((listEl) => {
            const children = Array.from(listEl.children);
            const hasQuillDataList = children.some(
                (ch) => ch.tagName === 'LI' && ch.hasAttribute('data-list')
            );
            if (!hasQuillDataList) return;

            const fragment = document.createDocumentFragment();
            let currentList: HTMLUListElement | HTMLOListElement | null = null;
            let currentKind: 'bullet' | 'ordered' | null = null;

            children.forEach((child) => {
                if (child.tagName !== 'LI') {
                    currentList = null;
                    currentKind = null;
                    fragment.appendChild(child.cloneNode(true));
                    return;
                }
                const rawType = child.getAttribute('data-list');
                const kind: 'bullet' | 'ordered' =
                    rawType === 'ordered' ? 'ordered' : 'bullet';

                if (!currentList || currentKind !== kind) {
                    currentList = document.createElement(kind === 'bullet' ? 'ul' : 'ol');
                    currentKind = kind;
                    fragment.appendChild(currentList);
                }

                const clonedLi = child.cloneNode(true) as HTMLLIElement;
                clonedLi.removeAttribute('data-list');
                currentList.appendChild(clonedLi);
            });

            listEl.replaceWith(fragment);
        });

    temp.querySelectorAll('li[data-list]').forEach((li) => li.removeAttribute('data-list'));

    // 3. Strip pasted inline properties that force mid-word breaking or hide list markers
    temp.querySelectorAll('*').forEach((node) => {
        const el = node as HTMLElement;
        if (!el.style) return;
        el.style.removeProperty('word-break');
        el.style.removeProperty('overflow-wrap');
        el.style.removeProperty('word-wrap');
        el.style.removeProperty('line-break');
        el.style.removeProperty('list-style');
        el.style.removeProperty('list-style-type');
        el.style.removeProperty('overflow');
        if (el.tagName !== 'PRE' && el.tagName !== 'CODE') {
            el.style.removeProperty('white-space');
        }
    });

    // 4. Replace any remaining non-breaking spaces in text nodes with standard ASCII spaces
    const walker = document.createTreeWalker(temp, NodeFilter.SHOW_TEXT);
    let textNode = walker.nextNode() as Text | null;
    while (textNode) {
        const parentTag = textNode.parentElement?.tagName;
        if (parentTag !== 'PRE' && parentTag !== 'CODE' && textNode.nodeValue) {
            textNode.nodeValue = textNode.nodeValue
                .replace(/[\u00A0\u1680\u2000-\u200A\u202F\u205F\u3000]+/g, ' ')
                .replace(/[\u00AD\u200B-\u200D\u2060\uFEFF]/g, '');
        }
        textNode = walker.nextNode() as Text | null;
    }

    return temp.innerHTML;
};

const applyCleanProseStyles = (root: HTMLElement) => {
    const allNodes = [root, ...Array.from(root.querySelectorAll<HTMLElement>('*'))];
    allNodes.forEach((el) => {
        const tag = el.tagName;
        if (tag === 'PRE' || tag === 'CODE') return;
        if (el.classList.contains('katex') || el.closest('.katex')) return;

        el.style.setProperty('word-break', 'normal', 'important');
        el.style.setProperty('overflow-wrap', 'break-word', 'important');
        el.style.setProperty('word-wrap', 'break-word', 'important');
        el.style.setProperty('line-break', 'auto', 'important');
        el.style.setProperty('white-space', 'normal', 'important');
        el.style.setProperty('hyphens', 'none', 'important');
        el.style.setProperty('-webkit-hyphens', 'none', 'important');

        if (tag === 'STRONG' || tag === 'B') {
            el.style.setProperty('font-weight', '700', 'important');
        } else if (tag === 'EM' || tag === 'I') {
            el.style.setProperty('font-style', 'italic', 'important');
        } else if (tag === 'U') {
            el.style.setProperty('text-decoration', 'underline', 'important');
        } else if (tag === 'S' || tag === 'STRIKE' || tag === 'DEL') {
            el.style.setProperty('text-decoration', 'line-through', 'important');
        } else if (tag === 'A') {
            el.style.setProperty('color', '#2563eb', 'important');
            el.style.setProperty('text-decoration', 'underline', 'important');
        } else if (tag === 'P') {
            if (el.parentElement?.tagName === 'LI') {
                el.style.setProperty('margin', '0', 'important');
                el.style.setProperty('display', 'inline', 'important');
            } else {
                el.style.setProperty('margin', '0 0 0.45rem 0', 'important');
                el.style.setProperty('line-height', '1.55', 'important');
            }
        } else if (tag === 'UL') {
            el.style.setProperty('display', 'block', 'important');
            el.style.setProperty('overflow', 'visible', 'important');
            el.style.setProperty('list-style', 'disc outside none', 'important');
            el.style.setProperty('list-style-type', 'disc', 'important');
            el.style.setProperty('list-style-position', 'outside', 'important');
            el.style.setProperty('padding-left', '1.6rem', 'important');
            el.style.setProperty('margin', '0.35rem 0 0.65rem 0', 'important');
        } else if (tag === 'OL') {
            el.style.setProperty('display', 'block', 'important');
            el.style.setProperty('overflow', 'visible', 'important');
            el.style.setProperty('list-style', 'decimal outside none', 'important');
            el.style.setProperty('list-style-type', 'decimal', 'important');
            el.style.setProperty('list-style-position', 'outside', 'important');
            el.style.setProperty('padding-left', '1.6rem', 'important');
            el.style.setProperty('margin', '0.35rem 0 0.65rem 0', 'important');
        } else if (tag === 'LI') {
            const parentTag = el.parentElement?.tagName;
            const markerType = parentTag === 'OL' ? 'decimal' : 'disc';
            el.style.setProperty('display', 'list-item', 'important');
            el.style.setProperty('overflow', 'visible', 'important');
            el.style.setProperty('list-style-type', markerType, 'important');
            el.style.setProperty('list-style-position', 'outside', 'important');
            el.style.setProperty('margin-bottom', '0.25rem', 'important');
            el.style.setProperty('padding-left', '0.15rem', 'important');
            el.style.setProperty('line-height', '1.5', 'important');

            for (let lvl = 1; lvl <= 6; lvl++) {
                if (el.classList.contains(`ql-indent-${lvl}`)) {
                    el.style.setProperty('margin-left', `${lvl * 1.5}rem`, 'important');
                }
            }
        } else if (tag === 'H1') {
            el.style.setProperty('font-size', '1.02rem', 'important');
            el.style.setProperty('font-weight', '700', 'important');
            el.style.setProperty('color', '#073f4e', 'important');
            el.style.setProperty('margin', '0.55rem 0 0.3rem 0', 'important');
            el.style.setProperty('line-height', '1.35', 'important');
        } else if (tag === 'H2') {
            el.style.setProperty('font-size', '0.95rem', 'important');
            el.style.setProperty('font-weight', '700', 'important');
            el.style.setProperty('color', '#073f4e', 'important');
            el.style.setProperty('margin', '0.5rem 0 0.25rem 0', 'important');
            el.style.setProperty('line-height', '1.35', 'important');
        } else if (tag === 'H3' || tag === 'H4' || tag === 'H5' || tag === 'H6') {
            el.style.setProperty('font-size', '0.88rem', 'important');
            el.style.setProperty('font-weight', '700', 'important');
            el.style.setProperty('color', '#073f4e', 'important');
            el.style.setProperty('margin', '0.45rem 0 0.25rem 0', 'important');
            el.style.setProperty('line-height', '1.35', 'important');
        } else if (tag === 'BLOCKQUOTE') {
            el.style.setProperty('border-left', '3px solid #cbd5e1', 'important');
            el.style.setProperty('padding-left', '0.75rem', 'important');
            el.style.setProperty('margin', '0.45rem 0', 'important');
            el.style.setProperty('color', '#475569', 'important');
            el.style.setProperty('font-style', 'italic', 'important');
        }
    });
};

const getNormalizedEvidenceFiles = (itemObj: any, fallbackPrefix: string): Array<{ id: string; url: string; name: string }> => {
    if (!itemObj || typeof itemObj !== 'object') return [];
    if (Array.isArray(itemObj.uploadUrls) && itemObj.uploadUrls.length > 0) {
        return itemObj.uploadUrls.map((item: any, idx: number) => ({
            id: item.id || `${fallbackPrefix}-${idx}`,
            url: item.url,
            name: item.name || decodeURIComponent(String(item.url || '').split('/').pop()?.split('?')[0] || 'Uploaded_Evidence')
        }));
    }
    if (itemObj.uploadUrl) {
        return [{
            id: `${fallbackPrefix}-legacy`,
            url: itemObj.uploadUrl,
            name: decodeURIComponent(String(itemObj.uploadUrl).split('/').pop()?.split('?')[0] || 'Uploaded_Evidence')
        }];
    }
    return [];
};

const MultiFilePreview: React.FC<{
    files: Array<{ id: string; url: string; name: string }>;
    onOpenDocPreview?: (documents: PreviewDocumentItem[], index: number) => void;
}> = ({ files, onOpenDocPreview }) => {
    if (!files || files.length === 0) return null;

    if (files.length === 1) {
        const single = files[0];
        return (
            <div style={{ display: 'flex', flexDirection: 'column', gap: '8px' }}>
                {onOpenDocPreview && (
                    <div className="no-print" style={{ display: 'flex', justifyContent: 'flex-end' }}>
                        <button
                            type="button"
                            onClick={() => onOpenDocPreview(files, 0)}
                            style={{
                                display: 'inline-flex', alignItems: 'center', gap: '5px',
                                padding: '5px 11px', borderRadius: '5px', fontSize: '0.75rem', fontWeight: 700,
                                background: '#eff6ff', border: '1px solid #bfdbfe', color: '#0369a1', cursor: 'pointer'
                            }}
                        >
                            <Eye size={13} /> Open in Document Viewer
                        </button>
                    </div>
                )}
                <FilePreview url={single.url} />
            </div>
        );
    }

    return (
        <div style={{ display: 'flex', flexDirection: 'column', gap: '12px' }}>
            <div style={{ fontSize: '0.74rem', fontWeight: 700, textTransform: 'uppercase', letterSpacing: '0.05em', color: '#475569' }}>
                Uploaded Evidence Files ({files.length})
            </div>
            {files.map((item, idx) => (
                <div key={item.id || idx} style={{ display: 'flex', flexDirection: 'column', gap: '6px' }}>
                    <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: '8px', flexWrap: 'wrap' }}>
                        <span style={{ fontSize: '0.76rem', fontWeight: 700, color: '#073f4e' }}>
                            #{String(idx + 1).padStart(2, '0')} · {item.name}
                        </span>
                        {onOpenDocPreview && (
                            <button
                                type="button"
                                className="no-print"
                                onClick={() => onOpenDocPreview(files, idx)}
                                style={{
                                    display: 'inline-flex', alignItems: 'center', gap: '5px',
                                    padding: '4px 10px', borderRadius: '5px', fontSize: '0.72rem', fontWeight: 700,
                                    background: '#eff6ff', border: '1px solid #bfdbfe', color: '#0369a1', cursor: 'pointer'
                                }}
                            >
                                <Eye size={12} /> View in Modal
                            </button>
                        )}
                    </div>
                    <FilePreview url={item.url} />
                </div>
            ))}
        </div>
    );
};

/* ── DRAGGABLE HORIZONTAL STRIP WITH LEFT/RIGHT ARROWS ── */
const ReviewHorizontalStrip: React.FC<{
    icon: React.ReactNode;
    label: string;
    itemCount: number;
    children: React.ReactNode;
}> = ({ icon, label, itemCount, children }) => {
    const stripRef = useRef<HTMLDivElement>(null);
    const [canScrollLeft, setCanScrollLeft] = useState(false);
    const [canScrollRight, setCanScrollRight] = useState(false);
    const [isDragging, setIsDragging] = useState(false);

    const dragState = useRef({
        isDown: false,
        startX: 0,
        scrollLeft: 0,
        hasDragged: false,
    });

    const updateScrollButtons = useCallback(() => {
        const el = stripRef.current;
        if (!el) return;
        setCanScrollLeft(el.scrollLeft > 2);
        setCanScrollRight(el.scrollLeft + el.clientWidth < el.scrollWidth - 2);
    }, []);

    useEffect(() => {
        updateScrollButtons();
        const el = stripRef.current;
        if (!el) return;

        const observer = new ResizeObserver(updateScrollButtons);
        observer.observe(el);
        window.addEventListener('resize', updateScrollButtons);

        return () => {
            observer.disconnect();
            window.removeEventListener('resize', updateScrollButtons);
        };
    }, [itemCount, updateScrollButtons]);

    const scrollByStep = (dir: 'left' | 'right') => {
        const el = stripRef.current;
        if (!el) return;
        el.scrollBy({
            left: dir === 'left' ? -270 : 270,
            behavior: 'smooth',
        });
    };

    const handleMouseDown = (e: React.MouseEvent<HTMLDivElement>) => {
        const target = e.target as HTMLElement;
        if (target.closest('input, button, a, textarea, select')) return;
        const el = stripRef.current;
        if (!el || el.scrollWidth <= el.clientWidth) return;

        dragState.current = {
            isDown: true,
            startX: e.pageX - el.offsetLeft,
            scrollLeft: el.scrollLeft,
            hasDragged: false,
        };
        setIsDragging(true);
    };

    const handleMouseMove = (e: React.MouseEvent<HTMLDivElement>) => {
        if (!dragState.current.isDown) return;
        const el = stripRef.current;
        if (!el) return;
        const x = e.pageX - el.offsetLeft;
        const delta = x - dragState.current.startX;
        if (Math.abs(delta) > 4) {
            dragState.current.hasDragged = true;
        }
        if (dragState.current.hasDragged) {
            e.preventDefault();
            el.scrollLeft = dragState.current.scrollLeft - delta * 1.25;
            updateScrollButtons();
        }
    };

    const stopDragging = () => {
        if (!dragState.current.isDown) return;
        dragState.current.isDown = false;
        setIsDragging(false);
    };

    const handleClickCapture = (e: React.MouseEvent<HTMLDivElement>) => {
        if (dragState.current.hasDragged) {
            e.stopPropagation();
            e.preventDefault();
            dragState.current.hasDragged = false;
        }
    };

    const isOverflowing = canScrollLeft || canScrollRight;

    const arrowBtnStyle = (disabled: boolean): React.CSSProperties => ({
        display: 'inline-flex',
        alignItems: 'center',
        justifyContent: 'center',
        width: '26px',
        height: '26px',
        borderRadius: '5px',
        background: '#ffffff',
        border: '1px solid #cbd5e1',
        color: '#073f4e',
        cursor: disabled ? 'not-allowed' : 'pointer',
        opacity: disabled ? 0.35 : 1,
        transition: 'all 0.15s ease',
    });

    return (
        <div className="no-print" style={{ margin: '0.75rem 0', display: 'flex', flexDirection: 'column', gap: '8px', minWidth: 0 }}>
            <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: '8px' }}>
                <span style={{ display: 'inline-flex', alignItems: 'center', gap: '6px', fontSize: '0.72rem', fontWeight: 700, textTransform: 'uppercase', letterSpacing: '0.06em', color: '#475569' }}>
                    {icon} {label}
                </span>

                {isOverflowing && (
                    <div style={{ display: 'inline-flex', alignItems: 'center', gap: '6px' }}>
                        <span style={{ fontSize: '0.7rem', color: '#64748b' }}>Drag or use arrows</span>
                        <button
                            type="button"
                            style={arrowBtnStyle(!canScrollLeft)}
                            onClick={() => scrollByStep('left')}
                            disabled={!canScrollLeft}
                            title="Scroll left"
                            aria-label="Scroll left"
                        >
                            <ChevronLeft size={14} />
                        </button>
                        <button
                            type="button"
                            style={arrowBtnStyle(!canScrollRight)}
                            onClick={() => scrollByStep('right')}
                            disabled={!canScrollRight}
                            title="Scroll right"
                            aria-label="Scroll right"
                        >
                            <ChevronRight size={14} />
                        </button>
                    </div>
                )}
            </div>

            <div
                ref={stripRef}
                onScroll={updateScrollButtons}
                onMouseDown={handleMouseDown}
                onMouseMove={handleMouseMove}
                onMouseUp={stopDragging}
                onMouseLeave={stopDragging}
                onClickCapture={handleClickCapture}
                onDragStart={(e) => e.preventDefault()}
                style={{
                    display: 'flex',
                    flexDirection: 'row',
                    alignItems: 'stretch',
                    gap: '12px',
                    overflowX: 'auto',
                    paddingBottom: '6px',
                    width: '100%',
                    cursor: isDragging ? 'grabbing' : isOverflowing ? 'grab' : 'default',
                    userSelect: isDragging ? 'none' : 'auto',
                }}
            >
                {children}
            </div>
        </div>
    );
};

/* ── MULTI-IMAGE FULLSCREEN LIGHTBOX WITH ZOOM, PAN & GALLERY NAVIGATION ── */
const ReviewFullscreenImageModal: React.FC<{
    images: Array<{ id?: string; url: string; caption?: string }>;
    initialIndex?: number;
    onClose: () => void;
}> = ({ images, initialIndex = 0, onClose }) => {
    const [currentIndex, setCurrentIndex] = useState(initialIndex);
    const [scale, setScale] = useState(1);
    const [position, setPosition] = useState({ x: 0, y: 0 });
    const [isDragging, setIsDragging] = useState(false);
    const [dragStart, setDragStart] = useState({ x: 0, y: 0 });

    const activeImg = images[currentIndex] || images[0];
    const hasMultiple = images.length > 1;

    const goPrev = useCallback(() => {
        setCurrentIndex(i => (i - 1 + images.length) % images.length);
        setScale(1);
        setPosition({ x: 0, y: 0 });
    }, [images.length]);

    const goNext = useCallback(() => {
        setCurrentIndex(i => (i + 1) % images.length);
        setScale(1);
        setPosition({ x: 0, y: 0 });
    }, [images.length]);

    useEffect(() => {
        const onKey = (e: KeyboardEvent) => {
            if (e.key === 'Escape') onClose();
            if (hasMultiple && e.key === 'ArrowLeft') goPrev();
            if (hasMultiple && e.key === 'ArrowRight') goNext();
        };
        window.addEventListener('keydown', onKey);
        return () => window.removeEventListener('keydown', onKey);
    }, [hasMultiple, goPrev, goNext, onClose]);

    const handleWheel = (e: React.WheelEvent) => {
        e.stopPropagation();
        setScale(prev => Math.max(0.5, Math.min(prev - e.deltaY * 0.005, 5)));
    };

    const handleMouseDown = (e: React.MouseEvent) => {
        e.stopPropagation();
        setIsDragging(true);
        setDragStart({ x: e.clientX - position.x, y: e.clientY - position.y });
    };

    const handleMouseMove = (e: React.MouseEvent) => {
        if (!isDragging) return;
        e.stopPropagation();
        setPosition({ x: e.clientX - dragStart.x, y: e.clientY - dragStart.y });
    };

    const handleMouseUp = (e: React.MouseEvent) => {
        e.stopPropagation();
        setIsDragging(false);
    };

    const zoomIn = (e: React.MouseEvent) => { e.stopPropagation(); setScale(p => Math.min(p + 0.5, 5)); };
    const zoomOut = (e: React.MouseEvent) => { e.stopPropagation(); setScale(p => Math.max(p - 0.5, 0.5)); };
    const resetZoom = (e: React.MouseEvent) => { e.stopPropagation(); setScale(1); setPosition({ x: 0, y: 0 }); };

    const btnStyle: React.CSSProperties = {
        background: 'rgba(255,255,255,0.1)', border: 'none', color: 'white', padding: '10px',
        borderRadius: '50%', cursor: 'pointer', display: 'flex', alignItems: 'center',
        justifyContent: 'center', transition: 'background 0.2s', backdropFilter: 'blur(4px)'
    };

    const navBtnStyle: React.CSSProperties = {
        position: 'absolute', top: '50%', transform: 'translateY(-50%)', zIndex: 12,
        background: 'rgba(15, 23, 42, 0.78)', border: '1px solid rgba(255,255,255,0.25)',
        color: 'white', width: '44px', height: '44px', borderRadius: '50%',
        cursor: 'pointer', display: 'flex', alignItems: 'center', justifyContent: 'center',
        backdropFilter: 'blur(4px)'
    };

    if (!activeImg) return null;

    return createPortal(
        <div
            style={{
                position: 'fixed', inset: 0, zIndex: 999999, background: 'rgba(15, 23, 42, 0.95)',
                display: 'flex', flexDirection: 'column', alignItems: 'center', justifyContent: 'center',
                backdropFilter: 'blur(8px)', overflow: 'hidden'
            }}
            onWheel={handleWheel}
            onMouseMove={handleMouseMove}
            onMouseUp={handleMouseUp}
            onMouseLeave={handleMouseUp}
            onClick={onClose}
        >
            <div
                style={{ position: 'absolute', top: '20px', right: '20px', display: 'flex', alignItems: 'center', gap: '10px', zIndex: 10 }}
                onClick={e => e.stopPropagation()}
                onMouseDown={e => e.stopPropagation()}
            >
                {hasMultiple && (
                    <span style={{ color: 'white', fontSize: '0.8rem', fontWeight: 700, background: 'rgba(255,255,255,0.12)', padding: '6px 12px', borderRadius: '999px' }}>
                        {currentIndex + 1} / {images.length}
                    </span>
                )}
                <button onClick={zoomOut} style={btnStyle} title="Zoom Out"><ZoomOut size={20} /></button>
                <button onClick={resetZoom} style={btnStyle} title="Reset Zoom"><Maximize size={20} /></button>
                <button onClick={zoomIn} style={btnStyle} title="Zoom In"><ZoomIn size={20} /></button>
                <div style={{ width: '1px', height: '24px', background: 'rgba(255,255,255,0.2)', margin: '0 5px' }} />
                <button onClick={onClose} style={{ ...btnStyle, background: 'rgba(239, 68, 68, 0.8)' }} title="Close"><X size={20} /></button>
            </div>

            {hasMultiple && (
                <>
                    <button
                        type="button"
                        style={{ ...navBtnStyle, left: '20px' }}
                        onClick={(e) => { e.stopPropagation(); goPrev(); }}
                        title="Previous image"
                    >
                        <ChevronLeft size={22} />
                    </button>
                    <button
                        type="button"
                        style={{ ...navBtnStyle, right: '20px' }}
                        onClick={(e) => { e.stopPropagation(); goNext(); }}
                        title="Next image"
                    >
                        <ChevronRight size={22} />
                    </button>
                </>
            )}

            <div
                style={{
                    transform: `translate(${position.x}px, ${position.y}px) scale(${scale})`,
                    transition: isDragging ? 'none' : 'transform 0.1s ease-out',
                    cursor: isDragging ? 'grabbing' : 'grab',
                    display: 'flex', flexDirection: 'column', alignItems: 'center'
                }}
                onMouseDown={handleMouseDown}
                onClick={e => e.stopPropagation()}
            >
                <img
                    src={activeImg.url}
                    alt={activeImg.caption || `Attachment ${currentIndex + 1}`}
                    crossOrigin="anonymous"
                    draggable={false}
                    style={{
                        maxWidth: '90vw',
                        maxHeight: '80vh',
                        objectFit: 'contain',
                        borderRadius: '8px',
                        boxShadow: '0 25px 50px -12px rgba(0, 0, 0, 0.5)',
                        pointerEvents: 'none'
                    }}
                />
                {activeImg.caption && (
                    <p style={{ color: 'white', marginTop: '15px', fontSize: '1rem', background: 'rgba(0,0,0,0.5)', padding: '8px 16px', borderRadius: '20px', pointerEvents: 'none' }}>
                        {activeImg.caption}
                    </p>
                )}
            </div>
            <div style={{ position: 'absolute', bottom: '20px', color: 'rgba(255,255,255,0.6)', fontSize: '0.8rem', pointerEvents: 'none', background: 'rgba(0,0,0,0.45)', padding: '6px 14px', borderRadius: '20px' }}>
                Scroll to zoom • Click and drag to pan{hasMultiple ? ' • Use ← / → arrows to switch images' : ''}
            </div>
        </div>,
        document.body
    );
};

/* ── AUTOMATIC QUILL V2 & KATEX READ-ONLY RENDERER ── */
const RichMathText: React.FC<{ html?: any; className?: string; style?: React.CSSProperties }> = ({ html, className, style }) => {
    const containerRef = useRef<HTMLDivElement>(null);
    const safeHtml = useMemo(() => normalizeQuillHtml(html), [html]);

    useLayoutEffect(() => {
        if (!containerRef.current) return;
        applyCleanProseStyles(containerRef.current);
    }, [safeHtml]);

    useEffect(() => {
        if (!containerRef.current || !safeHtml) return;

        // @ts-ignore
        import('katex/dist/contrib/auto-render.mjs')
            .then((module) => {
                if (containerRef.current) {
                    module.default(containerRef.current, {
                        delimiters: [
                            { left: '$$', right: '$$', display: true },
                            { left: '$', right: '$', display: false },
                            { left: '\\(', right: '\\)', display: false },
                            { left: '\\[', right: '\\]', display: true }
                        ],
                        throwOnError: false
                    });
                    applyCleanProseStyles(containerRef.current);
                }
            })
            .catch((err) => console.error('Failed to load KaTeX auto-render:', err));
    }, [safeHtml]);

    return (
        <div
            ref={containerRef}
            className={`sr-prose-view ${className || ''}`}
            style={{
                width: '100%',
                minWidth: 0,
                fontSize: '0.84rem',
                lineHeight: 1.55,
                ...style,
            }}
            dangerouslySetInnerHTML={{ __html: safeHtml }}
        />
    );
};

/* ── COLLAPSIBLE PROMPT / RICH TEXT WITH READ MORE / SHOW LESS TOGGLE ── */
const CollapsiblePrompt: React.FC<{
    html?: any;
    isPrintMode?: boolean;
    maxHeight?: number;
    fadeBg?: string;
    style?: React.CSSProperties;
    className?: string;
    children?: React.ReactNode;
}> = ({
    html,
    isPrintMode = false,
    maxHeight = 165,
    fadeBg = '#ffffff',
    style,
    className,
    children,
}) => {
        const [isExpanded, setIsExpanded] = useState(false);
        const [isOverflowing, setIsOverflowing] = useState(false);
        const contentRef = useRef<HTMLDivElement>(null);
        const safeHtml = cleanRichText(html);

        useEffect(() => {
            const el = contentRef.current;
            if (!el) return;

            const measure = () => {
                if (contentRef.current) {
                    setIsOverflowing(contentRef.current.scrollHeight > maxHeight + 24);
                }
            };

            measure();
            const ro = new ResizeObserver(measure);
            ro.observe(el);
            return () => ro.disconnect();
        }, [safeHtml, maxHeight, children]);

        const shouldCollapse = !isPrintMode && !isExpanded && isOverflowing;

        return (
            <div style={{ flex: 1, minWidth: 0, width: '100%' }}>
                <div style={{ position: 'relative' }}>
                    <div
                        ref={contentRef}
                        style={{
                            maxHeight: shouldCollapse ? `${maxHeight}px` : 'none',
                            overflow: shouldCollapse ? 'hidden' : 'visible',
                            transition: 'max-height 0.25s ease-out',
                        }}
                    >
                        {safeHtml && (
                            <RichMathText html={safeHtml} className={className} style={style} />
                        )}
                        {children}
                    </div>

                    {shouldCollapse && (
                        <div
                            style={{
                                position: 'absolute',
                                bottom: 0,
                                left: 0,
                                right: 0,
                                height: '52px',
                                background: `linear-gradient(to bottom, transparent, ${fadeBg})`,
                                pointerEvents: 'none',
                            }}
                        />
                    )}
                </div>

                {!isPrintMode && isOverflowing && (
                    <button
                        type="button"
                        className="no-print"
                        onClick={(e) => {
                            e.stopPropagation();
                            setIsExpanded(prev => !prev);
                        }}
                        style={{
                            marginTop: '6px',
                            background: '#f1f5f9',
                            border: '1px solid #cbd5e1',
                            color: '#073f4e',
                            padding: '3px 10px',
                            borderRadius: '4px',
                            fontSize: '0.72rem',
                            fontWeight: 700,
                            letterSpacing: '0.03em',
                            cursor: 'pointer',
                            display: 'inline-flex',
                            alignItems: 'center',
                            gap: '4px',
                        }}
                    >
                        {isExpanded ? <ChevronUp size={13} /> : <ChevronDown size={13} />}
                        {isExpanded ? 'Show Less' : 'Read More'}
                    </button>
                )}
            </div>
        );
    };

const renderResourceLinks = (links: any[]) => {
    if (!links || links.length === 0) return null;

    const getCategoryIcon = (category: string) => {
        switch (category) {
            case 'live': return <Globe size={15} color="#10b981" />;
            case 'github': return <Github size={15} color="#6366f1" />;
            case 'apk': return <Smartphone size={15} color="#f59e0b" />;
            case 'figma': return <Figma size={15} color="#ec4899" />;
            case 'doc': return <FileText size={15} color="#06b6d4" />;
            default: return <LinkIcon size={15} color="#64748b" />;
        }
    };

    return (
        <div style={{ marginTop: '0.85rem', marginBottom: '0.85rem', background: '#f8fafc', border: '1px solid #cbd5e1', borderRadius: '6px', padding: '0.85rem' }}>
            <div style={{ fontSize: '0.74rem', fontWeight: 'bold', color: '#334155', marginBottom: '8px', textTransform: 'uppercase', letterSpacing: '0.05em' }}>
                {'External Resources & Links'}
            </div>
            <div style={{ display: 'flex', flexDirection: 'column', gap: '6px' }}>
                {links.map((link: any, idx: number) => (
                    <div key={link.id || idx} style={{ display: 'flex', alignItems: 'center', gap: '8px', background: 'white', border: '1px solid #e2e8f0', padding: '6px 10px', borderRadius: '4px', flexWrap: 'wrap' }}>
                        {getCategoryIcon(link.category)}
                        <span style={{ fontSize: '0.8rem', fontWeight: 600, color: '#475569', minWidth: '140px' }}>{link.label}</span>
                        <a href={link.url} target="_blank" rel="noopener noreferrer" style={{ color: '#2563eb', fontSize: '0.8rem', textDecoration: 'none', display: 'flex', alignItems: 'center', gap: '4px', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                            {link.url} <ExternalLink size={12} />
                        </a>
                    </div>
                ))}
            </div>
        </div>
    );
};

/* ── MULTI-IMAGE CONTEXT RENDERER (SINGLE OR HORIZONTAL STRIP) ── */
const renderBlockImages = (
    block: any,
    onOpenGallery?: (images: Array<{ id?: string; url: string; caption?: string }>, index: number) => void
) => {
    const images: Array<{ id?: string; url: string; caption?: string }> =
        Array.isArray(block.images) && block.images.length > 0
            ? block.images
            : block.imageUrl
                ? [{ id: `img-${block.id}`, url: block.imageUrl, caption: block.imageCaption }]
                : [];

    if (images.length === 0) return null;

    if (images.length === 1) {
        const single = images[0];
        return (
            <div className="no-print" style={{ margin: '0.85rem 0', textAlign: 'center' }}>
                <div
                    style={{ cursor: onOpenGallery ? 'pointer' : 'default', position: 'relative', display: 'inline-block' }}
                    onClick={() => onOpenGallery?.(images, 0)}
                >
                    <img
                        src={single.url}
                        alt={single.caption || "Assessment attachment"}
                        style={{ maxWidth: '100%', maxHeight: '340px', borderRadius: '8px', border: '1px solid #e2e8f0', objectFit: 'contain', display: 'block', margin: '0 auto' }}
                    />
                    {onOpenGallery && (
                        <div style={{
                            position: 'absolute', top: '10px', right: '10px', background: 'rgba(15, 23, 42, 0.72)', color: 'white',
                            padding: '5px 9px', borderRadius: '4px', fontSize: '0.72rem', display: 'inline-flex', alignItems: 'center', gap: '5px',
                            backdropFilter: 'blur(4px)'
                        }}>
                            <Maximize size={13} /> Expand
                        </div>
                    )}
                </div>
                {single.caption && (
                    <p style={{ fontSize: '0.8rem', color: '#64748b', marginTop: '6px', fontStyle: 'italic' }}>
                        {single.caption}
                    </p>
                )}
            </div>
        );
    }

    return (
        <ReviewHorizontalStrip
            icon={<ImageIcon size={13} color="#0284c7" />}
            label={`Context Images (${images.length})`}
            itemCount={images.length}
        >
            {images.map((img, idx) => (
                <div
                    key={img.id || idx}
                    onClick={() => onOpenGallery?.(images, idx)}
                    style={{
                        flex: '0 0 235px',
                        width: '235px',
                        borderRadius: '8px',
                        overflow: 'hidden',
                        background: '#ffffff',
                        border: '1px solid #cbd5e1',
                        borderTop: '3px solid #0284c7',
                        display: 'flex',
                        flexDirection: 'column',
                        justifyContent: 'space-between',
                        cursor: onOpenGallery ? 'pointer' : 'default',
                        boxShadow: '0 1px 3px rgba(15, 23, 42, 0.06)'
                    }}
                >
                    <div style={{ position: 'relative', width: '100%', height: '132px', background: '#0f172a' }}>
                        <img
                            src={img.url}
                            alt={img.caption || `Context image ${idx + 1}`}
                            draggable={false}
                            style={{ width: '100%', height: '100%', objectFit: 'cover', display: 'block' }}
                        />
                        <span style={{
                            position: 'absolute', top: '8px', left: '8px',
                            background: 'rgba(15, 23, 42, 0.82)', color: '#ffffff',
                            padding: '2px 7px', borderRadius: '4px', fontSize: '0.68rem', fontWeight: 700
                        }}>
                            #{String(idx + 1).padStart(2, '0')}
                        </span>
                        {onOpenGallery && (
                            <span style={{
                                position: 'absolute', top: '8px', right: '8px',
                                background: 'rgba(15, 23, 42, 0.82)', color: '#ffffff',
                                padding: '4px 7px', borderRadius: '4px', fontSize: '0.68rem',
                                display: 'inline-flex', alignItems: 'center', gap: '4px'
                            }}>
                                <Maximize size={11} /> Expand
                            </span>
                        )}
                    </div>
                    <div style={{ padding: '8px 10px', fontSize: '0.78rem', color: img.caption ? '#334155' : '#94a3b8', fontStyle: img.caption ? 'normal' : 'italic', lineHeight: 1.35 }}>
                        {img.caption || `Figure ${idx + 1}`}
                    </div>
                </div>
            ))}
        </ReviewHorizontalStrip>
    );
};

/* ── MULTI-DOCUMENT RESOURCE RENDERER (SINGLE OR HORIZONTAL STRIP) ── */
const renderBlockFiles = (
    block: any,
    onOpenDocPreview?: (documents: PreviewDocumentItem[], index: number) => void
) => {
    const files: PreviewDocumentItem[] =
        Array.isArray(block.files) && block.files.length > 0
            ? block.files
            : block.fileUrl
                ? [{ id: `file-${block.id}`, url: block.fileUrl, name: block.fileName || "Download Starter File" }]
                : [];

    if (files.length === 0) return null;

    if (files.length === 1) {
        const single = files[0];
        const ext = (single.name.split('.').pop() || 'FILE').toUpperCase();
        return (
            <div className="no-print" style={{ margin: '0.85rem 0', padding: '10px 14px', background: '#f0fdf4', border: '1px solid #bbf7d0', borderRadius: '8px', display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: '12px', flexWrap: 'wrap' }}>
                <div
                    onClick={() => onOpenDocPreview?.(files, 0)}
                    style={{ display: 'flex', alignItems: 'center', gap: '10px', overflow: 'hidden', flex: 1, minWidth: '200px', cursor: onOpenDocPreview ? 'pointer' : 'default' }}
                >
                    <FileText size={18} color="#166534" style={{ flexShrink: 0 }} />
                    <div style={{ overflow: 'hidden' }}>
                        <span style={{ fontSize: '0.82rem', fontWeight: 'bold', color: '#14532d', display: 'block', textOverflow: 'ellipsis', overflow: 'hidden', whiteSpace: 'nowrap' }}>
                            {single.name}
                        </span>
                        <span style={{ fontSize: '0.72rem', color: '#15803d' }}>{ext} • Resource / Template provided for this task</span>
                    </div>
                </div>
                <div style={{ display: 'flex', alignItems: 'center', gap: '8px', flexShrink: 0 }}>
                    {onOpenDocPreview && (
                        <button
                            type="button"
                            onClick={() => onOpenDocPreview(files, 0)}
                            style={{ display: 'inline-flex', alignItems: 'center', gap: '6px', fontSize: '0.76rem', padding: '5px 11px', background: '#ffffff', color: '#073f4e', border: '1px solid #cbd5e1', borderRadius: '4px', fontWeight: 'bold', cursor: 'pointer' }}
                        >
                            <Eye size={13} /> View
                        </button>
                    )}
                    <a href={single.url} download={single.name} style={{ textDecoration: 'none', display: 'inline-flex', alignItems: 'center', gap: '6px', fontSize: '0.76rem', padding: '5px 12px', background: '#166534', color: 'white', borderRadius: '4px', fontWeight: 'bold' }}>
                        <UploadCloud size={13} style={{ transform: 'rotate(180deg)' }} /> Download File
                    </a>
                </div>
            </div>
        );
    }

    return (
        <ReviewHorizontalStrip
            icon={<FileText size={13} color="#166534" />}
            label={`Reference Documents & Starter Files (${files.length})`}
            itemCount={files.length}
        >
            {files.map((fileItem, idx) => {
                const ext = (fileItem.name.split('.').pop() || 'FILE').toUpperCase();
                const isPdf = ext === 'PDF';
                const isSheet = ['XLS', 'XLSX', 'CSV'].includes(ext);

                return (
                    <div
                        key={fileItem.id || idx}
                        title={fileItem.name}
                        onClick={() => onOpenDocPreview?.(files, idx)}
                        style={{
                            flex: '0 0 250px',
                            width: '250px',
                            padding: '12px',
                            borderRadius: '8px',
                            background: '#ffffff',
                            border: '1px solid #cbd5e1',
                            borderTop: '3px solid #16a34a',
                            display: 'flex',
                            flexDirection: 'column',
                            justifyContent: 'space-between',
                            gap: '10px',
                            cursor: onOpenDocPreview ? 'pointer' : 'default'
                        }}
                    >
                        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: '8px' }}>
                            <span style={{ fontSize: '0.68rem', fontWeight: 700, color: '#64748b' }}>
                                #{String(idx + 1).padStart(2, '0')}
                            </span>
                            <span style={{
                                display: 'inline-flex', alignItems: 'center', gap: '4px',
                                padding: '2px 7px', borderRadius: '4px', fontSize: '0.65rem', fontWeight: 700,
                                background: isPdf ? '#fef2f2' : isSheet ? '#dcfce7' : '#e0f2fe',
                                color: isPdf ? '#b91c1c' : isSheet ? '#166534' : '#0369a1',
                                border: `1px solid ${isPdf ? '#fecaca' : isSheet ? '#bbf7d0' : '#bae6fd'}`
                            }}>
                                <FileText size={10} /> {ext}
                            </span>
                        </div>

                        <div style={{
                            fontSize: '0.82rem', fontWeight: 700, color: '#0f172a', lineHeight: 1.35,
                            display: '-webkit-box', WebkitLineClamp: 2, WebkitBoxOrient: 'vertical',
                            overflow: 'hidden', wordBreak: 'break-word'
                        }}>
                            {fileItem.name}
                        </div>

                        <div
                            onClick={(e) => e.stopPropagation()}
                            style={{ paddingTop: '8px', borderTop: '1px solid #e2e8f0', display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}
                        >
                            <a
                                href={fileItem.url}
                                download={fileItem.name}
                                style={{
                                    display: 'inline-flex', alignItems: 'center', gap: '5px',
                                    fontSize: '0.75rem', fontWeight: 700, color: '#166534', textDecoration: 'none'
                                }}
                            >
                                <UploadCloud size={13} style={{ transform: 'rotate(180deg)' }} /> Download
                            </a>
                            <button
                                type="button"
                                onClick={() => onOpenDocPreview?.(files, idx)}
                                style={{
                                    display: 'inline-flex', alignItems: 'center', gap: '4px',
                                    fontSize: '0.75rem', fontWeight: 700, color: '#0284c7',
                                    background: 'transparent', border: 'none', padding: 0, cursor: 'pointer'
                                }}
                            >
                                <Eye size={12} /> View
                            </button>
                        </div>
                    </div>
                );
            })}
        </ReviewHorizontalStrip>
    );
};

const ExpandableInfoBlock: React.FC<{
    block: any;
    isPrintMode: boolean;
    onOpenGallery?: (images: Array<{ id?: string; url: string; caption?: string }>, index: number) => void;
    onOpenDocPreview?: (documents: PreviewDocumentItem[], index: number) => void;
}> = ({ block, isPrintMode, onOpenGallery, onOpenDocPreview }) => {
    return (
        <div className="sr-q-card" style={{ borderLeft: '4px solid #0ea5e9', background: '#f0f9ff', padding: '1rem 1.25rem', marginBottom: '1.25rem', borderRadius: '6px' }}>
            <div style={{ display: 'flex', alignItems: 'center', gap: '8px', color: '#0284c7', fontWeight: 'bold', marginBottom: '8px', fontSize: '0.82rem', textTransform: 'uppercase', letterSpacing: '0.05em' }}>
                <Info size={15} /> {block.title || 'Reading Material'}
            </div>
            <CollapsiblePrompt
                html={block.content}
                isPrintMode={isPrintMode}
                maxHeight={175}
                fadeBg="#f0f9ff"
                style={{ color: '#0c4a6e', fontSize: '0.83rem' }}
            >
                {renderBlockImages(block, onOpenGallery)}
                {renderBlockFiles(block, onOpenDocPreview)}
            </CollapsiblePrompt>
        </div>
    );
};

const ReviewAxisGraph: React.FC<{ block: any; learnerAns: any }> = ({ learnerAns }) => {
    const containerRef = useRef<HTMLDivElement>(null);
    const canvasRef = useRef<HTMLCanvasElement>(null);
    const planeRef = useRef<CartesianPlane | null>(null);

    useEffect(() => {
        if (!canvasRef.current) return;

        const plane = new CartesianPlane(canvasRef.current, {
            stepSequences: [1, 2, 5],
            autoFit: false,
        });
        planeRef.current = plane;

        const ro = new ResizeObserver(() => {
            plane.resize();
        });
        if (containerRef.current) {
            ro.observe(containerRef.current);
        }

        return () => {
            ro.disconnect();
            plane.destroy();
            planeRef.current = null;
        };
    }, []);

    useEffect(() => {
        const plane = planeRef.current;
        if (!plane) return;

        plane.clear();
        const allCoords: { x: number; y: number }[] = [];

        const pointsList = learnerAns?.points || [];
        const shapesList = learnerAns?.shapes || [];

        pointsList.forEach((p: any, i: number) => {
            const px = parseFloat(String(p.x));
            const py = parseFloat(String(p.y));
            if (!isNaN(px) && !isNaN(py)) {
                allCoords.push({ x: px, y: py });
                const color = POINT_COLORS[i % POINT_COLORS.length];
                plane.addPoint(px, py, color, `(${px}, ${py})`, true, 5);
            }
        });

        shapesList.forEach((shape: any) => {
            const shapeCoords: { x: number; y: number }[] = [];
            shape.points?.forEach((p: any) => {
                const px = parseFloat(String(p.x));
                const py = parseFloat(String(p.y));
                if (!isNaN(px) && !isNaN(py)) {
                    shapeCoords.push({ x: px, y: py });
                    allCoords.push({ x: px, y: py });
                }
            });

            if (shapeCoords.length > 0) {
                plane.addPolygon(shapeCoords, `${shape.color}1f`, shape.color, 2);
                shapeCoords.forEach((coord) => {
                    plane.addPoint(coord.x, coord.y, shape.color, `(${coord.x}, ${coord.y})`, false, 5);
                });
            }
        });

        if (allCoords.length > 0) {
            setTimeout(() => {
                planeRef.current?.animateToFit(allCoords);
            }, 100);
        } else {
            setTimeout(() => {
                planeRef.current?.animateToFit([{ x: -10, y: -10 }, { x: 10, y: 10 }], 0);
            }, 50);
        }
    }, [learnerAns]);

    return (
        <div ref={containerRef} style={{ position: 'relative', width: '100%', height: '420px', border: '1px solid #cbd5e1', background: '#ffffff', borderRadius: '6px', overflow: 'hidden' }}>
            <canvas ref={canvasRef} style={{ display: 'block', width: '100%', height: '100%' }} />
        </div>
    );
};

// REAL-TIME CODE SANDBOX REVIEW COMPONENT WITH DIRECT STORAGE FETCHING
const ReviewCodeSandbox: React.FC<{ block: any; learnerAns: any; submissionId: string }> = ({ block, learnerAns, submissionId }) => {
    const [snapshot, setSnapshot] = useState<any>(null);
    const [isLoading, setIsLoading] = useState<boolean>(true);
    const [isBooted, setIsBooted] = useState<boolean>(false);

    const codePayload = useMemo(() => {
        if (!learnerAns) return null;
        if (typeof learnerAns === 'object' && learnerAns.codeData) return learnerAns.codeData;
        return learnerAns;
    }, [learnerAns]);

    const storagePath = codePayload?.storagePath;
    const inlineSnapshot = codePayload?.snapshot;
    const lastSavedAt = codePayload?.lastSavedAt;

    useEffect(() => {
        if (!isBooted) return;

        let isMounted = true;
        setIsLoading(true);

        const loadLearnerCode = async () => {
            if (storagePath) {
                try {
                    const storage = getStorage();
                    const jsonRef = fbStorageRef(storage, storagePath);
                    const buffer = await getBytes(jsonRef);
                    const jsonStr = new TextDecoder().decode(buffer);
                    const files = JSON.parse(jsonStr);
                    if (isMounted) {
                        setSnapshot(files);
                    }
                } catch (err) {
                    console.error(`Failed to download Storage snapshot for block [${block.id}]:`, err);
                } finally {
                    if (isMounted) setIsLoading(false);
                }
            } else if (inlineSnapshot) {
                if (isMounted) {
                    const parsed = typeof inlineSnapshot === 'string' ? JSON.parse(inlineSnapshot) : inlineSnapshot;
                    setSnapshot(parsed);
                    setIsLoading(false);
                }
            } else {
                if (isMounted) {
                    setSnapshot(null);
                    setIsLoading(false);
                }
            }
        };

        loadLearnerCode();

        return () => {
            isMounted = false;
        };
    }, [block.id, storagePath, inlineSnapshot, lastSavedAt, isBooted]);

    if (!isBooted) {
        return (
            <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'center', justifyContent: 'center', padding: '2.25rem', background: '#f8fafc', border: '1px dashed #cbd5e1', borderRadius: '8px', color: '#64748b', gap: '8px' }}>
                <Code size={28} color="#94a3b8" />
                <p style={{ margin: 0, fontSize: '0.86rem', fontWeight: 'bold', color: '#334155' }}>Facilitator Code Preview is Paused</p>
                <p style={{ margin: '0 0 8px 0', fontSize: '0.78rem', textAlign: 'center', maxWidth: '400px' }}>This button boots the IDE on <strong>YOUR</strong> screen to inspect learner code. Use the Network Control switch above to unlock the Learner's screen in real-time.</p>
                <button
                    onClick={() => setIsBooted(true)}
                    style={{ background: '#3b82f6', color: 'white', padding: '7px 14px', borderRadius: '6px', border: 'none', display: 'flex', alignItems: 'center', gap: '6px', cursor: 'pointer', fontWeight: 'bold', fontSize: '0.8rem', boxShadow: '0 2px 4px rgba(59,130,246,0.3)' }}
                >
                    <Play size={13} /> Boot Facilitator Preview (Local)
                </button>
            </div>
        );
    }

    if (isLoading) {
        return (
            <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'center', justifyContent: 'center', padding: '2.5rem', background: '#1e293b', borderRadius: '8px', color: '#94a3b8', gap: '10px' }}>
                <Loader2 size={22} className="animate-spin" />
                <p style={{ margin: 0, fontSize: '0.82rem' }}>Retrieving learner's code snapshot from cloud storage...</p>
            </div>
        );
    }

    const mappedLearnerAns = snapshot
        ? { ...(codePayload || {}), storagePath: undefined, snapshot }
        : learnerAns;

    return (
        <div style={{ height: '600px', width: '100%', border: '1px solid #cbd5e1', borderRadius: '6px', overflow: 'hidden' }}>
            <CodeSandboxPlayer
                block={block}
                learnerAns={mappedLearnerAns}
                readOnly={true}
                submissionId={submissionId}
            />
        </div>
    );
};

export const RenderBlocks: React.FC<RenderBlocksProps> = (props) => {
    const {
        isSECAM,
        assessment, submission, facBreakdown, assBreakdown, modBreakdown,
        activeTabs, setActiveTabs, sectionTotals,
        isPrintMode, canFacilitatorMark, canGrade, canModerate,
        isFacDone, isAssDone, isModDone, isMentor, isWorkplaceModule,
        savedFacRole, facReadOnlyLabel,
        handleVisualMark, handleScoreChange, handleFeedbackChange,
        handleCriterionChange, handleActivityStatusChange, handleActivityCommentChange,
        handleGlobalChecklistChange, handleSetToNow
    } = props;

    const [expandedGraphMemos, setExpandedGraphMemos] = useState<Record<string, boolean>>({});
    const [togglingIDE, setTogglingIDE] = useState<string | null>(null);
    const [expandedGallery, setExpandedGallery] = useState<{
        images: Array<{ id?: string; url: string; caption?: string }>;
        initialIndex: number;
    } | null>(null);
    const [previewDocsState, setPreviewDocsState] = useState<{
        documents: PreviewDocumentItem[];
        initialIndex: number;
    } | null>(null);

    const openGallery = useCallback(
        (images: Array<{ id?: string; url: string; caption?: string }>, initialIndex = 0) => {
            setExpandedGallery({ images, initialIndex });
        },
        []
    );

    const openDocPreview = useCallback(
        (documents: PreviewDocumentItem[], initialIndex = 0) => {
            setPreviewDocsState({ documents, initialIndex });
        },
        []
    );

    const toggleGraphMemo = (blockId: string) => {
        setExpandedGraphMemos(prev => ({ ...prev, [blockId]: !prev[blockId] }));
    };

    const handleNetworkIDEToggle = async (blockId: string, currentState: boolean) => {
        if (!submission?.id) return;
        setTogglingIDE(blockId);
        try {
            const dbInstance = getFirestore();
            const subRef = doc(dbInstance, 'learner_submissions', submission.id);
            const nextState = !currentState;

            await updateDoc(subRef, {
                [`ideUnlocks.${blockId}`]: nextState,
                lastStaffEditAt: new Date().toISOString()
            });
        } catch {
            try {
                const dbInstance = getFirestore();
                const subRef = doc(dbInstance, 'learner_submissions', submission.id);
                await setDoc(subRef, {
                    ideUnlocks: { [blockId]: !currentState },
                    lastStaffEditAt: new Date().toISOString()
                }, { merge: true });
            } catch (e) {
                console.error("Failed to toggle IDE network access:", e);
            }
        } finally {
            setTogglingIDE(null);
        }
    };

    const renderNetworkIDEToggleUI = (block: any) => {
        const hasIDE = block.type === 'code_sandbox' || (['task', 'checklist', 'qcto_workplace'].includes(block.type) && block.allowCode !== false);
        if (!hasIDE || isPrintMode) return null;

        const isUnlocked = submission?.ideUnlocks?.[block.id] === true;
        const isProcessing = togglingIDE === block.id;

        return (
            <div className="no-print" style={{ marginBottom: '0.85rem', background: isUnlocked ? '#eff6ff' : '#f8fafc', border: isUnlocked ? '1px solid #bfdbfe' : '1px dashed #cbd5e1', borderRadius: '6px', padding: '10px 12px', display: 'flex', alignItems: 'center', justifyContent: 'space-between', flexWrap: 'wrap', gap: '10px' }}>
                <div style={{ display: 'flex', alignItems: 'center', gap: '10px' }}>
                    <div style={{ background: isUnlocked ? '#dbeafe' : '#e2e8f0', padding: '7px', borderRadius: '8px' }}>
                        <Code size={16} color={isUnlocked ? '#2563eb' : '#64748b'} />
                    </div>
                    <div>
                        <div style={{ fontSize: '0.8rem', fontWeight: 'bold', color: isUnlocked ? '#1e3a8a' : '#334155' }}>Network IDE Access (Remote Control)</div>
                        <div style={{ fontSize: '0.72rem', color: '#64748b', marginTop: '1px' }}>Remotely unlock the Live IDE on the learner's screen in real-time.</div>
                    </div>
                </div>
                <button
                    type="button"
                    disabled={isProcessing}
                    onClick={() => handleNetworkIDEToggle(block.id, isUnlocked)}
                    style={{ display: 'flex', alignItems: 'center', gap: '6px', background: isUnlocked ? '#2563eb' : 'white', color: isUnlocked ? 'white' : '#475569', padding: '5px 11px', borderRadius: '20px', border: isUnlocked ? '1px solid #2563eb' : '1px solid #cbd5e1', cursor: isProcessing ? 'wait' : 'pointer', fontWeight: 'bold', fontSize: '0.76rem', transition: 'all 0.2s ease' }}
                >
                    {isProcessing ? <Loader2 size={13} className="animate-spin" /> : (isUnlocked ? <CheckCircle size={13} /> : <Lock size={13} />)}
                    {isUnlocked ? 'Unlocked for Learner' : 'Unlock for Learner'}
                </button>
            </div>
        );
    };

    const getStatusLabel = (status: CompetencyStatus, roleType: 'mentor' | 'facilitator' | 'assessor' | 'mod', isWP: boolean) => {
        if (!status) return 'Not Reviewed';
        const str = String(status).toUpperCase();
        if (str === 'HC' || str === '4') return 'Highly Competent (HC)';
        if (str === 'C' || str === '3') {
            if (roleType === 'mentor') return isWP ? 'Verified ✓' : 'Observed ✓';
            return 'Competent (C)';
        }
        if (str === 'DEV' || str === '2') return 'Developing (DEV)';
        if (str === 'NYC' || str === '1') {
            if (roleType === 'mentor') return isWP ? 'Not Verified ✗' : 'Not Observed ✗';
            return 'Not Yet Competent (NYC)';
        }
        return status as string;
    };

    let qNum = 0;

    if (!assessment?.blocks || !Array.isArray(assessment.blocks)) return null;

    return (
        <>
            <style>{`
                html body .sr-root .sr-prose-view,
                html body .sr-root .sr-prose-view * {
                    word-break: normal !important;
                    overflow-wrap: break-word !important;
                    word-wrap: break-word !important;
                    line-break: auto !important;
                    hyphens: none !important;
                    -webkit-hyphens: none !important;
                }
                html body .sr-root .sr-prose-view strong,
                html body .sr-root .sr-prose-view b,
                html body .sr-root .sr-prose-view strong *,
                html body .sr-root .sr-prose-view b * {
                    font-weight: 700 !important;
                }
                html body .sr-root .sr-prose-view em,
                html body .sr-root .sr-prose-view i,
                html body .sr-root .sr-prose-view em *,
                html body .sr-root .sr-prose-view i * {
                    font-style: italic !important;
                }
                html body .sr-root .sr-prose-view u {
                    text-decoration: underline !important;
                }
                html body .sr-root .sr-prose-view s,
                html body .sr-root .sr-prose-view strike,
                html body .sr-root .sr-prose-view del {
                    text-decoration: line-through !important;
                }
                html body .sr-root .sr-prose-view ul {
                    display: block !important;
                    list-style: disc outside none !important;
                    list-style-type: disc !important;
                    padding-left: 1.6rem !important;
                    margin: 0.35rem 0 0.65rem 0 !important;
                    overflow: visible !important;
                }
                html body .sr-root .sr-prose-view ol {
                    display: block !important;
                    list-style: decimal outside none !important;
                    list-style-type: decimal !important;
                    padding-left: 1.6rem !important;
                    margin: 0.35rem 0 0.65rem 0 !important;
                    overflow: visible !important;
                }
                html body .sr-root .sr-prose-view ul > li {
                    display: list-item !important;
                    list-style: disc outside none !important;
                    list-style-type: disc !important;
                    overflow: visible !important;
                }
                html body .sr-root .sr-prose-view ol > li {
                    display: list-item !important;
                    list-style: decimal outside none !important;
                    list-style-type: decimal !important;
                    overflow: visible !important;
                }
                html body .sr-root .sr-prose-view li::before {
                    content: none !important;
                    display: none !important;
                }
                html body .sr-root .sr-prose-view ul > li::marker {
                    content: "•  " !important;
                    color: #073f4e !important;
                    font-size: 0.95em !important;
                    font-weight: 700 !important;
                }
                html body .sr-root .sr-prose-view ol > li::marker {
                    content: counter(list-item) ". " !important;
                    color: #073f4e !important;
                    font-size: 0.85rem !important;
                    font-weight: 700 !important;
                }
                html body .sr-root .sr-prose-view .ql-align-center { text-align: center !important; }
                html body .sr-root .sr-prose-view .ql-align-right { text-align: right !important; }
                html body .sr-root .sr-prose-view .ql-align-justify { text-align: justify !important; }
                html body .sr-root .sr-prose-view blockquote {
                    border-left: 3px solid #cbd5e1 !important;
                    padding-left: 0.75rem !important;
                    margin: 0.45rem 0 !important;
                    color: #475569 !important;
                    font-style: italic !important;
                }
                html body .sr-root .sr-prose-view pre,
                html body .sr-root .sr-prose-view .ql-code-block-container {
                    background: #0f172a !important;
                    color: #e2e8f0 !important;
                    padding: 0.65rem 0.85rem !important;
                    border-radius: 5px !important;
                    font-family: monospace !important;
                    font-size: 0.78rem !important;
                    overflow-x: auto !important;
                    margin: 0.45rem 0 !important;
                    white-space: pre-wrap !important;
                }
                html body .sr-root .sr-prose-view code {
                    background: #f1f5f9 !important;
                    color: #0f172a !important;
                    padding: 1px 5px !important;
                    border-radius: 3px !important;
                    font-family: monospace !important;
                    font-size: 0.8rem !important;
                }
            `}</style>

            {expandedGallery && (
                <ReviewFullscreenImageModal
                    images={expandedGallery.images}
                    initialIndex={expandedGallery.initialIndex}
                    onClose={() => setExpandedGallery(null)}
                />
            )}

            {previewDocsState && (
                <DocumentPreviewModal
                    documents={previewDocsState.documents}
                    initialIndex={previewDocsState.initialIndex}
                    onClose={() => setPreviewDocsState(null)}
                />
            )}

            {assessment.blocks.map((block: any) => {
                if (block.type === 'section') {
                    const totals = sectionTotals[block.id];
                    return (
                        <div key={(isPrintMode ? 'print-' : '') + block.id} className="sr-section-title-wrap" style={{ display: 'flex', flexDirection: 'column', gap: '8px', borderBottom: '2px solid #e2e8f0', marginBottom: '1.25rem', paddingBottom: '0.85rem' }}>
                            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                                <h2 className="sr-section-title" style={{ color: '#073f4e', margin: 0, border: 'none', padding: 0, fontSize: '1.05rem' }}>{block.title}</h2>
                                {isAssDone && totals && totals.total > 0 && (
                                    <span className="no-print" style={{ fontSize: '0.78rem', background: '#f1f5f9', color: '#64748b', padding: '4px 10px', display: 'flex', alignItems: 'center', gap: '5px', fontFamily: 'var(--font-heading)', letterSpacing: '0.06em', borderRadius: '4px', fontWeight: 'bold' }}>
                                        <BarChart size={14} /> {totals.awarded}/{totals.total}
                                    </span>
                                )}
                            </div>
                            {block.content && (
                                <CollapsiblePrompt
                                    html={block.content}
                                    isPrintMode={isPrintMode}
                                    maxHeight={150}
                                    fadeBg="#ffffff"
                                    style={{ color: '#334155', fontSize: '0.84rem' }}
                                />
                            )}
                            {renderBlockImages(block, openGallery)}
                            {renderBlockFiles(block, openDocPreview)}
                        </div>
                    );
                }

                if (block.type === 'info') {
                    return (
                        <ExpandableInfoBlock
                            key={(isPrintMode ? 'print-' : '') + block.id}
                            block={block}
                            isPrintMode={isPrintMode}
                            onOpenGallery={openGallery}
                            onOpenDocPreview={openDocPreview}
                        />
                    );
                }

                if (['mcq', 'text', 'task', 'checklist', 'logbook', 'qcto_workplace', 'code_sandbox', 'mathpad', 'graph'].includes(block.type)) {
                    qNum++;

                    const learnerAns = submission.answers?.[block.id];

                    const maxM = block.marks || 0;

                    const fData = facBreakdown[block.id] || { score: 0, feedback: '', isCorrect: null, criteriaResults: [], activityResults: [] };
                    const aData = assBreakdown[block.id] || { score: 0, feedback: '', isCorrect: null, criteriaResults: [], activityResults: [] };
                    const mData = modBreakdown[block.id] || { score: 0, feedback: '', isCorrect: null, criteriaResults: [], activityResults: [] };

                    let activeInkColor = 'blue';
                    let activeData = fData;
                    let isActiveRole = false;

                    if (canFacilitatorMark) { activeInkColor = 'blue'; activeData = fData; isActiveRole = true; }
                    else if (canGrade) { activeInkColor = 'red'; activeData = aData; isActiveRole = true; }
                    else if (canModerate) { activeInkColor = 'green'; activeData = mData; isActiveRole = true; }
                    else {
                        if (isModDone) { activeInkColor = 'green'; activeData = mData; }
                        else if (isAssDone) { activeInkColor = 'red'; activeData = aData; }
                        else { activeInkColor = 'blue'; activeData = fData; }
                    }

                    const renderFacReadOnly = (isFacDone || fData?.feedback || fData?.score > 0) && (!canFacilitatorMark || isPrintMode);
                    const renderAssReadOnly = (isAssDone || aData?.feedback || aData?.score > 0) && (!canGrade || isPrintMode);
                    const renderModReadOnly = (isModDone || mData?.feedback) && (!canModerate || isPrintMode);

                    const mentorActiveOnScorableBlock = isMentor && canFacilitatorMark && ['mcq', 'text', 'task', 'code_sandbox', 'mathpad', 'graph'].includes(block.type);

                    let decData = activeData;
                    let isDeclarationInteractive = isActiveRole;
                    if (canModerate) {
                        decData = isWorkplaceModule ? fData : aData;
                        isDeclarationInteractive = false;
                    } else if (canGrade && isWorkplaceModule) {
                        decData = fData;
                        isDeclarationInteractive = false;
                    }

                    const renderReadOnlyLayers = () => (
                        <div style={{ display: 'flex', flexDirection: 'column', gap: '0.5rem', marginBottom: (!isPrintMode && isActiveRole) ? '1rem' : '0' }}>
                            {renderFacReadOnly && (
                                <div style={{ background: '#eff6ff', padding: '0.75rem', borderRadius: '4px' }}>
                                    <div style={{ color: '#0284c7', fontSize: '0.7rem', textTransform: 'uppercase', fontWeight: 'bold', marginBottom: '4px' }}>
                                        <Info size={13} /> {facReadOnlyLabel}
                                    </div>
                                    <div style={{ color: '#0369a1', fontSize: '0.84rem', whiteSpace: 'pre-wrap', wordBreak: 'normal', overflowWrap: 'break-word' }}>
                                        {savedFacRole !== 'mentor' && !isWorkplaceModule && (
                                            <span style={{ fontWeight: 'bold', marginRight: '6px' }}>[{fData.score ?? 0}/{maxM}]</span>
                                        )}
                                        {fData.feedback || <em style={{ opacity: 0.7 }}>No specific {savedFacRole === 'mentor' ? 'supervisor comments' : 'coaching'} provided.</em>}
                                    </div>
                                </div>
                            )}
                            {renderAssReadOnly && (
                                <div style={{ background: '#fef2f2', padding: '0.75rem', borderRadius: '4px' }}>
                                    <div style={{ color: '#b91c1c', fontSize: '0.7rem', textTransform: 'uppercase', fontWeight: 'bold', marginBottom: '4px' }}><AwardIcon size={13} /> Assessor Grade</div>
                                    <div style={{ color: '#991b1b', fontSize: '0.84rem', whiteSpace: 'pre-wrap', wordBreak: 'normal', overflowWrap: 'break-word' }}>
                                        {!isWorkplaceModule && <span style={{ fontWeight: 'bold', marginRight: '6px' }}>[{aData.score ?? 0}/{maxM}]</span>}
                                        {aData.feedback || <em style={{ opacity: 0.7 }}>No specific feedback provided.</em>}
                                    </div>
                                </div>
                            )}
                            {renderModReadOnly && (
                                <div style={{ background: '#f0fdf4', padding: '0.75rem', borderRadius: '4px' }}>
                                    <div style={{ color: '#15803d', fontSize: '0.7rem', textTransform: 'uppercase', fontWeight: 'bold', marginBottom: '4px' }}><ShieldCheck size={13} /> Moderator QA</div>
                                    <div style={{ color: '#16a34a', fontSize: '0.84rem', whiteSpace: 'pre-wrap', wordBreak: 'normal', overflowWrap: 'break-word' }}>
                                        {!isWorkplaceModule && <span style={{ fontWeight: 'bold', marginRight: '6px' }}>[{mData.score ?? 0}/{maxM}]</span>}
                                        {mData.feedback || <em style={{ opacity: 0.7 }}>No QA feedback provided.</em>}
                                    </div>
                                </div>
                            )}
                        </div>
                    );

                    const renderActiveGradeControls = (blockId: string) => {
                        if (canModerate && isWorkplaceModule) {
                            return (
                                <div>
                                    <div style={{ background: '#f0fdf4', border: '1px solid #bbf7d0', borderRadius: '6px', padding: '1rem', marginTop: '1rem' }}>
                                        <div style={{ display: 'flex', alignItems: 'center', gap: '6px', marginBottom: '8px', color: '#15803d', fontWeight: 'bold', fontSize: '0.8rem', textTransform: 'uppercase' }}>
                                            <ShieldCheck size={14} /> Moderator QA Notes
                                        </div>
                                        <textarea
                                            className="sr-feedback-input"
                                            rows={2}
                                            style={{ width: '100%', color: 'green', fontStyle: 'italic', padding: '8px', border: '1px solid #bbf7d0', borderRadius: '4px', resize: 'vertical', background: 'white' }}
                                            placeholder="Moderator Green Pen QA notes for this item (optional)..."
                                            value={activeData.feedback || ''}
                                            onChange={e => handleFeedbackChange(blockId, e.target.value)}
                                        />
                                    </div>
                                </div>
                            );
                        }

                        if (mentorActiveOnScorableBlock) {
                            return (
                                <div>
                                    <div style={{ background: '#eff6ff', border: '1px solid #bfdbfe', borderRadius: '6px', padding: '1rem', marginTop: '1rem' }}>
                                        <div style={{ display: 'flex', alignItems: 'center', gap: '6px', marginBottom: '8px', color: '#1d4ed8', fontWeight: 'bold', fontSize: '0.8rem', textTransform: 'uppercase' }}>
                                            <ShieldCheck size={14} /> Supervisor Observation Comments
                                        </div>
                                        <textarea
                                            className="sr-feedback-input"
                                            rows={2}
                                            style={{ width: '100%', color: 'blue', fontStyle: 'italic', padding: '8px', border: '1px solid #bfdbfe', borderRadius: '4px', resize: 'vertical', background: 'white' }}
                                            placeholder="Add any supervisor observation notes for this item (optional)..."
                                            value={activeData.feedback || ''}
                                            onChange={e => handleFeedbackChange(blockId, e.target.value)}
                                        />
                                    </div>
                                </div>
                            );
                        }

                        return (
                            <div>
                                <div className="sr-score-input-wrap" style={{ display: 'flex', alignItems: 'center', gap: '8px', marginBottom: '10px' }}>
                                    <label style={{ color: '#0f172a', fontWeight: 'bold', fontSize: '0.85rem' }}>Total Marks Awarded for this block:</label>
                                    <input
                                        type="number"
                                        className="sr-score-input"
                                        style={{ color: activeInkColor, width: '60px', padding: '4px 8px', border: `1px solid ${activeInkColor}`, borderRadius: '4px', textAlign: 'center', fontWeight: 'bold' }}
                                        value={activeData.score ?? 0}
                                        onChange={e => handleScoreChange(blockId, parseInt(e.target.value) || 0, maxM)}
                                    />
                                    <span style={{ color: '#0f172a', fontWeight: 'bold' }}>/ {maxM}</span>
                                </div>
                                <div className="sr-feedback-wrap" style={{ display: 'flex', alignItems: 'flex-start', gap: '8px' }}>
                                    <Edit3 size={16} color={activeInkColor} style={{ marginTop: '6px' }} />
                                    <textarea
                                        className="sr-feedback-input"
                                        rows={2}
                                        style={{ width: '100%', color: activeInkColor, fontStyle: 'italic', padding: '8px', border: '1px solid #e2e8f0', borderRadius: '4px', resize: 'vertical' }}
                                        placeholder={canModerate ? "Moderator Green Pen QA Notes..." : canGrade ? "Assessor Red Pen feedback..." : "Facilitator Blue Pen feedback..."}
                                        value={activeData.feedback || ''}
                                        onChange={e => handleFeedbackChange(blockId, e.target.value)}
                                    />
                                </div>
                            </div>
                        );
                    };

                    if (block.type === 'graph') {
                        return (
                            <div key={block.id} className="sr-q-card" style={{ borderTop: '4px solid black', marginBottom: '1.75rem' }}>
                                <div className="sr-q-header">
                                    <div style={{ display: 'flex', alignItems: 'flex-start', gap: '10px', width: '100%' }}>
                                        <span className="sr-q-num" style={{ background: '#ccfbf1', color: '#0f766e', flexShrink: 0 }}>PLOT</span>
                                        <CollapsiblePrompt
                                            html={block.question}
                                            isPrintMode={isPrintMode}
                                            maxHeight={150}
                                            fadeBg="#ffffff"
                                            style={{ color: '#073f4e', fontWeight: 600, fontSize: '0.85rem', margin: 0 }}
                                        />
                                    </div>
                                    {!isPrintMode && isActiveRole && !isMentor && !(canModerate && isWorkplaceModule) && (
                                        <div className="sr-visual-mark" style={{ flexShrink: 0, marginLeft: '10px' }}>
                                            <button onClick={() => handleVisualMark(block.id, true, maxM)} className="sr-mark-btn" style={activeData.isCorrect === true ? { color: activeInkColor, border: `1px solid ${activeInkColor}`, background: 'white' } : {}} title="Mark Correct"><Check size={20} /></button>
                                            <button onClick={() => handleVisualMark(block.id, false, maxM)} className="sr-mark-btn" style={activeData.isCorrect === false ? { color: activeInkColor, border: `1px solid ${activeInkColor}`, background: 'white' } : {}} title="Mark Incorrect"><X size={20} /></button>
                                        </div>
                                    )}
                                </div>
                                <div className="sr-q-body">
                                    {renderBlockImages(block, openGallery)}
                                    {renderBlockFiles(block, openDocPreview)}

                                    <div className="sr-answer-box">
                                        <div className="sr-answer-label" style={{ color: 'black', marginBottom: '8px', display: 'flex', alignItems: 'center', gap: '4px' }}>
                                            <BarChart size={14} /> Learner's Plotted Cartesian Graph:
                                        </div>
                                        <ReviewAxisGraph block={block} learnerAns={learnerAns} />
                                    </div>

                                    {(block.memoGraph?.points?.length > 0 || block.memoGraph?.shapes?.length > 0) && (
                                        <div style={{ marginTop: '1rem', padding: '1rem', background: '#fdf2f8', border: '1px solid #fbcfe8', borderRadius: '6px' }}>
                                            <div style={{ display: 'flex', alignItems: 'center', gap: '6px', color: '#be185d', fontSize: '0.82rem', marginBottom: '12px', fontWeight: 'bold' }}>
                                                <Lock size={14} /> Assessor Memorandum Graph (Hidden from Learner)
                                            </div>
                                            <ReviewAxisGraph block={block} learnerAns={block.memoGraph} />
                                        </div>
                                    )}

                                    <div className="sr-grade-box" style={{ borderLeft: `4px solid ${activeInkColor}`, marginTop: '1rem', padding: '1rem', background: 'white', borderRadius: '6px' }}>
                                        {renderReadOnlyLayers()}
                                        {(!isPrintMode && isActiveRole) && renderActiveGradeControls(block.id)}
                                    </div>
                                </div>
                            </div>
                        );
                    }

                    if (block.type === 'mathpad') {
                        const safeLearnerAns = typeof learnerAns === 'object' && learnerAns !== null ? learnerAns : { equation: getAnswerString(learnerAns) };

                        const mathTabs = [
                            { id: 'equation', icon: <Sigma size={13} />, label: 'Equation Editor', val: safeLearnerAns.equation !== undefined ? safeLearnerAns.equation : null, theme: { text: '#be185d', bg: '#fdf2f8', border: '#fbcfe8', activeBg: '#fce7f3' } },
                            { id: 'graph', icon: <BarChart size={13} />, label: 'Graphing Calculator', val: safeLearnerAns.graphState, theme: { text: '#166534', bg: '#f0fdf4', border: '#bbf7d0', activeBg: '#dcfce7' } }
                        ].filter(t => t.val !== null && t.val !== undefined);

                        const activeTabId = activeTabs[block.id] || (mathTabs.length > 0 ? mathTabs[0].id : 'equation');
                        const isGraphMemoExpanded = expandedGraphMemos[block.id] || false;

                        return (
                            <div key={block.id} className="sr-q-card" style={{ borderTop: '4px solid black', marginBottom: '1.75rem' }}>
                                <div className="sr-q-header">
                                    <div style={{ display: 'flex', alignItems: 'flex-start', gap: '10px', width: '100%' }}>
                                        <span className="sr-q-num" style={{ background: '#fce7f3', color: '#db2777', flexShrink: 0 }}>MATH</span>
                                        <CollapsiblePrompt
                                            html={block.question}
                                            isPrintMode={isPrintMode}
                                            maxHeight={150}
                                            fadeBg="#ffffff"
                                            style={{ color: '#073f4e', fontWeight: 600, fontSize: '0.85rem', margin: 0 }}
                                        />
                                    </div>
                                    {!isPrintMode && isActiveRole && !isMentor && !(canModerate && isWorkplaceModule) && (
                                        <div className="sr-visual-mark" style={{ flexShrink: 0, marginLeft: '10px' }}>
                                            <button onClick={() => handleVisualMark(block.id, true, maxM)} className="sr-mark-btn" style={activeData.isCorrect === true ? { color: activeInkColor, border: `1px solid ${activeInkColor}`, background: 'white' } : {}} title="Mark Correct"><Check size={20} /></button>
                                            <button onClick={() => handleVisualMark(block.id, false, maxM)} className="sr-mark-btn" style={activeData.isCorrect === false ? { color: activeInkColor, border: `1px solid ${activeInkColor}`, background: 'white' } : {}} title="Mark Incorrect"><X size={20} /></button>
                                        </div>
                                    )}
                                </div>
                                <div className="sr-q-body">
                                    {renderBlockImages(block, openGallery)}
                                    {renderBlockFiles(block, openDocPreview)}

                                    <div className="sr-answer-box">
                                        <div className="sr-answer-label" style={{ color: 'black', marginBottom: '8px' }}>
                                            <Layers size={14} style={{ display: 'inline', marginBottom: '-2px', marginRight: '4px' }} />Learner's Math Response:
                                        </div>

                                        {mathTabs.length === 0 ? (
                                            <span style={{ color: '#64748b', fontStyle: 'italic' }}>No answer provided.</span>
                                        ) : (
                                            <div style={{ border: '1px solid #e2e8f0', borderRadius: '8px', overflow: 'hidden', background: 'white' }}>
                                                {mathTabs.length > 1 && (
                                                    <div className="no-print" style={{ paddingTop: 8, paddingLeft: 8, paddingRight: 8, display: 'flex', gap: '8px', background: '#f8fafc', borderBottom: '1px solid #e2e8f0', overflowX: 'auto', padding: '10px' }}>
                                                        {mathTabs.map(t => {
                                                            const isActive = activeTabId === t.id;
                                                            return (
                                                                <button
                                                                    key={t.id}
                                                                    onClick={() => setActiveTabs({ ...activeTabs, [block.id]: t.id })}
                                                                    style={{
                                                                        display: 'flex', alignItems: 'center', gap: '6px', fontSize: '0.8rem',
                                                                        background: isActive ? t.theme.activeBg : t.theme.bg,
                                                                        padding: '6px 14px', borderRadius: '20px', color: t.theme.text,
                                                                        border: `1px solid ${isActive ? t.theme.text : t.theme.border}`,
                                                                        cursor: 'pointer', fontWeight: isActive ? 'bold' : 'normal',
                                                                        boxShadow: isActive ? `0 2px 4px ${t.theme.border}` : 'none',
                                                                        transition: 'all 0.2s ease',
                                                                        opacity: isActive ? 1 : 0.7,
                                                                        whiteSpace: 'nowrap'
                                                                    }}
                                                                    onMouseEnter={(e) => e.currentTarget.style.opacity = '1'}
                                                                    onMouseLeave={(e) => { if (!isActive) e.currentTarget.style.opacity = '0.7'; }}
                                                                >
                                                                    {t.icon} {t.label}
                                                                </button>
                                                            );
                                                        })}
                                                    </div>
                                                )}

                                                <div style={{ padding: '15px' }}>
                                                    {activeTabId === 'equation' && (
                                                        <div style={{ background: '#f8fafc', padding: '12px', borderRadius: '6px', border: '1px solid #e2e8f0' }}>
                                                            {React.createElement('math-field', {
                                                                'read-only': 'true',
                                                                style: { width: '100%', fontSize: '1.3rem', outline: 'none', background: 'transparent', border: 'none', color: '#0f172a' }
                                                            }, safeLearnerAns.equation || '')}
                                                        </div>
                                                    )}
                                                    {activeTabId === 'graph' && (
                                                        <ReviewAxisGraph block={block} learnerAns={safeLearnerAns.graphState} />
                                                    )}
                                                </div>
                                            </div>
                                        )}

                                        {(block.correctAnswer || block.modelSolution || block.memoGraph) && (
                                            <div style={{ marginTop: '1rem', padding: '1rem', background: '#fdf2f8', border: '1px solid #fbcfe8', borderRadius: '6px' }}>
                                                <div style={{ display: 'flex', alignItems: 'center', gap: '6px', color: '#be185d', fontSize: '0.82rem', marginBottom: '12px', fontWeight: 'bold' }}>
                                                    <Lock size={14} /> Assessor Memorandum (Hidden from Learner)
                                                </div>

                                                {block.correctAnswer && (
                                                    <div style={{ marginBottom: '12px' }}>
                                                        <div style={{ fontSize: '0.74rem', fontWeight: 'bold', color: '#9d174d', marginBottom: '4px', textTransform: 'uppercase' }}>Expected Final Answer</div>
                                                        {React.createElement('math-field', {
                                                            'read-only': 'true',
                                                            style: { width: '100%', fontSize: '1.15rem', padding: '8px', background: 'white', border: '1px solid #fbcfe8', borderRadius: '4px', color: '#0f172a' }
                                                        }, block.correctAnswer)}
                                                    </div>
                                                )}

                                                {block.modelSolution && (
                                                    <div style={{ marginBottom: '12px' }}>
                                                        <div style={{ fontSize: '0.74rem', fontWeight: 'bold', color: '#9d174d', marginBottom: '4px', textTransform: 'uppercase' }}>Step-by-Step Solution</div>
                                                        <CollapsiblePrompt
                                                            html={block.modelSolution}
                                                            isPrintMode={isPrintMode}
                                                            maxHeight={140}
                                                            fadeBg="#ffffff"
                                                            style={{ background: 'white', padding: '10px', borderRadius: '4px', border: '1px dashed #fbcfe8', fontSize: '0.84rem', color: '#334155' }}
                                                        />
                                                    </div>
                                                )}

                                                {(block.memoGraph?.points?.length > 0 || block.memoGraph?.shapes?.length > 0) && (
                                                    <div style={{ marginTop: '1rem', paddingTop: '1rem', borderTop: '1px dashed #fbcfe8' }}>
                                                        <div
                                                            style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', cursor: 'pointer', background: '#fce7f3', padding: '8px 12px', borderRadius: '6px', border: '1px solid #fbcfe8' }}
                                                            onClick={(e) => { e.stopPropagation(); toggleGraphMemo(block.id); }}
                                                        >
                                                            <div>
                                                                <label style={{ color: '#9d174d', display: 'flex', alignItems: 'center', gap: '6px', cursor: 'pointer', margin: 0, fontWeight: 'bold', fontSize: '0.78rem', textTransform: 'uppercase' }}>
                                                                    <BarChart size={14} /> Expected Graph Solution
                                                                </label>
                                                                <p style={{ fontSize: '0.73rem', color: '#be185d', margin: '2px 0 0 0' }}>
                                                                    Click to {isGraphMemoExpanded ? 'collapse' : 'expand'} the expected visual solution graph.
                                                                </p>
                                                            </div>
                                                            <div style={{ color: '#9d174d', padding: '4px', background: '#fdf2f8', borderRadius: '4px' }}>
                                                                {isGraphMemoExpanded ? <ChevronUp size={16} /> : <ChevronDown size={16} />}
                                                            </div>
                                                        </div>

                                                        {isGraphMemoExpanded && (
                                                            <div style={{ marginTop: '12px', animation: 'fadeIn 0.2s ease-out' }}>
                                                                <ReviewAxisGraph block={block} learnerAns={block.memoGraph} />
                                                            </div>
                                                        )}
                                                    </div>
                                                )}
                                            </div>
                                        )}
                                    </div>
                                    <div className="sr-grade-box" style={{ borderLeft: `4px solid ${activeInkColor}`, marginTop: '1rem', padding: '1rem', background: 'white', borderRadius: '6px' }}>
                                        {renderReadOnlyLayers()}
                                        {(!isPrintMode && isActiveRole) && renderActiveGradeControls(block.id)}
                                    </div>
                                </div>
                            </div>
                        );
                    }

                    if (block.type === 'code_sandbox') {
                        const codePayload = typeof learnerAns === 'object' && learnerAns?.codeData ? learnerAns.codeData : learnerAns;
                        return (
                            <div key={block.id} className="sr-q-card" style={{ borderTop: '4px solid black', marginBottom: '1.75rem' }}>
                                <div className="sr-q-header">
                                    <div style={{ display: 'flex', alignItems: 'flex-start', gap: '10px', width: '100%' }}>
                                        <span className="sr-q-num" style={{ background: '#eff6ff', color: '#3b82f6', flexShrink: 0 }}>IDE</span>
                                        <div style={{ display: 'flex', flexDirection: 'column', width: '100%', minWidth: 0, flex: 1 }}>
                                            <div className="sr-ide-instructions-box" style={{ background: '#f8fafc', border: '1px solid #e2e8f0', borderRadius: '6px', padding: '0.85rem 1rem', width: '100%' }}>
                                                {block.title && (
                                                    <h3 style={{ fontSize: '0.92rem', fontWeight: 700, color: '#0f172a', margin: '0 0 0.5rem 0', borderBottom: '1px solid #e2e8f0', paddingBottom: '0.4rem' }}>
                                                        {block.title}
                                                    </h3>
                                                )}
                                                {block.question && (
                                                    <CollapsiblePrompt
                                                        html={block.question}
                                                        isPrintMode={isPrintMode}
                                                        maxHeight={170}
                                                        fadeBg="#f8fafc"
                                                        style={{ color: '#334155', fontSize: '0.83rem' }}
                                                    />
                                                )}
                                            </div>
                                        </div>
                                    </div>

                                    {!isPrintMode && isActiveRole && !isMentor && !(canModerate && isWorkplaceModule) && (
                                        <div className="sr-visual-mark" style={{ flexShrink: 0, marginLeft: '10px' }}>
                                            <button onClick={() => handleVisualMark(block.id, true, maxM)} className="sr-mark-btn" style={activeData.isCorrect === true ? { color: activeInkColor, border: `1px solid ${activeInkColor}`, background: 'white' } : {}} title="Mark Correct"><Check size={20} /></button>
                                            <button onClick={() => handleVisualMark(block.id, false, maxM)} className="sr-mark-btn" style={activeData.isCorrect === false ? { color: activeInkColor, border: `1px solid ${activeInkColor}`, background: 'white' } : {}} title="Mark Incorrect"><X size={20} /></button>
                                        </div>
                                    )}
                                </div>

                                <div className="sr-q-body">
                                    {renderNetworkIDEToggleUI(block)}
                                    {renderBlockImages(block, openGallery)}
                                    {renderBlockFiles(block, openDocPreview)}
                                    {renderResourceLinks(codePayload?.resourceLinks || learnerAns?.resourceLinks)}

                                    <ReviewCodeSandbox
                                        block={block}
                                        learnerAns={learnerAns}
                                        submissionId={submission.id}
                                    />

                                    <div className="sr-grade-box" style={{ borderLeft: `4px solid ${activeInkColor}`, marginTop: '1rem', padding: '1rem', background: 'white', borderRadius: '6px' }}>
                                        {renderReadOnlyLayers()}
                                        {(!isPrintMode && isActiveRole) && renderActiveGradeControls(block.id)}
                                    </div>
                                </div>
                            </div>
                        );
                    }

                    if (block.type === 'mcq') {
                        return (
                            <div key={block.id} className="sr-q-card" style={{ borderTop: '4px solid black', marginBottom: '1.75rem' }}>
                                <div className="sr-q-header">
                                    <div style={{ display: 'flex', alignItems: 'flex-start', gap: '10px', width: '100%' }}>
                                        <span className="sr-q-num" style={{ background: '#f1f5f9', color: '#073f4e', flexShrink: 0 }}>Q{qNum}</span>
                                        <CollapsiblePrompt
                                            html={block.question}
                                            isPrintMode={isPrintMode}
                                            maxHeight={145}
                                            fadeBg="#ffffff"
                                            style={{ color: '#073f4e', fontWeight: 600, fontSize: '0.85rem', margin: 0 }}
                                        />
                                    </div>
                                    {!isPrintMode && isActiveRole && !isMentor && !(canModerate && isWorkplaceModule) && (
                                        <div className="sr-visual-mark" style={{ flexShrink: 0, marginLeft: '10px' }}>
                                            <button onClick={() => handleVisualMark(block.id, true, maxM)} className="sr-mark-btn" style={activeData.isCorrect === true ? { color: activeInkColor, border: `1px solid ${activeInkColor}`, background: 'white' } : {}} title="Mark Correct"><Check size={20} /></button>
                                            <button onClick={() => handleVisualMark(block.id, false, maxM)} className="sr-mark-btn" style={activeData.isCorrect === false ? { color: activeInkColor, border: `1px solid ${activeInkColor}`, background: 'white' } : {}} title="Mark Incorrect"><X size={20} /></button>
                                        </div>
                                    )}
                                </div>
                                <div className="sr-q-body">
                                    {renderBlockImages(block, openGallery)}
                                    {renderBlockFiles(block, openDocPreview)}
                                    <div className="sr-answer-box">
                                        <div className="sr-answer-label" style={{ color: 'black' }}>Learner's Response:</div>
                                        <div className={`sr-mcq-ans ${learnerAns === block.correctOption ? 'correct' : 'wrong'}`}>
                                            <span style={{ color: 'black', wordBreak: 'normal', overflowWrap: 'break-word', fontSize: '0.84rem' }}>{learnerAns !== undefined ? `${String.fromCharCode(65 + Number(learnerAns))}. ${cleanRichText(block.options?.[learnerAns] || '')}` : 'No answer provided.'}</span>
                                            {learnerAns === block.correctOption && <CheckCircle size={14} color="black" />}
                                        </div>
                                        <div className="sr-mcq-correct-hint" style={{ color: 'black', fontSize: '0.8rem' }}>Correct Answer: <strong>{String.fromCharCode(65 + Number(block.correctOption))}. {cleanRichText(block.options?.[block.correctOption])}</strong></div>
                                    </div>
                                    <div className="sr-grade-box" style={{ borderLeft: `4px solid ${activeInkColor}`, marginTop: '1rem', padding: '1rem', background: 'white', borderRadius: '6px' }}>
                                        {renderReadOnlyLayers()}
                                        {(!isPrintMode && isActiveRole) && renderActiveGradeControls(block.id)}
                                    </div>
                                </div>
                            </div>
                        );
                    }

                    if (block.type === 'text') {
                        return (
                            <div key={block.id} className="sr-q-card" style={{ borderTop: '4px solid black', marginBottom: '1.75rem' }}>
                                <div className="sr-q-header">
                                    <div style={{ display: 'flex', alignItems: 'flex-start', gap: '10px', width: '100%' }}>
                                        <span className="sr-q-num" style={{ background: '#f1f5f9', color: '#073f4e', flexShrink: 0 }}>Q{qNum}</span>
                                        <CollapsiblePrompt
                                            html={block.question}
                                            isPrintMode={isPrintMode}
                                            maxHeight={155}
                                            fadeBg="#ffffff"
                                            style={{ color: '#073f4e', fontWeight: 600, fontSize: '0.85rem', margin: 0 }}
                                        />
                                    </div>
                                    {!isPrintMode && isActiveRole && !isMentor && !(canModerate && isWorkplaceModule) && (
                                        <div className="sr-visual-mark" style={{ flexShrink: 0, marginLeft: '10px' }}>
                                            <button onClick={() => handleVisualMark(block.id, true, maxM)} className="sr-mark-btn" style={activeData.isCorrect === true ? { color: activeInkColor, border: `1px solid ${activeInkColor}`, background: 'white' } : {}} title="Mark Correct"><Check size={20} /></button>
                                            <button onClick={() => handleVisualMark(block.id, false, maxM)} className="sr-mark-btn" style={activeData.isCorrect === false ? { color: activeInkColor, border: `1px solid ${activeInkColor}`, background: 'white' } : {}} title="Mark Incorrect"><X size={20} /></button>
                                        </div>
                                    )}
                                </div>
                                <div className="sr-q-body">
                                    {renderBlockImages(block, openGallery)}
                                    {renderBlockFiles(block, openDocPreview)}
                                    <div className="sr-answer-box">
                                        <div className="sr-answer-label" style={{ color: 'black' }}>Learner's Response:</div>
                                        <div className="sr-text-ans">
                                            {learnerAns ? (
                                                <CollapsiblePrompt
                                                    html={getAnswerString(learnerAns)}
                                                    isPrintMode={isPrintMode}
                                                    maxHeight={200}
                                                    fadeBg="#ffffff"
                                                    style={{ color: 'black', fontSize: '0.84rem' }}
                                                />
                                            ) : (
                                                <span style={{ color: 'black', fontStyle: 'italic', fontSize: '0.82rem' }}>No answer provided.</span>
                                            )}
                                        </div>
                                    </div>
                                    <div className="sr-grade-box" style={{ borderLeft: `4px solid ${activeInkColor}`, marginTop: '1rem', padding: '1rem', background: 'white', borderRadius: '6px' }}>
                                        {renderReadOnlyLayers()}
                                        {(!isPrintMode && isActiveRole) && renderActiveGradeControls(block.id)}
                                    </div>
                                </div>
                            </div>
                        );
                    }

                    if (block.type === 'task') {
                        const safeLearnerAns = typeof learnerAns === 'object' && learnerAns !== null ? learnerAns : { text: getAnswerString(learnerAns) };
                        const uploadedFiles = getNormalizedEvidenceFiles(safeLearnerAns, block.id);

                        const taskTabs = [
                            { id: 'text', icon: <FileText size={14} />, label: 'Rich Text', val: safeLearnerAns.text },
                            { id: 'audio', icon: <Mic size={14} />, label: 'Audio', val: safeLearnerAns.audioUrl },
                            { id: 'url', icon: <LinkIcon size={14} />, label: 'Link', val: safeLearnerAns.url },
                            { id: 'upload', icon: <UploadCloud size={14} />, label: uploadedFiles.length > 1 ? `File Upload (${uploadedFiles.length})` : 'File Upload', val: uploadedFiles.length > 0 },
                            { id: 'code', icon: <Code size={14} />, label: 'Code IDE', val: safeLearnerAns.codeData || safeLearnerAns.code }
                        ].filter(t => !!t.val);

                        const activeTabId = activeTabs[block.id] || taskTabs[0]?.id;

                        return (
                            <div key={block.id} className="sr-q-card" style={{ borderTop: '4px solid black', marginBottom: '1.75rem' }}>
                                <div className="sr-q-header">
                                    <div style={{ display: 'flex', alignItems: 'flex-start', gap: '10px', width: '100%' }}>
                                        <span className="sr-q-num" style={{ background: '#ede9fe', color: '#8b5cf6', flexShrink: 0 }}>Q{qNum}</span>
                                        <CollapsiblePrompt
                                            html={block.question}
                                            isPrintMode={isPrintMode}
                                            maxHeight={165}
                                            fadeBg="#ffffff"
                                            style={{ color: '#073f4e', fontWeight: 600, fontSize: '0.85rem', margin: 0 }}
                                        />
                                    </div>
                                    {!isPrintMode && isActiveRole && !isMentor && !(canModerate && isWorkplaceModule) && (
                                        <div className="sr-visual-mark" style={{ flexShrink: 0, marginLeft: '10px' }}>
                                            <button onClick={() => handleVisualMark(block.id, true, maxM)} className="sr-mark-btn" style={activeData.isCorrect === true ? { color: activeInkColor, border: `1px solid ${activeInkColor}`, background: 'white' } : {}} title="Mark Correct"><Check size={20} /></button>
                                            <button onClick={() => handleVisualMark(block.id, false, maxM)} className="sr-mark-btn" style={activeData.isCorrect === false ? { color: activeInkColor, border: `1px solid ${activeInkColor}`, background: 'white' } : {}} title="Mark Incorrect"><X size={20} /></button>
                                        </div>
                                    )}
                                </div>
                                <div className="sr-q-body">
                                    {renderNetworkIDEToggleUI(block)}
                                    {renderBlockImages(block, openGallery)}
                                    {renderBlockFiles(block, openDocPreview)}
                                    <div className="sr-answer-box">
                                        <div className="sr-answer-label" style={{ color: 'black', display: 'flex', alignItems: 'center', gap: '6px' }}><Layers size={14} /> Learner Evidence Submitted:</div>

                                        {(!safeLearnerAns || Object.keys(safeLearnerAns).length === 0 || (!safeLearnerAns.text && !safeLearnerAns.audioUrl && !safeLearnerAns.url && uploadedFiles.length === 0 && !safeLearnerAns.code && !safeLearnerAns.codeData && !safeLearnerAns.resourceLinks)) ? (
                                            <span style={{ color: '#64748b', fontStyle: 'italic', display: 'block', padding: '10px', fontSize: '0.82rem' }}>No evidence uploaded by learner.</span>
                                        ) : isPrintMode ? (
                                            <div style={{ border: '1px solid #cbd5e1', borderRadius: '6px', padding: '10px', background: 'white' }}>
                                                {safeLearnerAns.text && <div style={{ marginBottom: '10px' }}><strong style={{ fontSize: '0.75rem', color: '#475569' }}>Rich Text Response:</strong><RichMathText html={safeLearnerAns.text} /></div>}
                                                {safeLearnerAns.audioUrl && <div style={{ marginBottom: '10px' }}><strong style={{ fontSize: '0.75rem', color: '#475569' }}>Audio Recording:</strong><div>URL: {safeLearnerAns.audioUrl}</div></div>}
                                                {safeLearnerAns.url && <div style={{ marginBottom: '10px' }}><strong style={{ fontSize: '0.75rem', color: '#475569' }}>Link:</strong><div><a href={safeLearnerAns.url} target="_blank" rel="noreferrer">{safeLearnerAns.url}</a></div></div>}
                                                {uploadedFiles.length > 0 && <div style={{ marginBottom: '10px' }}><MultiFilePreview files={uploadedFiles} /></div>}
                                                {(safeLearnerAns.codeData || safeLearnerAns.code) && <div><strong style={{ fontSize: '0.75rem', color: '#475569' }}>Code:</strong><pre style={{ background: '#f1f5f9', padding: '8px', borderRadius: '4px', overflowX: 'auto', fontSize: '0.8rem', fontFamily: 'monospace' }}>{typeof safeLearnerAns.code === 'string' ? safeLearnerAns.code : '[Interactive IDE Snapshot]'}</pre></div>}
                                            </div>
                                        ) : (
                                            <>
                                                {renderResourceLinks(safeLearnerAns?.resourceLinks || safeLearnerAns?.codeData?.resourceLinks)}
                                                {taskTabs.length === 0 ? null : (
                                                    <div style={{ border: '1px solid #e2e8f0', borderRadius: '8px', overflow: 'hidden', background: 'white' }}>
                                                        <div className="no-print" style={{ display: 'flex', background: '#f8fafc', borderBottom: '1px solid #e2e8f0', overflowX: 'auto' }}>
                                                            {taskTabs.map(t => (
                                                                <button key={t.id} onClick={() => setActiveTabs({ ...activeTabs, [block.id]: t.id })} style={{ padding: '8px 14px', border: 'none', borderBottom: activeTabId === t.id ? '2px solid var(--mlab-blue)' : '2px solid transparent', background: activeTabId === t.id ? 'white' : 'transparent', color: activeTabId === t.id ? 'var(--mlab-blue)' : '#64748b', fontWeight: activeTabId === t.id ? 'bold' : 'normal', fontSize: '0.78rem', display: 'flex', alignItems: 'center', gap: '6px', cursor: 'pointer', whiteSpace: 'nowrap' }}>
                                                                    {t.icon} {t.label}
                                                                </button>
                                                            ))}
                                                        </div>
                                                        <div style={{ padding: '14px' }}>
                                                            {activeTabId === 'text' && (
                                                                <CollapsiblePrompt
                                                                    html={safeLearnerAns.text}
                                                                    isPrintMode={isPrintMode}
                                                                    maxHeight={210}
                                                                    fadeBg="#ffffff"
                                                                    style={{ fontSize: '0.84rem' }}
                                                                />
                                                            )}
                                                            {activeTabId === 'audio' && <audio controls src={safeLearnerAns.audioUrl} style={{ width: '100%', height: '40px' }} />}
                                                            {activeTabId === 'url' && <UrlPreview url={safeLearnerAns.url} />}
                                                            {activeTabId === 'upload' && <MultiFilePreview files={uploadedFiles} onOpenDocPreview={openDocPreview} />}
                                                            {activeTabId === 'code' && (
                                                                <ReviewCodeSandbox
                                                                    block={{ id: `${block.id}_task`, title: `Live IDE Evidence`, template: 'vanilla' }}
                                                                    learnerAns={safeLearnerAns.codeData || safeLearnerAns}
                                                                    submissionId={submission.id}
                                                                />
                                                            )}
                                                        </div>
                                                    </div>
                                                )}
                                            </>
                                        )}
                                    </div>
                                    <div className="sr-grade-box" style={{ borderLeft: `4px solid ${activeInkColor}`, marginTop: '1rem', padding: '1rem', background: 'white', borderRadius: '6px' }}>
                                        {renderReadOnlyLayers()}
                                        {(!isPrintMode && isActiveRole) && renderActiveGradeControls(block.id)}
                                    </div>
                                </div>
                            </div>
                        );
                    }

                    if (block.type === 'logbook') {
                        const entries = Array.isArray(learnerAns) ? learnerAns : [];
                        const totalHours = entries.reduce((acc: number, curr: any) => acc + (Number(curr.hours) || 0), 0);

                        return (
                            <div key={block.id} className="sr-q-card" style={{ borderTop: '4px solid black', marginBottom: '1.75rem' }}>
                                <div className="sr-q-header">
                                    <div style={{ display: 'flex', alignItems: 'flex-start', gap: '10px', width: '100%' }}>
                                        <span className="sr-q-num" style={{ background: '#ffedd5', color: '#ea580c', flexShrink: 0 }}>LOG</span>
                                        <CollapsiblePrompt
                                            html={block.title}
                                            isPrintMode={isPrintMode}
                                            maxHeight={140}
                                            fadeBg="#ffffff"
                                            style={{ color: '#073f4e', fontWeight: 600, fontSize: '0.86rem', margin: 0 }}
                                        />
                                    </div>
                                </div>
                                <div className="sr-q-body">
                                    {renderBlockImages(block, openGallery)}
                                    {renderBlockFiles(block, openDocPreview)}
                                    <div className="sr-answer-box">
                                        <div className="sr-answer-label" style={{ color: 'black', display: 'flex', alignItems: 'center', gap: '6px' }}><CalendarRange size={14} /> Workplace Hours Logged:</div>
                                        {entries.length === 0 ? (
                                            <span style={{ color: '#64748b', fontStyle: 'italic', display: 'block', padding: '10px', fontSize: '0.82rem' }}>No entries logged by learner.</span>
                                        ) : (
                                            <div>
                                                <div style={{ overflowX: 'auto', border: '1px solid #e2e8f0', borderRadius: '6px' }}>
                                                    <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: '0.82rem', textAlign: 'left', background: 'white' }}>
                                                        <thead>
                                                            <tr style={{ background: '#f8fafc', borderBottom: '2px solid #cbd5e1', color: '#334155' }}>
                                                                <th style={{ padding: '10px' }}>Date</th>
                                                                <th style={{ padding: '10px' }}>{'Assignment Task & Evidence'}</th>
                                                                <th style={{ padding: '10px' }}>Start Time</th>
                                                                <th style={{ padding: '10px' }}>Finish Time</th>
                                                                <th style={{ padding: '10px' }}>Total Hours</th>
                                                            </tr>
                                                        </thead>
                                                        <tbody>
                                                            {entries.map((entry: any, i: number) => {
                                                                const entryFiles = getNormalizedEvidenceFiles(entry, `${block.id}_log_${i}`);
                                                                return (
                                                                    <tr key={i} style={{ borderBottom: '1px solid #f1f5f9', background: 'white', verticalAlign: 'top' }}>
                                                                        <td style={{ padding: '10px', color: '#0f172a', fontWeight: 'bold' }}>{entry.date}</td>
                                                                        <td style={{ padding: '10px', color: '#334155' }}>
                                                                            <CollapsiblePrompt
                                                                                html={entry.task || '<em>No task description provided.</em>'}
                                                                                isPrintMode={isPrintMode}
                                                                                maxHeight={130}
                                                                                fadeBg="#ffffff"
                                                                                style={{ fontSize: '0.82rem' }}
                                                                            />
                                                                            {entryFiles.length > 0 && <div style={{ marginTop: '10px' }}><MultiFilePreview files={entryFiles} onOpenDocPreview={openDocPreview} /></div>}
                                                                            {entry.url && <div style={{ marginTop: '10px' }}><UrlPreview url={entry.url} /></div>}
                                                                        </td>
                                                                        <td style={{ padding: '10px', color: '#475569' }}>{entry.startTime}</td>
                                                                        <td style={{ padding: '10px', color: '#475569' }}>{entry.endTime}</td>
                                                                        <td style={{ padding: '10px', color: '#0f172a', fontWeight: 'bold' }}>{entry.hours}</td>
                                                                    </tr>
                                                                );
                                                            })}
                                                            <tr style={{ background: '#f1f5f9', fontWeight: 'bold' }}>
                                                                <td colSpan={4} style={{ padding: '10px', textAlign: 'right', fontFamily: 'var(--font-heading)', textTransform: 'uppercase', fontSize: '0.78rem', color: '#475569' }}>Total Logged Hours:</td>
                                                                <td style={{ padding: '10px', color: '#ea580c', fontSize: '1.05rem' }}>{totalHours}</td>
                                                            </tr>
                                                        </tbody>
                                                    </table>
                                                </div>

                                                <LogbookHoursTally entries={entries} requiredHours={block.requiredHours} />

                                                {isMentor && canFacilitatorMark && (
                                                    <div style={{ marginTop: '1rem', background: '#eff6ff', border: '1px solid #bfdbfe', borderRadius: '6px', padding: '1rem' }}>
                                                        <div style={{ display: 'flex', alignItems: 'center', gap: '6px', marginBottom: '8px', color: '#1d4ed8', fontWeight: 'bold', fontSize: '0.8rem', textTransform: 'uppercase' }}>
                                                            <ShieldCheck size={14} /> Supervisor Comments on Logbook
                                                        </div>
                                                        <textarea
                                                            className="sr-feedback-input"
                                                            rows={3}
                                                            style={{ width: '100%', color: 'blue', fontStyle: 'italic', padding: '8px', border: '1px solid #bfdbfe', borderRadius: '4px', resize: 'vertical', background: 'white' }}
                                                            placeholder="Comment on the accuracy and completeness of hours logged..."
                                                            value={activeData.feedback || ''}
                                                            onChange={e => handleFeedbackChange(block.id, e.target.value)}
                                                        />
                                                    </div>
                                                )}
                                            </div>
                                        )}
                                    </div>
                                </div>
                            </div>
                        );
                    }

                    if (block.type === 'checklist') {
                        return (
                            <div key={block.id} className="sr-q-card" style={{ borderTop: '4px solid black', marginBottom: '1.75rem' }}>
                                <div className="sr-q-header">
                                    <div style={{ display: 'flex', alignItems: 'flex-start', gap: '10px', width: '100%' }}>
                                        <span className="sr-q-num" style={{ background: '#ccfbf1', color: '#0d9488', flexShrink: 0 }}>CHK</span>
                                        <div style={{ display: 'flex', flexDirection: 'column', gap: '4px', flex: 1, minWidth: 0 }}>
                                            <CollapsiblePrompt
                                                html={block.title}
                                                isPrintMode={isPrintMode}
                                                maxHeight={140}
                                                fadeBg="#ffffff"
                                                style={{ color: '#073f4e', fontWeight: 600, fontSize: '0.86rem', margin: 0 }}
                                            />
                                            <span style={{ fontSize: '0.73rem', color: '#64748b' }}>
                                                {isMentor ? 'Workplace observation checklist — verify each criterion.' : isSECAM ? 'mLab SECAM practical skill checklist.' : 'Assessor observation checklist.'}
                                            </span>
                                        </div>
                                    </div>
                                </div>
                                <div className="sr-q-body">
                                    {renderNetworkIDEToggleUI(block)}
                                    {renderBlockImages(block, openGallery)}
                                    {renderBlockFiles(block, openDocPreview)}
                                    <div style={{ marginTop: '0.85rem' }}>
                                        {block.criteria?.map((crit: string, i: number) => {
                                            const archivedSet = new Set<number>(
                                                Array.isArray(block.archivedCriteriaIndices) ? block.archivedCriteriaIndices : []
                                            );
                                            if (archivedSet.has(i)) return null;
                                            const visibleNum =
                                                (block.criteria || []).slice(0, i).filter((_: any, idx: number) => !archivedSet.has(idx)).length + 1;
                                            const mentorResult = fData.criteriaResults?.[i] || { status: null, comment: '' };
                                            const assessorResult = aData.criteriaResults?.[i] || { status: null, comment: '' };
                                            const modResult = mData.criteriaResults?.[i] || { status: null, comment: '' };
                                            const myResult = activeData.criteriaResults?.[i] || { status: null, comment: '', startTime: '', endTime: '' };

                                            let durationStr = '0m 0s';
                                            if (myResult.startTime && myResult.endTime) {
                                                const diffMs = new Date(myResult.endTime).getTime() - new Date(myResult.startTime).getTime();
                                                if (diffMs > 0) {
                                                    const m = Math.floor(diffMs / 60000);
                                                    const s = Math.floor((diffMs % 60000) / 1000);
                                                    durationStr = `${m}m ${s}s`;
                                                }
                                            }

                                            return (
                                                <div key={i} style={{ marginBottom: '1.25rem', padding: '1.1rem', border: '1px solid #cbd5e1', borderRadius: '8px', background: isActiveRole ? 'white' : '#f8fafc' }}>
                                                    <p style={{ margin: '0 0 10px 0', fontWeight: 'bold', color: '#0f172a', fontSize: '0.88rem', lineHeight: 1.4 }}>{visibleNum}. {cleanRichText(crit)}</p>

                                                    {block.requireEvidencePerCriterion !== false && (() => {
                                                        const rawEv = learnerAns?.[`evidence_${i}`];
                                                        const critEvidence = typeof rawEv === 'string' ? { text: rawEv } : (rawEv || {});
                                                        const uploadedFiles = getNormalizedEvidenceFiles(critEvidence, `${block.id}_ev_${i}`);
                                                        const safeText = getAnswerString(critEvidence.text);
                                                        const cleanTextCheck = safeText ? safeText.replace(/<[^>]*>/g, '').trim() : '';
                                                        const isTextTrulyEmpty = cleanTextCheck.length === 0;

                                                        const allTabs = [
                                                            { id: 'upload', icon: <UploadCloud size={13} />, label: uploadedFiles.length > 1 ? `File Artifacts (${uploadedFiles.length})` : 'File Artifact', val: uploadedFiles.length > 0, render: () => <MultiFilePreview files={uploadedFiles} onOpenDocPreview={openDocPreview} /> },
                                                            { id: 'url', icon: <LinkIcon size={13} />, label: 'Web Link', val: critEvidence.url, render: () => <UrlPreview url={critEvidence.url} /> },
                                                            { id: 'code', icon: <Code size={13} />, label: 'Source Code', val: critEvidence.codeData || critEvidence.code, render: () => <ReviewCodeSandbox block={{ id: `${block.id}_ev_${i}`, title: `Criterion ${i + 1} Code Evidence`, template: 'vanilla' }} learnerAns={critEvidence.codeData || critEvidence} submissionId={submission.id} /> },
                                                            { id: 'text', icon: <FileText size={13} />, label: 'Learner Notes', val: isTextTrulyEmpty ? null : critEvidence.text, render: () => <RichMathText html={critEvidence.text} /> }
                                                        ];

                                                        const activeEvidenceTabs = allTabs.filter(t => !!t.val);
                                                        const hasUploadedEvidence = activeEvidenceTabs.length > 0;
                                                        const isObservedOrTimed = !!(myResult.startTime || myResult.status || mentorResult.status || assessorResult.status);

                                                        if (!hasUploadedEvidence) {
                                                            if (isObservedOrTimed) {
                                                                return (
                                                                    <div style={{ background: '#fffbeb', border: '1px solid #fef3c7', padding: '10px 14px', borderRadius: '6px', marginBottom: '12px', display: 'flex', alignItems: 'center', gap: '8px', color: '#b45309' }}>
                                                                        <AlertCircle size={16} className="animate-pulse" style={{ color: '#d97706', flexShrink: 0 }} />
                                                                        <div>
                                                                            <span style={{ fontSize: '0.78rem', fontWeight: 'bold', textTransform: 'uppercase', letterSpacing: '0.05em', display: 'block' }}>Evidence Pending</span>
                                                                            <span style={{ fontSize: '0.74rem', color: '#78350f' }}>Observation logged, but waiting for the learner to upload their supporting files.</span>
                                                                        </div>
                                                                    </div>
                                                                );
                                                            }
                                                            return <p style={{ margin: '0 0 10px 0', fontSize: '0.78rem', color: '#64748b', fontStyle: 'italic', background: '#f1f5f9', padding: '7px 10px', borderRadius: '4px' }}>Awaiting learner evidence upload.</p>;
                                                        }

                                                        const isDraft = ['not_started', 'in_progress'].includes(String(submission?.status || '').toLowerCase());
                                                        const subTabKey = `${block.id}_ev_${i}`;
                                                        const activeSubTab = activeTabs[subTabKey] || activeEvidenceTabs[0]?.id;
                                                        const selectedTabConfig = activeEvidenceTabs.find(t => t.id === activeSubTab) || activeEvidenceTabs[0];
                                                        const expandKey = `${subTabKey}_expanded`;
                                                        const isTabExpanded = activeTabs[expandKey] === 'true';

                                                        return (
                                                            <div style={{ background: isDraft ? '#fffdf5' : '#f5f3ff', border: isDraft ? '1px solid #fef08a' : '1px solid #c4b5fd', padding: '12px', borderRadius: '6px', marginBottom: '12px' }}>
                                                                <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: '8px', flexWrap: 'wrap', gap: '8px' }}>
                                                                    <label style={{ display: 'flex', alignItems: 'center', gap: '6px', fontSize: '0.8rem', fontWeight: 'bold', color: isDraft ? '#b45309' : '#6d28d9', textTransform: 'uppercase' }}>
                                                                        <Layers size={15} /> {isDraft ? 'Learner Evidence (Live Draft Preview)' : 'Learner Evidence Submitted'}
                                                                    </label>
                                                                    {isDraft && (
                                                                        <span style={{ fontSize: '0.66rem', background: '#d97706', color: 'white', padding: '2px 8px', borderRadius: '4px', fontWeight: 'bold', textTransform: 'uppercase', letterSpacing: '0.05em' }}>
                                                                            Learner Modifying · Not Yet Submitted
                                                                        </span>
                                                                    )}
                                                                </div>

                                                                {renderResourceLinks(critEvidence.resourceLinks || critEvidence.codeData?.resourceLinks)}

                                                                <div className="no-print" style={{ display: 'flex', borderBottom: '1px solid #cbd5e1', gap: '4px', marginBottom: '8px', overflowX: 'auto', paddingBottom: '2px' }}>
                                                                    {activeEvidenceTabs.map(tab => (
                                                                        <button key={tab.id} type="button" onClick={() => setActiveTabs({ ...activeTabs, [subTabKey]: tab.id })} style={{ display: 'flex', alignItems: 'center', gap: '5px', padding: '5px 10px', fontSize: '0.74rem', border: 'none', borderBottom: activeSubTab === tab.id ? (isDraft ? '2px solid #b45309' : '2px solid #6d28d9') : '2px solid transparent', background: activeSubTab === tab.id ? 'white' : 'transparent', color: activeSubTab === tab.id ? (isDraft ? '#b45309' : '#6d28d9') : '#64748b', fontWeight: activeSubTab === tab.id ? 'bold' : 'normal', cursor: 'pointer', whiteSpace: 'nowrap', borderRadius: '4px 4px 0 0' }}>
                                                                            {tab.icon} {tab.label}
                                                                        </button>
                                                                    ))}
                                                                </div>

                                                                <div style={{ position: 'relative' }}>
                                                                    <div style={{ maxHeight: (isPrintMode || isTabExpanded) ? 'none' : '145px', overflow: (isPrintMode || isTabExpanded) ? 'visible' : 'hidden', transition: 'max-height 0.2s ease-out', border: '1px solid #cbd5e1', borderRadius: '4px', padding: '10px', background: 'white' }}>
                                                                        {selectedTabConfig?.render()}
                                                                        {!isPrintMode && !isTabExpanded && <div style={{ position: 'absolute', bottom: 0, left: 0, right: 0, height: '30px', background: 'linear-gradient(to top, white, transparent)', pointerEvents: 'none' }} />}
                                                                    </div>
                                                                    {!isPrintMode && (
                                                                        <div className="no-print" style={{ marginTop: '6px', display: 'flex', justifyContent: 'flex-start' }}>
                                                                            <button type="button" onClick={() => setActiveTabs({ ...activeTabs, [expandKey]: isTabExpanded ? 'false' : 'true' })} style={{ background: '#f1f5f9', border: '1px solid #cbd5e1', padding: '3px 9px', fontSize: '0.72rem', fontWeight: 'bold', color: '#073f4e', borderRadius: '4px', cursor: 'pointer', display: 'inline-flex', alignItems: 'center', gap: '4px' }}>
                                                                                {isTabExpanded ? <ChevronUp size={13} /> : <ChevronDown size={13} />}
                                                                                {isTabExpanded ? 'Show Less' : 'Read More'}
                                                                            </button>
                                                                        </div>
                                                                    )}
                                                                </div>
                                                            </div>
                                                        );
                                                    })()}

                                                    {(isFacDone || mentorResult.status) && (!canFacilitatorMark || isPrintMode) && (
                                                        <div style={{ background: '#eff6ff', border: '1px solid #bfdbfe', borderRadius: '6px', padding: '10px', marginBottom: '10px' }}>
                                                            <span style={{ fontSize: '0.7rem', fontWeight: 'bold', color: '#1d4ed8', textTransform: 'uppercase', display: 'flex', gap: '5px' }}>
                                                                <ShieldCheck size={12} /> {savedFacRole === 'mentor' ? 'Workplace Mentor Observation' : 'Facilitator Pre-Mark'}
                                                            </span>
                                                            <span style={{ fontSize: '0.83rem', fontWeight: 'bold', color: mentorResult.status === 'C' || mentorResult.status === 'HC' ? '#166534' : mentorResult.status === 'NYC' ? '#991b1b' : '#64748b' }}>
                                                                {getStatusLabel(mentorResult.status, savedFacRole === 'mentor' ? 'mentor' : 'facilitator', false)}
                                                            </span>
                                                            {mentorResult.comment && <div style={{ fontSize: '0.8rem', color: '#1e40af', fontStyle: 'italic', marginTop: '4px' }}>{mentorResult.comment}</div>}
                                                        </div>
                                                    )}

                                                    {(isAssDone || assessorResult.status) && (!canGrade || isPrintMode) && (
                                                        <div style={{ background: '#fef2f2', border: '1px solid #fca5a5', borderRadius: '6px', padding: '10px', marginBottom: '10px' }}>
                                                            <span style={{ fontSize: '0.7rem', fontWeight: 'bold', color: '#b91c1c', textTransform: 'uppercase', display: 'flex', gap: '5px' }}>
                                                                <AwardIcon size={12} /> Assessor Grade
                                                            </span>
                                                            <span style={{ fontSize: '0.83rem', fontWeight: 'bold', color: assessorResult.status === 'C' || assessorResult.status === 'HC' ? '#166534' : assessorResult.status === 'NYC' ? '#991b1b' : '#64748b' }}>
                                                                {getStatusLabel(assessorResult.status, 'assessor', false)}
                                                            </span>
                                                            {assessorResult.comment && <div style={{ fontSize: '0.8rem', color: '#991b1b', fontStyle: 'italic', marginTop: '4px' }}>{assessorResult.comment}</div>}
                                                        </div>
                                                    )}

                                                    {(isModDone || modResult.status || modResult.comment) && (!canModerate || isPrintMode) && (
                                                        <div style={{ background: '#f0fdf4', border: '1px solid #bbf7d0', borderRadius: '6px', padding: '10px', marginBottom: '10px' }}>
                                                            <span style={{ fontSize: '0.7rem', fontWeight: 'bold', color: '#15803d', textTransform: 'uppercase', display: 'flex', gap: '5px' }}>
                                                                <ShieldCheck size={12} /> Moderator QA
                                                            </span>
                                                            {modResult.status && (
                                                                <span style={{ fontSize: '0.83rem', fontWeight: 'bold', color: modResult.status === 'C' || modResult.status === 'HC' ? '#166534' : modResult.status === 'NYC' ? '#991b1b' : '#64748b' }}>
                                                                    {getStatusLabel(modResult.status, 'mod', false)}
                                                                </span>
                                                            )}
                                                            {modResult.comment && <div style={{ fontSize: '0.8rem', color: '#15803d', fontStyle: 'italic', marginTop: '4px' }}>{modResult.comment}</div>}
                                                        </div>
                                                    )}

                                                    {(!isPrintMode && isActiveRole) && (
                                                        <div style={{ display: 'flex', gap: '10px', alignItems: 'flex-start', flexWrap: 'wrap', borderTop: '1px dashed #cbd5e1', paddingTop: '10px', marginTop: '10px' }}>
                                                            {block.requirePerCriterionTiming !== false && !canModerate && (
                                                                <div style={{ width: '100%', display: 'flex', alignItems: 'center', gap: '10px', marginBottom: '10px', background: '#f1f5f9', padding: '8px 12px', borderRadius: '6px', border: '1px solid #e2e8f0', flexWrap: 'wrap' }}>
                                                                    <Timer size={15} color="#64748b" style={{ flexShrink: 0 }} />
                                                                    <span style={{ fontSize: '0.78rem', fontWeight: 'bold', color: '#475569', minWidth: '80px' }}>Task Timer:</span>

                                                                    {!myResult.startTime ? (
                                                                        <button onClick={() => handleCriterionChange(block.id, i, 'startTime', new Date().toISOString())} className="ab-btn sm" style={{ background: '#10b981', color: 'white', border: 'none', padding: '4px 12px', borderRadius: '4px', fontSize: '0.74rem', display: 'flex', alignItems: 'center', gap: '4px', cursor: 'pointer' }}><Play size={12} /> Start</button>
                                                                    ) : (
                                                                        <div style={{ display: 'flex', gap: '15px', flexWrap: 'wrap', alignItems: 'center', flex: 1 }}>
                                                                            <div style={{ display: 'flex', alignItems: 'center', gap: '6px', fontSize: '0.74rem', color: '#334155' }}>
                                                                                <strong>Start:</strong>
                                                                                <input type="datetime-local" className="datetime-input" value={myResult.startTime ? moment(myResult.startTime).format('YYYY-MM-DDTHH:mm') : ''} onChange={(e) => handleCriterionChange(block.id, i, 'startTime', e.target.value ? new Date(e.target.value).toISOString() : '')} style={{ padding: '2px 6px', fontSize: '0.74rem', borderRadius: '4px', border: '1px solid #cbd5e1', background: 'white', color: 'black' }} />
                                                                            </div>

                                                                            {!myResult.endTime ? (
                                                                                <button onClick={() => handleCriterionChange(block.id, i, 'endTime', new Date().toISOString())} className="ab-btn sm" style={{ background: '#ef4444', color: 'white', border: 'none', padding: '4px 12px', borderRadius: '4px', fontSize: '0.74rem', display: 'flex', alignItems: 'center', gap: '4px', cursor: 'pointer' }}><Square size={12} /> Stop</button>
                                                                            ) : (
                                                                                <div style={{ display: 'flex', alignItems: 'center', gap: '10px' }}>
                                                                                    <div style={{ display: 'flex', alignItems: 'center', gap: '6px', fontSize: '0.74rem', color: '#334155' }}>
                                                                                        <strong>End:</strong>
                                                                                        <input type="datetime-local" className="datetime-input" value={myResult.endTime ? moment(myResult.endTime).format('YYYY-MM-DDTHH:mm') : ''} onChange={(e) => handleCriterionChange(block.id, i, 'endTime', e.target.value ? new Date(e.target.value).toISOString() : '')} style={{ padding: '2px 6px', fontSize: '0.74rem', borderRadius: '4px', border: '1px solid #cbd5e1', background: 'white', color: 'black' }} />
                                                                                    </div>
                                                                                    <span style={{ color: '#0ea5e9', fontWeight: 'bold', background: '#e0f2fe', padding: '4px 8px', borderRadius: '4px', fontSize: '0.74rem' }}>Duration: {durationStr}</span>
                                                                                </div>
                                                                            )}
                                                                        </div>
                                                                    )}
                                                                </div>
                                                            )}
                                                            <div style={{ display: 'flex', gap: '8px', flexWrap: 'wrap' }}>
                                                                {isSECAM ? (
                                                                    <>
                                                                        <label style={{ display: 'flex', alignItems: 'center', gap: '4px', fontSize: '0.78rem', background: myResult.status === 'HC' ? '#dcfce7' : '#f8fafc', padding: '6px 10px', borderRadius: '4px', border: myResult.status === 'HC' ? '2px solid #16a34a' : '1px solid #cbd5e1', color: myResult.status === 'HC' ? '#15803d' : '#64748b', fontWeight: 'bold', cursor: canModerate ? 'not-allowed' : 'pointer' }}>
                                                                            <input type="radio" disabled={canModerate} checked={myResult.status === 'HC'} onChange={() => handleCriterionChange(block.id, i, 'status', 'HC')} style={{ accentColor: '#16a34a' }} />
                                                                            L4: Highly Competent
                                                                        </label>
                                                                        <label style={{ display: 'flex', alignItems: 'center', gap: '4px', fontSize: '0.78rem', background: myResult.status === 'C' ? '#e0f2fe' : '#f8fafc', padding: '6px 10px', borderRadius: '4px', border: myResult.status === 'C' ? '2px solid #0284c7' : '1px solid #cbd5e1', color: myResult.status === 'C' ? '#0369a1' : '#64748b', fontWeight: 'bold', cursor: canModerate ? 'not-allowed' : 'pointer' }}>
                                                                            <input type="radio" disabled={canModerate} checked={myResult.status === 'C'} onChange={() => handleCriterionChange(block.id, i, 'status', 'C')} style={{ accentColor: '#0284c7' }} />
                                                                            L3: Competent
                                                                        </label>
                                                                        <label style={{ display: 'flex', alignItems: 'center', gap: '4px', fontSize: '0.78rem', background: myResult.status === 'DEV' ? '#fef3c7' : '#f8fafc', padding: '6px 10px', borderRadius: '4px', border: myResult.status === 'DEV' ? '2px solid #d97706' : '1px solid #cbd5e1', color: myResult.status === 'DEV' ? '#b45309' : '#64748b', fontWeight: 'bold', cursor: canModerate ? 'not-allowed' : 'pointer' }}>
                                                                            <input type="radio" disabled={canModerate} checked={myResult.status === 'DEV'} onChange={() => handleCriterionChange(block.id, i, 'status', 'DEV')} style={{ accentColor: '#d97706' }} />
                                                                            L2: Developing
                                                                        </label>
                                                                        <label style={{ display: 'flex', alignItems: 'center', gap: '4px', fontSize: '0.78rem', background: myResult.status === 'NYC' ? '#fee2e2' : '#f8fafc', padding: '6px 10px', borderRadius: '4px', border: myResult.status === 'NYC' ? '2px solid #ef4444' : '1px solid #cbd5e1', color: myResult.status === 'NYC' ? '#991b1b' : '#64748b', fontWeight: 'bold', cursor: canModerate ? 'not-allowed' : 'pointer' }}>
                                                                            <input type="radio" disabled={canModerate} checked={myResult.status === 'NYC'} onChange={() => handleCriterionChange(block.id, i, 'status', 'NYC')} style={{ accentColor: '#ef4444' }} />
                                                                            L1: NYC
                                                                        </label>
                                                                    </>
                                                                ) : (
                                                                    <>
                                                                        <label style={{ display: 'flex', alignItems: 'center', gap: '4px', fontSize: '0.8rem', background: myResult.status === 'C' ? '#dcfce7' : '#f8fafc', padding: '7px 11px', borderRadius: '4px', border: myResult.status === 'C' ? '2px solid #22c55e' : '1px solid #cbd5e1', color: myResult.status === 'C' ? '#166534' : '#64748b', fontWeight: 'bold', cursor: canModerate ? 'not-allowed' : 'pointer' }}>
                                                                            <input type="radio" disabled={canModerate} checked={myResult.status === 'C'} onChange={() => handleCriterionChange(block.id, i, 'status', 'C')} style={{ accentColor: '#22c55e' }} />
                                                                            {isMentor ? 'Observed ✓' : 'Competent (C)'}
                                                                        </label>
                                                                        <label style={{ display: 'flex', alignItems: 'center', gap: '4px', fontSize: '0.8rem', background: myResult.status === 'NYC' ? '#fee2e2' : '#f8fafc', padding: '7px 11px', borderRadius: '4px', border: myResult.status === 'NYC' ? '2px solid #ef4444' : '1px solid #cbd5e1', color: myResult.status === 'NYC' ? '#991b1b' : '#64748b', fontWeight: 'bold', cursor: canModerate ? 'not-allowed' : 'pointer' }}>
                                                                            <input type="radio" disabled={canModerate} checked={myResult.status === 'NYC'} onChange={() => handleCriterionChange(block.id, i, 'status', 'NYC')} style={{ accentColor: '#ef4444' }} />
                                                                            {isMentor ? 'Not Observed ✗' : 'NYC'}
                                                                        </label>
                                                                    </>
                                                                )}
                                                            </div>
                                                            <div style={{ flex: 1, minWidth: '240px' }}>
                                                                <textarea className="ab-input" disabled={canModerate && !isWorkplaceModule && !myResult.comment} rows={2} placeholder={isMentor ? "Supervisor observation notes..." : canModerate ? "Assessor's comments" : "Assessor comments / reasoning..."} value={myResult.comment} onChange={e => handleCriterionChange(block.id, i, 'comment', e.target.value)} style={{ fontSize: '0.82rem', width: '100%', border: '1px solid #e2e8f0', resize: 'vertical', background: 'white' }} />
                                                            </div>
                                                        </div>
                                                    )}
                                                </div>
                                            );
                                        })}

                                        <div className="sr-grade-box" style={{ borderTop: `1px dashed #cbd5e1`, marginTop: '1rem', paddingTop: '1rem' }}>
                                            {renderReadOnlyLayers()}
                                            {(!isPrintMode && isActiveRole) && renderActiveGradeControls(block.id)}
                                        </div>

                                        {block.requireObservationDeclaration !== false && !canModerate && (
                                            <div style={{ marginTop: '1.5rem', padding: '1.25rem', background: '#f8fafc', border: '1px solid #cbd5e1', borderRadius: '8px', borderLeft: `4px solid ${activeInkColor}` }}>
                                                <h4 style={{ fontSize: '0.84rem', color: '#0f172a', margin: '0 0 12px 0', textTransform: 'uppercase', display: 'flex', alignItems: 'center', gap: '6px' }}>
                                                    <ShieldCheck size={15} color={activeInkColor} />
                                                    {isWorkplaceModule ? 'Mentor Verification Declaration' : isSECAM ? 'SECAM Evaluation Declaration' : 'Observation Declaration'}
                                                </h4>

                                                {block.requireTimeTracking !== false && (
                                                    <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(180px, 1fr))', gap: '12px', marginBottom: '12px' }}>
                                                        {(['obsDate', 'obsStartTime', 'obsEndTime'] as const).map((field, fi) => {
                                                            const labels = ['Date of Observation', 'Session Start Time', 'Session End Time'];
                                                            const types = ['date', 'time', 'time'];
                                                            const val = decData[field];
                                                            return (
                                                                <div key={field}>
                                                                    <label style={{ fontSize: '0.73rem', fontWeight: 'bold', color: '#475569', marginBottom: '4px', display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                                                                        {labels[fi]}
                                                                        {isDeclarationInteractive && !isPrintMode && <button className="ab-text-btn" style={{ fontSize: '0.65rem', padding: 0 }} onClick={() => handleSetToNow(block.id, field)}>Set Now</button>}
                                                                    </label>
                                                                    {(!isDeclarationInteractive || isPrintMode)
                                                                        ? <div style={{ fontWeight: 'bold', fontSize: '0.85rem', color: '#0f172a' }}>{field === 'obsDate' ? (val ? moment(val).format('DD/MM/YYYY') : '—') : (val || '—')}</div>
                                                                        : <input type={types[fi]} className="ab-input" value={val || ''} onChange={e => handleGlobalChecklistChange(block.id, field, e.target.value)} />
                                                                    }
                                                                </div>
                                                            );
                                                        })}
                                                    </div>
                                                )}

                                                <label style={{ display: 'flex', alignItems: 'center', gap: '10px', fontSize: '0.82rem', color: '#0f172a', fontWeight: 'bold', background: decData.obsDeclaration ? '#eff6ff' : 'white', padding: '10px', borderRadius: '6px', border: '1px solid #bfdbfe', cursor: isDeclarationInteractive && !isPrintMode ? 'pointer' : 'default' }}>
                                                    <input type="checkbox" disabled={!isDeclarationInteractive || isPrintMode} checked={decData.obsDeclaration || false} onChange={e => handleGlobalChecklistChange(block.id, 'obsDeclaration', e.target.checked)} style={{ width: '17px', height: '17px', accentColor: isDeclarationInteractive ? activeInkColor : '#64748b' }} />
                                                    {isWorkplaceModule
                                                        ? 'I confirm that I have directly observed this learner performing the above workplace activities in a real work environment, and that the evidence submitted is authentic.'
                                                        : isSECAM
                                                            ? 'I officially declare that I have evaluated the learner performing these practical skills and verified their submission.'
                                                            : 'I officially declare that I have observed the learner performing these tasks and that the evidence was submitted by the learner.'}
                                                </label>
                                            </div>
                                        )}
                                    </div>
                                </div>
                            </div>
                        );
                    }

                    if (block.type === 'qcto_workplace') {
                        return (
                            <div key={block.id} className="sr-q-card" style={{ borderTop: '4px solid black', marginBottom: '1.75rem' }}>
                                <div className="sr-q-header">
                                    <div style={{ display: 'flex', alignItems: 'flex-start', gap: '10px', width: '100%' }}>
                                        <span className="sr-q-num" style={{ background: isSECAM ? '#e0f2fe' : '#ffe4e6', color: isSECAM ? '#0369a1' : '#e11d48', flexShrink: 0 }}>
                                            {isSECAM ? 'SECAM' : 'QCTO'}
                                        </span>
                                        <div style={{ display: 'flex', flexDirection: 'column', gap: '4px', flex: 1, minWidth: 0 }}>
                                            <CollapsiblePrompt
                                                html={`${block.weCode} – ${block.weTitle}`}
                                                isPrintMode={isPrintMode}
                                                maxHeight={140}
                                                fadeBg="#ffffff"
                                                style={{ color: '#073f4e', fontWeight: 600, fontSize: '0.86rem', margin: 0 }}
                                            />
                                            <span style={{ fontSize: '0.73rem', color: '#64748b' }}>
                                                {isMentor ? 'Workplace Experience — Mentor Verification' : isSECAM ? 'SECAM Practical Skill Evaluation' : 'Workplace Experience Checkpoint'}
                                            </span>
                                        </div>
                                    </div>
                                </div>

                                <div className="sr-q-body">
                                    {renderNetworkIDEToggleUI(block)}
                                    {renderBlockImages(block, openGallery)}
                                    {renderBlockFiles(block, openDocPreview)}
                                    {block.workActivities?.map((wa: any, actIdx: number) => {
                                        const taskKey = `wa_${wa.id}_task`;
                                        const dateKey = `wa_${wa.id}_date`;
                                        const task = learnerAns?.[taskKey] || '';
                                        const date = learnerAns?.[dateKey] || '';

                                        const mentorResult = fData.activityResults?.[actIdx] || { status: null, comment: '' };
                                        const assessorResult = aData.activityResults?.[actIdx] || { status: null, comment: '' };
                                        const modResult = mData.activityResults?.[actIdx] || { status: null, comment: '' };
                                        const myResult = activeData.activityResults?.[actIdx] || { status: null, comment: '' };

                                        return (
                                            <div key={wa.id} style={{ marginBottom: '1.5rem', border: '1px solid #cbd5e1', borderRadius: '8px', background: isActiveRole ? 'white' : '#f8fafc' }}>
                                                <div style={{ padding: '0.85rem 1rem', background: '#f8fafc', borderBottom: '1px solid #e2e8f0' }}>
                                                    <h4 style={{ margin: 0, color: '#073f4e', fontSize: '0.88rem' }}>{wa.code}: {cleanRichText(wa.description)}</h4>
                                                </div>
                                                <div style={{ padding: '1rem' }}>
                                                    <div style={{ marginBottom: '1.25rem' }}>
                                                        <div style={{ display: 'flex', gap: '20px', marginBottom: '12px', flexWrap: 'wrap' }}>
                                                            {task && (
                                                                <div style={{ flex: 1, minWidth: '250px' }}>
                                                                    <strong style={{ fontSize: '0.73rem', color: '#64748b' }}>Task Performed:</strong>
                                                                    <CollapsiblePrompt
                                                                        html={task}
                                                                        isPrintMode={isPrintMode}
                                                                        maxHeight={150}
                                                                        fadeBg={isActiveRole ? '#ffffff' : '#f8fafc'}
                                                                        style={{ marginTop: '4px', fontSize: '0.83rem' }}
                                                                    />
                                                                </div>
                                                            )}
                                                            {date && <div style={{ minWidth: '120px' }}><strong style={{ fontSize: '0.73rem', color: '#64748b' }}>Date:</strong><div style={{ marginTop: '4px', fontSize: '0.83rem' }}>{new Date(date).toLocaleDateString()}</div></div>}
                                                        </div>

                                                        {wa.evidenceItems?.map((evItem: any) => {
                                                            const seKey = `se_${evItem.id}`;
                                                            const rawSe = learnerAns?.[seKey];
                                                            const seData = typeof rawSe === 'string' ? { text: rawSe } : (rawSe || {});
                                                            const uploadedFiles = getNormalizedEvidenceFiles(seData, `${block.id}_se_${evItem.id}`);

                                                            return (
                                                                <div key={evItem.id} style={{ marginBottom: '1.25rem', background: '#f8fafc', padding: '10px', borderRadius: '6px', border: '1px solid #e2e8f0' }}>
                                                                    <span style={{ fontSize: '0.74rem', fontWeight: 'bold', color: '#e11d48', display: 'block', marginBottom: '8px' }}>
                                                                        Evidence: {evItem.code} - {cleanRichText(evItem.description)}
                                                                    </span>
                                                                    {uploadedFiles.length > 0 && <div style={{ marginBottom: '10px' }}><MultiFilePreview files={uploadedFiles} onOpenDocPreview={openDocPreview} /></div>}
                                                                    {seData.url && <div style={{ marginBottom: '10px' }}><UrlPreview url={seData.url} /></div>}
                                                                    {(seData.codeData || seData.code) && (
                                                                        <div style={{ marginBottom: '10px' }}>
                                                                            {renderResourceLinks(seData.codeData?.resourceLinks || seData.resourceLinks)}
                                                                            <ReviewCodeSandbox
                                                                                block={{ id: `${block.id}_se_${evItem.id}`, title: `Evidence: ${evItem.code}`, template: 'vanilla' }}
                                                                                learnerAns={seData.codeData || seData}
                                                                                submissionId={submission.id}
                                                                            />
                                                                        </div>
                                                                    )}
                                                                    {seData.text && (
                                                                        <CollapsiblePrompt
                                                                            html={seData.text}
                                                                            isPrintMode={isPrintMode}
                                                                            maxHeight={160}
                                                                            fadeBg="#f8fafc"
                                                                            style={{ fontSize: '0.83rem' }}
                                                                        />
                                                                    )}
                                                                    {(uploadedFiles.length === 0 && !seData.url && !seData.code && !seData.codeData && !seData.text) && <span style={{ fontSize: '0.78rem', color: '#94a3b8', fontStyle: 'italic' }}>No evidence attached for this item.</span>}
                                                                </div>
                                                            );
                                                        })}
                                                    </div>

                                                    <div style={{ borderTop: '1px dashed #cbd5e1', paddingTop: '1rem' }}>
                                                        {(isFacDone || mentorResult.status) && (!canFacilitatorMark || isPrintMode) && (
                                                            <div style={{ background: '#eff6ff', border: '1px solid #bfdbfe', borderRadius: '6px', padding: '10px', marginBottom: '10px' }}>
                                                                <span style={{ fontSize: '0.7rem', fontWeight: 'bold', color: '#1d4ed8', textTransform: 'uppercase', display: 'flex', gap: '5px' }}>
                                                                    <ShieldCheck size={12} /> {savedFacRole === 'mentor' ? 'Workplace Mentor Observation' : 'Facilitator Pre-Mark'}
                                                                </span>
                                                                <span style={{ fontSize: '0.83rem', fontWeight: 'bold', color: mentorResult.status === 'C' || mentorResult.status === 'HC' ? '#166534' : mentorResult.status === 'NYC' ? '#991b1b' : '#64748b' }}>
                                                                    {getStatusLabel(mentorResult.status, savedFacRole === 'mentor' ? 'mentor' : 'facilitator', true)}
                                                                </span>
                                                                {mentorResult.comment && <div style={{ fontSize: '0.8rem', color: '#1e40af', fontStyle: 'italic', marginTop: '4px' }}>{mentorResult.comment}</div>}
                                                            </div>
                                                        )}

                                                        {(isAssDone || assessorResult.status) && (!canGrade || isPrintMode) && (
                                                            <div style={{ background: '#fef2f2', border: '1px solid #fca5a5', borderRadius: '6px', padding: '10px', marginBottom: '10px' }}>
                                                                <span style={{ fontSize: '0.7rem', fontWeight: 'bold', color: '#b91c1c', textTransform: 'uppercase', display: 'flex', gap: '5px' }}>
                                                                    <AwardIcon size={12} /> Assessor Grade
                                                                </span>
                                                                <span style={{ fontSize: '0.83rem', fontWeight: 'bold', color: assessorResult.status === 'C' || assessorResult.status === 'HC' ? '#166534' : assessorResult.status === 'NYC' ? '#991b1b' : '#64748b' }}>
                                                                    {getStatusLabel(assessorResult.status, 'assessor', true)}
                                                                </span>
                                                                {assessorResult.comment && <div style={{ fontSize: '0.8rem', color: '#991b1b', fontStyle: 'italic', marginTop: '4px' }}>{assessorResult.comment}</div>}
                                                            </div>
                                                        )}

                                                        {(isModDone || modResult.status || modResult.comment) && (!canModerate || isPrintMode) && (
                                                            <div style={{ background: '#f0fdf4', border: '1px solid #bbf7d0', borderRadius: '6px', padding: '10px', marginBottom: '10px' }}>
                                                                <span style={{ fontSize: '0.7rem', fontWeight: 'bold', color: '#15803d', textTransform: 'uppercase', display: 'flex', gap: '5px' }}>
                                                                    <ShieldCheck size={12} /> Moderator QA
                                                                </span>
                                                                {modResult.status && (
                                                                    <span style={{ fontSize: '0.83rem', fontWeight: 'bold', color: modResult.status === 'C' || modResult.status === 'HC' ? '#166534' : modResult.status === 'NYC' ? '#991b1b' : '#64748b' }}>
                                                                        {getStatusLabel(modResult.status, 'mod', true)}
                                                                    </span>
                                                                )}
                                                                {modResult.comment && <div style={{ fontSize: '0.8rem', color: '#15803d', fontStyle: 'italic', marginTop: '4px' }}>{modResult.comment}</div>}
                                                            </div>
                                                        )}

                                                        {(!isPrintMode && isActiveRole) && (
                                                            <div style={{ display: 'flex', gap: '10px', alignItems: 'flex-start', flexWrap: 'wrap', borderTop: '1px dashed #cbd5e1', paddingTop: '10px', marginTop: '10px' }}>
                                                                <div style={{ display: 'flex', gap: '8px', flexWrap: 'wrap' }}>
                                                                    {isSECAM ? (
                                                                        <>
                                                                            <label style={{ display: 'flex', alignItems: 'center', gap: '4px', fontSize: '0.78rem', background: myResult.status === 'HC' ? '#dcfce7' : '#f8fafc', padding: '6px 10px', borderRadius: '4px', border: myResult.status === 'HC' ? '2px solid #16a34a' : '1px solid #cbd5e1', color: myResult.status === 'HC' ? '#15803d' : '#64748b', fontWeight: 'bold', cursor: canModerate ? 'not-allowed' : 'pointer' }}>
                                                                                <input type="radio" disabled={canModerate} checked={myResult.status === 'HC'} onChange={() => handleActivityStatusChange(block.id, actIdx, 'HC')} style={{ accentColor: '#16a34a' }} />
                                                                                L4: Highly Competent
                                                                            </label>
                                                                            <label style={{ display: 'flex', alignItems: 'center', gap: '4px', fontSize: '0.78rem', background: myResult.status === 'C' ? '#e0f2fe' : '#f8fafc', padding: '6px 10px', borderRadius: '4px', border: myResult.status === 'C' ? '2px solid #0284c7' : '1px solid #cbd5e1', color: myResult.status === 'C' ? '#0369a1' : '#64748b', fontWeight: 'bold', cursor: canModerate ? 'not-allowed' : 'pointer' }}>
                                                                                <input type="radio" disabled={canModerate} checked={myResult.status === 'C'} onChange={() => handleActivityStatusChange(block.id, actIdx, 'C')} style={{ accentColor: '#0284c7' }} />
                                                                                L3: Competent
                                                                            </label>
                                                                            <label style={{ display: 'flex', alignItems: 'center', gap: '4px', fontSize: '0.78rem', background: myResult.status === 'DEV' ? '#fef3c7' : '#f8fafc', padding: '6px 10px', borderRadius: '4px', border: myResult.status === 'DEV' ? '2px solid #d97706' : '1px solid #cbd5e1', color: myResult.status === 'DEV' ? '#b45309' : '#64748b', fontWeight: 'bold', cursor: canModerate ? 'not-allowed' : 'pointer' }}>
                                                                                <input type="radio" disabled={canModerate} checked={myResult.status === 'DEV'} onChange={() => handleActivityStatusChange(block.id, actIdx, 'DEV')} style={{ accentColor: '#d97706' }} />
                                                                                L2: Developing
                                                                            </label>
                                                                            <label style={{ display: 'flex', alignItems: 'center', gap: '4px', fontSize: '0.78rem', background: myResult.status === 'NYC' ? '#fee2e2' : '#f8fafc', padding: '6px 10px', borderRadius: '4px', border: myResult.status === 'NYC' ? '2px solid #ef4444' : '1px solid #cbd5e1', color: myResult.status === 'NYC' ? '#991b1b' : '#64748b', fontWeight: 'bold', cursor: canModerate ? 'not-allowed' : 'pointer' }}>
                                                                                <input type="radio" disabled={canModerate} checked={myResult.status === 'NYC'} onChange={() => handleActivityStatusChange(block.id, actIdx, 'NYC')} style={{ accentColor: '#ef4444' }} />
                                                                                L1: NYC
                                                                            </label>
                                                                        </>
                                                                    ) : (
                                                                        <>
                                                                            <label style={{ display: 'flex', alignItems: 'center', gap: '4px', fontSize: '0.8rem', background: myResult.status === 'C' ? '#dcfce7' : '#f8fafc', padding: '7px 11px', borderRadius: '4px', border: myResult.status === 'C' ? '2px solid #22c55e' : '1px solid #cbd5e1', color: myResult.status === 'C' ? '#166534' : '#64748b', fontWeight: 'bold', cursor: canModerate ? 'not-allowed' : 'pointer' }}>
                                                                                <input type="radio" disabled={canModerate} checked={myResult.status === 'C'} onChange={() => handleActivityStatusChange(block.id, actIdx, 'C')} style={{ accentColor: '#22c55e' }} />
                                                                                {isMentor ? 'Verified ✓' : 'Competent (C)'}
                                                                            </label>
                                                                            <label style={{ display: 'flex', alignItems: 'center', gap: '4px', fontSize: '0.8rem', background: myResult.status === 'NYC' ? '#fee2e2' : '#f8fafc', padding: '7px 11px', borderRadius: '4px', border: myResult.status === 'NYC' ? '2px solid #ef4444' : '1px solid #cbd5e1', color: myResult.status === 'NYC' ? '#991b1b' : '#64748b', fontWeight: 'bold', cursor: canModerate ? 'not-allowed' : 'pointer' }}>
                                                                                <input type="radio" disabled={canModerate} checked={myResult.status === 'NYC'} onChange={() => handleActivityStatusChange(block.id, actIdx, 'NYC')} style={{ accentColor: '#ef4444' }} />
                                                                                {isMentor ? 'Not Verified ✗' : 'NYC'}
                                                                            </label>
                                                                        </>
                                                                    )}
                                                                </div>
                                                                <div style={{ flex: 1, minWidth: '240px' }}>
                                                                    <textarea className="ab-input" disabled={canModerate && !myResult.comment} rows={2} placeholder={isMentor ? "Supervisor verification notes..." : canModerate ? "Assessor's comments" : "Assessor comments / reasoning..."} value={myResult.comment} onChange={e => handleActivityCommentChange(block.id, actIdx, e.target.value)} style={{ fontSize: '0.82rem', width: '100%', border: '1px solid #e2e8f0', resize: 'vertical', background: 'white' }} />
                                                                </div>
                                                            </div>
                                                        )}
                                                    </div>
                                                </div>
                                            </div>
                                        );
                                    })}
                                    <div className="ap-workplace__toggles" style={{ marginTop: '1rem' }}>
                                        {block.requireSelfAssessment !== false && (
                                            <label className={`ap-workplace__toggle${learnerAns?.selfAssessmentDone ? ' ap-workplace__toggle--checked' : ''}`}>
                                                <CheckCircle size={16} color={learnerAns?.selfAssessmentDone ? 'var(--mlab-green)' : 'var(--mlab-grey-light)'} />
                                                <span className="ap-workplace__toggle-label" style={{ color: learnerAns?.selfAssessmentDone ? 'black' : 'var(--mlab-grey-light)' }}>Learner completed self-assessment.</span>
                                            </label>
                                        )}
                                        {block.requireGoalPlanning !== false && (
                                            <label className={`ap-workplace__toggle${learnerAns?.goalPlanningDone ? ' ap-workplace__toggle--checked' : ''}`}>
                                                <CheckCircle size={16} color={learnerAns?.goalPlanningDone ? 'var(--mlab-green)' : 'var(--mlab-grey-light)'} />
                                                <span className="ap-workplace__toggle-label" style={{ color: learnerAns?.goalPlanningDone ? 'black' : 'var(--mlab-grey-light)' }}>Learner updated goal planning document.</span>
                                            </label>
                                        )}
                                    </div>

                                    <div className="sr-grade-box" style={{ borderTop: `1px dashed #cbd5e1`, marginTop: '1rem', paddingTop: '1rem' }}>
                                        {renderReadOnlyLayers()}
                                        {(!isPrintMode && isActiveRole) && renderActiveGradeControls(block.id)}
                                    </div>

                                    {block.requireObservationDeclaration !== false && !canModerate && (
                                        <div style={{ marginTop: '1.5rem', padding: '1.25rem', background: '#f8fafc', border: '1px solid #cbd5e1', borderRadius: '8px', borderLeft: `4px solid ${activeInkColor}` }}>
                                            <h4 style={{ fontSize: '0.84rem', color: '#0f172a', margin: '0 0 12px 0', textTransform: 'uppercase', display: 'flex', alignItems: 'center', gap: '6px' }}>
                                                <ShieldCheck size={15} color={activeInkColor} />
                                                {isWorkplaceModule ? 'Mentor Verification Declaration' : isSECAM ? 'SECAM Evaluation Declaration' : 'Observation Declaration'}
                                            </h4>

                                            {block.requireTimeTracking !== false && (
                                                <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(180px, 1fr))', gap: '12px', marginBottom: '12px' }}>
                                                    {(['obsDate', 'obsStartTime', 'obsEndTime'] as const).map((field, fi) => {
                                                        const labels = ['Date of Observation', 'Session Start Time', 'Session End Time'];
                                                        const types = ['date', 'time', 'time'];
                                                        const val = decData[field];
                                                        return (
                                                            <div key={field}>
                                                                <label style={{ fontSize: '0.73rem', fontWeight: 'bold', color: '#475569', marginBottom: '4px', display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                                                                    {labels[fi]}
                                                                    {isDeclarationInteractive && !isPrintMode && <button className="ab-text-btn" style={{ fontSize: '0.65rem', padding: 0 }} onClick={() => handleSetToNow(block.id, field)}>Set Now</button>}
                                                                </label>
                                                                {(!isDeclarationInteractive || isPrintMode)
                                                                    ? <div style={{ fontWeight: 'bold', fontSize: '0.85rem', color: '#0f172a' }}>{field === 'obsDate' ? (val ? moment(val).format('DD/MM/YYYY') : '—') : (val || '—')}</div>
                                                                    : <input type={types[fi]} className="ab-input" value={val || ''} onChange={e => handleGlobalChecklistChange(block.id, field, e.target.value)} />
                                                                }
                                                            </div>
                                                        );
                                                    })}
                                                </div>
                                            )}

                                            <label style={{ display: 'flex', alignItems: 'center', gap: '10px', fontSize: '0.82rem', color: '#0f172a', fontWeight: 'bold', background: decData.obsDeclaration ? '#eff6ff' : 'white', padding: '10px', borderRadius: '6px', border: '1px solid #bfdbfe', cursor: isDeclarationInteractive && !isPrintMode ? 'pointer' : 'default' }}>
                                                <input type="checkbox" disabled={!isDeclarationInteractive || isPrintMode} checked={decData.obsDeclaration || false} onChange={e => handleGlobalChecklistChange(block.id, 'obsDeclaration', e.target.checked)} style={{ width: '17px', height: '17px', accentColor: isDeclarationInteractive ? activeInkColor : '#64748b' }} />
                                                {isWorkplaceModule
                                                    ? 'I confirm that I have directly observed this learner performing the above workplace activities in a real work environment, and that the evidence submitted is authentic.'
                                                    : isSECAM
                                                        ? 'I officially declare that I have evaluated the learner performing these practical skills and verified their submission.'
                                                        : 'I officially declare that I have observed the learner performing these tasks and that the evidence was submitted by the learner.'}
                                            </label>
                                        </div>
                                    )}
                                </div>
                            </div>
                        );
                    }
                }
                return null;
            })}
        </>
    );
};








// // src/pages/FacilitatorDashboard/SubmissionReview/SubmissionReview/SubmissionReviewBlocks.tsx

// import React, { useState, useEffect, useRef, useMemo, useCallback } from 'react';
// import { createPortal } from 'react-dom';
// import {
//     Award, Check, CheckCircle, X, Edit3, Info, Layers, FileText, Mic,
//     UploadCloud, Code, Link as LinkIcon, CalendarRange, Timer, Play, Square,
//     ShieldCheck, Award as AwardIcon, BarChart, AlertCircle, Sigma, Lock, Loader2,
//     ChevronDown, ChevronUp, ChevronLeft, ChevronRight, Globe, Github, Figma,
//     Smartphone, ExternalLink, Image as ImageIcon, Maximize, ZoomIn, ZoomOut, Eye
// } from 'lucide-react';
// import { DocumentPreviewModal, type PreviewDocumentItem } from '../../../../components/common/DocumentPreviewModal/DocumentPreviewModal';
// import moment from 'moment';
// import { LogbookHoursTally } from './SubmissionReviewHelpers';
// import { FilePreview, UrlPreview } from './SubmissionReviewPreviews';
// import '../SubmissionReview';
// import { CodeSandboxPlayer } from '../../../../components/common/CodeSandboxPlayer/CodeSandboxPlayer';

// import { getStorage, ref as fbStorageRef, getBytes } from 'firebase/storage';
// import { getFirestore, doc, updateDoc, setDoc } from 'firebase/firestore';
// import { CartesianPlane } from '@zakq/axisjs';
// import "mathlive";

// import katex from "katex";
// import "katex/dist/katex.min.css";

// (window as any).katex = katex;

// const POINT_COLORS = ["#ef4444", "#2563eb", "#94c73d", "#f59e0b", "#a855f7", "#0891b2"];

// // ─── TYPES & SECAM EXTENSIONS ────────────────────────────────────────────────
// export type SECAMLevel = 1 | 2 | 3 | 4;
// export type CompetencyStatus = 'HC' | 'C' | 'DEV' | 'NYC' | '1' | '2' | '3' | '4' | null;

// export interface CriterionResult {
//     status: CompetencyStatus;
//     level?: SECAMLevel | null;
//     comment: string;
//     startTime: string;
//     endTime: string;
// }

// export interface WorkplaceActivityResult {
//     status: CompetencyStatus;
//     level?: SECAMLevel | null;
//     comment: string;
// }

// export interface GradeData {
//     score: number;
//     feedback: string;
//     isCorrect?: boolean | null;
//     criteriaResults?: CriterionResult[];
//     activityResults?: WorkplaceActivityResult[];
//     obsDate?: string;
//     obsStartTime?: string;
//     obsEndTime?: string;
//     obsDeclaration?: boolean;
// }

// // ─── PROPS INTERFACE ─────────────────────────────────────────────────────────
// interface RenderBlocksProps {
//     isSECAM?: boolean;
//     assessment: any;
//     submission: any;
//     facBreakdown: Record<string, GradeData>;
//     assBreakdown: Record<string, GradeData>;
//     modBreakdown: Record<string, GradeData>;
//     activeTabs: Record<string, string>;
//     setActiveTabs: (tabs: Record<string, string>) => void;
//     sectionTotals: Record<string, { total: number; awarded: number }>;

//     // Flags
//     isPrintMode: boolean;
//     canFacilitatorMark: boolean;
//     canGrade: boolean;
//     canModerate: boolean;
//     isFacDone: boolean;
//     isAssDone: boolean;
//     isModDone: boolean;
//     isMentor: boolean;
//     isWorkplaceModule: boolean;
//     savedFacRole: string;
//     facReadOnlyLabel: string;

//     // Handlers
//     handleVisualMark: (blockId: string, isCorrect: boolean, maxMarks: number) => void;
//     handleScoreChange: (blockId: string, score: number, max: number) => void;
//     handleFeedbackChange: (blockId: string, feedback: string) => void;
//     handleCriterionChange: (blockId: string, index: number, field: keyof CriterionResult, value: any) => void;
//     handleActivityStatusChange: (blockId: string, index: number, status: CompetencyStatus) => void;
//     handleActivityCommentChange: (blockId: string, index: number, comment: string) => void;
//     handleGlobalChecklistChange: (blockId: string, field: 'obsDate' | 'obsStartTime' | 'obsEndTime' | 'obsDeclaration', value: any) => void;
//     handleSetToNow: (blockId: string, field: 'obsDate' | 'obsStartTime' | 'obsEndTime') => void;
// }

// const getAnswerString = (ans: any): string => {
//     if (ans === null || ans === undefined) return '';
//     if (typeof ans === 'string') return ans;
//     if (typeof ans === 'number' || typeof ans === 'boolean') return String(ans);
//     if (typeof ans === 'object') {
//         return ans.text || ans.equation || ans.value || ans.content || ans.html || ans.url || ans.uploadUrl || ans.code || '';
//     }
//     return '';
// };

// const cleanRichText = (html?: any): string => {
//     const str = getAnswerString(html);
//     if (!str) return '';
//     return str.replace(/\u00A0/g, ' ');
// };

// const getNormalizedEvidenceFiles = (itemObj: any, fallbackPrefix: string): Array<{ id: string; url: string; name: string }> => {
//     if (!itemObj || typeof itemObj !== 'object') return [];
//     if (Array.isArray(itemObj.uploadUrls) && itemObj.uploadUrls.length > 0) {
//         return itemObj.uploadUrls.map((item: any, idx: number) => ({
//             id: item.id || `${fallbackPrefix}-${idx}`,
//             url: item.url,
//             name: item.name || decodeURIComponent(String(item.url || '').split('/').pop()?.split('?')[0] || 'Uploaded_Evidence')
//         }));
//     }
//     if (itemObj.uploadUrl) {
//         return [{
//             id: `${fallbackPrefix}-legacy`,
//             url: itemObj.uploadUrl,
//             name: decodeURIComponent(String(itemObj.uploadUrl).split('/').pop()?.split('?')[0] || 'Uploaded_Evidence')
//         }];
//     }
//     return [];
// };

// const MultiFilePreview: React.FC<{
//     files: Array<{ id: string; url: string; name: string }>;
//     onOpenDocPreview?: (documents: PreviewDocumentItem[], index: number) => void;
// }> = ({ files, onOpenDocPreview }) => {
//     if (!files || files.length === 0) return null;

//     if (files.length === 1) {
//         const single = files[0];
//         return (
//             <div style={{ display: 'flex', flexDirection: 'column', gap: '8px' }}>
//                 {onOpenDocPreview && (
//                     <div className="no-print" style={{ display: 'flex', justifyContent: 'flex-end' }}>
//                         <button
//                             type="button"
//                             onClick={() => onOpenDocPreview(files, 0)}
//                             style={{
//                                 display: 'inline-flex', alignItems: 'center', gap: '5px',
//                                 padding: '5px 11px', borderRadius: '5px', fontSize: '0.75rem', fontWeight: 700,
//                                 background: '#eff6ff', border: '1px solid #bfdbfe', color: '#0369a1', cursor: 'pointer'
//                             }}
//                         >
//                             <Eye size={13} /> Open in Document Viewer
//                         </button>
//                     </div>
//                 )}
//                 <FilePreview url={single.url} />
//             </div>
//         );
//     }

//     return (
//         <div style={{ display: 'flex', flexDirection: 'column', gap: '12px' }}>
//             <div style={{ fontSize: '0.74rem', fontWeight: 700, textTransform: 'uppercase', letterSpacing: '0.05em', color: '#475569' }}>
//                 Uploaded Evidence Files ({files.length})
//             </div>
//             {files.map((item, idx) => (
//                 <div key={item.id || idx} style={{ display: 'flex', flexDirection: 'column', gap: '6px' }}>
//                     <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: '8px', flexWrap: 'wrap' }}>
//                         <span style={{ fontSize: '0.76rem', fontWeight: 700, color: '#073f4e' }}>
//                             #{String(idx + 1).padStart(2, '0')} · {item.name}
//                         </span>
//                         {onOpenDocPreview && (
//                             <button
//                                 type="button"
//                                 className="no-print"
//                                 onClick={() => onOpenDocPreview(files, idx)}
//                                 style={{
//                                     display: 'inline-flex', alignItems: 'center', gap: '5px',
//                                     padding: '4px 10px', borderRadius: '5px', fontSize: '0.72rem', fontWeight: 700,
//                                     background: '#eff6ff', border: '1px solid #bfdbfe', color: '#0369a1', cursor: 'pointer'
//                                 }}
//                             >
//                                 <Eye size={12} /> View in Modal
//                             </button>
//                         )}
//                     </div>
//                     <FilePreview url={item.url} />
//                 </div>
//             ))}
//         </div>
//     );
// };

// /* ── DRAGGABLE HORIZONTAL STRIP WITH LEFT/RIGHT ARROWS ── */
// const ReviewHorizontalStrip: React.FC<{
//     icon: React.ReactNode;
//     label: string;
//     itemCount: number;
//     children: React.ReactNode;
// }> = ({ icon, label, itemCount, children }) => {
//     const stripRef = useRef<HTMLDivElement>(null);
//     const [canScrollLeft, setCanScrollLeft] = useState(false);
//     const [canScrollRight, setCanScrollRight] = useState(false);
//     const [isDragging, setIsDragging] = useState(false);

//     const dragState = useRef({
//         isDown: false,
//         startX: 0,
//         scrollLeft: 0,
//         hasDragged: false,
//     });

//     const updateScrollButtons = useCallback(() => {
//         const el = stripRef.current;
//         if (!el) return;
//         setCanScrollLeft(el.scrollLeft > 2);
//         setCanScrollRight(el.scrollLeft + el.clientWidth < el.scrollWidth - 2);
//     }, []);

//     useEffect(() => {
//         updateScrollButtons();
//         const el = stripRef.current;
//         if (!el) return;

//         const observer = new ResizeObserver(updateScrollButtons);
//         observer.observe(el);
//         window.addEventListener('resize', updateScrollButtons);

//         return () => {
//             observer.disconnect();
//             window.removeEventListener('resize', updateScrollButtons);
//         };
//     }, [itemCount, updateScrollButtons]);

//     const scrollByStep = (dir: 'left' | 'right') => {
//         const el = stripRef.current;
//         if (!el) return;
//         el.scrollBy({
//             left: dir === 'left' ? -270 : 270,
//             behavior: 'smooth',
//         });
//     };

//     const handleMouseDown = (e: React.MouseEvent<HTMLDivElement>) => {
//         const target = e.target as HTMLElement;
//         if (target.closest('input, button, a, textarea, select')) return;
//         const el = stripRef.current;
//         if (!el || el.scrollWidth <= el.clientWidth) return;

//         dragState.current = {
//             isDown: true,
//             startX: e.pageX - el.offsetLeft,
//             scrollLeft: el.scrollLeft,
//             hasDragged: false,
//         };
//         setIsDragging(true);
//     };

//     const handleMouseMove = (e: React.MouseEvent<HTMLDivElement>) => {
//         if (!dragState.current.isDown) return;
//         const el = stripRef.current;
//         if (!el) return;
//         const x = e.pageX - el.offsetLeft;
//         const delta = x - dragState.current.startX;
//         if (Math.abs(delta) > 4) {
//             dragState.current.hasDragged = true;
//         }
//         if (dragState.current.hasDragged) {
//             e.preventDefault();
//             el.scrollLeft = dragState.current.scrollLeft - delta * 1.25;
//             updateScrollButtons();
//         }
//     };

//     const stopDragging = () => {
//         if (!dragState.current.isDown) return;
//         dragState.current.isDown = false;
//         setIsDragging(false);
//     };

//     const handleClickCapture = (e: React.MouseEvent<HTMLDivElement>) => {
//         if (dragState.current.hasDragged) {
//             e.stopPropagation();
//             e.preventDefault();
//             dragState.current.hasDragged = false;
//         }
//     };

//     const isOverflowing = canScrollLeft || canScrollRight;

//     const arrowBtnStyle = (disabled: boolean): React.CSSProperties => ({
//         display: 'inline-flex',
//         alignItems: 'center',
//         justifyContent: 'center',
//         width: '26px',
//         height: '26px',
//         borderRadius: '5px',
//         background: '#ffffff',
//         border: '1px solid #cbd5e1',
//         color: '#073f4e',
//         cursor: disabled ? 'not-allowed' : 'pointer',
//         opacity: disabled ? 0.35 : 1,
//         transition: 'all 0.15s ease',
//     });

//     return (
//         <div className="no-print" style={{ margin: '0.85rem 0', display: 'flex', flexDirection: 'column', gap: '8px', minWidth: 0 }}>
//             <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: '8px' }}>
//                 <span style={{ display: 'inline-flex', alignItems: 'center', gap: '6px', fontSize: '0.72rem', fontWeight: 700, textTransform: 'uppercase', letterSpacing: '0.06em', color: '#475569' }}>
//                     {icon} {label}
//                 </span>

//                 {isOverflowing && (
//                     <div style={{ display: 'inline-flex', alignItems: 'center', gap: '6px' }}>
//                         <span style={{ fontSize: '0.7rem', color: '#64748b' }}>Drag or use arrows</span>
//                         <button
//                             type="button"
//                             style={arrowBtnStyle(!canScrollLeft)}
//                             onClick={() => scrollByStep('left')}
//                             disabled={!canScrollLeft}
//                             title="Scroll left"
//                             aria-label="Scroll left"
//                         >
//                             <ChevronLeft size={14} />
//                         </button>
//                         <button
//                             type="button"
//                             style={arrowBtnStyle(!canScrollRight)}
//                             onClick={() => scrollByStep('right')}
//                             disabled={!canScrollRight}
//                             title="Scroll right"
//                             aria-label="Scroll right"
//                         >
//                             <ChevronRight size={14} />
//                         </button>
//                     </div>
//                 )}
//             </div>

//             <div
//                 ref={stripRef}
//                 onScroll={updateScrollButtons}
//                 onMouseDown={handleMouseDown}
//                 onMouseMove={handleMouseMove}
//                 onMouseUp={stopDragging}
//                 onMouseLeave={stopDragging}
//                 onClickCapture={handleClickCapture}
//                 onDragStart={(e) => e.preventDefault()}
//                 style={{
//                     display: 'flex',
//                     flexDirection: 'row',
//                     alignItems: 'stretch',
//                     gap: '12px',
//                     overflowX: 'auto',
//                     paddingBottom: '6px',
//                     width: '100%',
//                     cursor: isDragging ? 'grabbing' : isOverflowing ? 'grab' : 'default',
//                     userSelect: isDragging ? 'none' : 'auto',
//                 }}
//             >
//                 {children}
//             </div>
//         </div>
//     );
// };

// /* ── MULTI-IMAGE FULLSCREEN LIGHTBOX WITH ZOOM, PAN & GALLERY NAVIGATION ── */
// const ReviewFullscreenImageModal: React.FC<{
//     images: Array<{ id?: string; url: string; caption?: string }>;
//     initialIndex?: number;
//     onClose: () => void;
// }> = ({ images, initialIndex = 0, onClose }) => {
//     const [currentIndex, setCurrentIndex] = useState(initialIndex);
//     const [scale, setScale] = useState(1);
//     const [position, setPosition] = useState({ x: 0, y: 0 });
//     const [isDragging, setIsDragging] = useState(false);
//     const [dragStart, setDragStart] = useState({ x: 0, y: 0 });

//     const activeImg = images[currentIndex] || images[0];
//     const hasMultiple = images.length > 1;

//     const goPrev = useCallback(() => {
//         setCurrentIndex(i => (i - 1 + images.length) % images.length);
//         setScale(1);
//         setPosition({ x: 0, y: 0 });
//     }, [images.length]);

//     const goNext = useCallback(() => {
//         setCurrentIndex(i => (i + 1) % images.length);
//         setScale(1);
//         setPosition({ x: 0, y: 0 });
//     }, [images.length]);

//     useEffect(() => {
//         const onKey = (e: KeyboardEvent) => {
//             if (e.key === 'Escape') onClose();
//             if (hasMultiple && e.key === 'ArrowLeft') goPrev();
//             if (hasMultiple && e.key === 'ArrowRight') goNext();
//         };
//         window.addEventListener('keydown', onKey);
//         return () => window.removeEventListener('keydown', onKey);
//     }, [hasMultiple, goPrev, goNext, onClose]);

//     const handleWheel = (e: React.WheelEvent) => {
//         e.stopPropagation();
//         setScale(prev => Math.max(0.5, Math.min(prev - e.deltaY * 0.005, 5)));
//     };

//     const handleMouseDown = (e: React.MouseEvent) => {
//         e.stopPropagation();
//         setIsDragging(true);
//         setDragStart({ x: e.clientX - position.x, y: e.clientY - position.y });
//     };

//     const handleMouseMove = (e: React.MouseEvent) => {
//         if (!isDragging) return;
//         e.stopPropagation();
//         setPosition({ x: e.clientX - dragStart.x, y: e.clientY - dragStart.y });
//     };

//     const handleMouseUp = (e: React.MouseEvent) => {
//         e.stopPropagation();
//         setIsDragging(false);
//     };

//     const zoomIn = (e: React.MouseEvent) => { e.stopPropagation(); setScale(p => Math.min(p + 0.5, 5)); };
//     const zoomOut = (e: React.MouseEvent) => { e.stopPropagation(); setScale(p => Math.max(p - 0.5, 0.5)); };
//     const resetZoom = (e: React.MouseEvent) => { e.stopPropagation(); setScale(1); setPosition({ x: 0, y: 0 }); };

//     const btnStyle: React.CSSProperties = {
//         background: 'rgba(255,255,255,0.1)', border: 'none', color: 'white', padding: '10px',
//         borderRadius: '50%', cursor: 'pointer', display: 'flex', alignItems: 'center',
//         justifyContent: 'center', transition: 'background 0.2s', backdropFilter: 'blur(4px)'
//     };

//     const navBtnStyle: React.CSSProperties = {
//         position: 'absolute', top: '50%', transform: 'translateY(-50%)', zIndex: 12,
//         background: 'rgba(15, 23, 42, 0.78)', border: '1px solid rgba(255,255,255,0.25)',
//         color: 'white', width: '44px', height: '44px', borderRadius: '50%',
//         cursor: 'pointer', display: 'flex', alignItems: 'center', justifyContent: 'center',
//         backdropFilter: 'blur(4px)'
//     };

//     if (!activeImg) return null;

//     return createPortal(
//         <div
//             style={{
//                 position: 'fixed', inset: 0, zIndex: 999999, background: 'rgba(15, 23, 42, 0.95)',
//                 display: 'flex', flexDirection: 'column', alignItems: 'center', justifyContent: 'center',
//                 backdropFilter: 'blur(8px)', overflow: 'hidden'
//             }}
//             onWheel={handleWheel}
//             onMouseMove={handleMouseMove}
//             onMouseUp={handleMouseUp}
//             onMouseLeave={handleMouseUp}
//             onClick={onClose}
//         >
//             <div
//                 style={{ position: 'absolute', top: '20px', right: '20px', display: 'flex', alignItems: 'center', gap: '10px', zIndex: 10 }}
//                 onClick={e => e.stopPropagation()}
//                 onMouseDown={e => e.stopPropagation()}
//             >
//                 {hasMultiple && (
//                     <span style={{ color: 'white', fontSize: '0.8rem', fontWeight: 700, background: 'rgba(255,255,255,0.12)', padding: '6px 12px', borderRadius: '999px' }}>
//                         {currentIndex + 1} / {images.length}
//                     </span>
//                 )}
//                 <button onClick={zoomOut} style={btnStyle} title="Zoom Out"><ZoomOut size={20} /></button>
//                 <button onClick={resetZoom} style={btnStyle} title="Reset Zoom"><Maximize size={20} /></button>
//                 <button onClick={zoomIn} style={btnStyle} title="Zoom In"><ZoomIn size={20} /></button>
//                 <div style={{ width: '1px', height: '24px', background: 'rgba(255,255,255,0.2)', margin: '0 5px' }} />
//                 <button onClick={onClose} style={{ ...btnStyle, background: 'rgba(239, 68, 68, 0.8)' }} title="Close"><X size={20} /></button>
//             </div>

//             {hasMultiple && (
//                 <>
//                     <button
//                         type="button"
//                         style={{ ...navBtnStyle, left: '20px' }}
//                         onClick={(e) => { e.stopPropagation(); goPrev(); }}
//                         title="Previous image"
//                     >
//                         <ChevronLeft size={22} />
//                     </button>
//                     <button
//                         type="button"
//                         style={{ ...navBtnStyle, right: '20px' }}
//                         onClick={(e) => { e.stopPropagation(); goNext(); }}
//                         title="Next image"
//                     >
//                         <ChevronRight size={22} />
//                     </button>
//                 </>
//             )}

//             <div
//                 style={{
//                     transform: `translate(${position.x}px, ${position.y}px) scale(${scale})`,
//                     transition: isDragging ? 'none' : 'transform 0.1s ease-out',
//                     cursor: isDragging ? 'grabbing' : 'grab',
//                     display: 'flex', flexDirection: 'column', alignItems: 'center'
//                 }}
//                 onMouseDown={handleMouseDown}
//                 onClick={e => e.stopPropagation()}
//             >
//                 <img
//                     src={activeImg.url}
//                     alt={activeImg.caption || `Attachment ${currentIndex + 1}`}
//                     crossOrigin="anonymous"
//                     draggable={false}
//                     style={{
//                         maxWidth: '90vw',
//                         maxHeight: '80vh',
//                         objectFit: 'contain',
//                         borderRadius: '8px',
//                         boxShadow: '0 25px 50px -12px rgba(0, 0, 0, 0.5)',
//                         pointerEvents: 'none'
//                     }}
//                 />
//                 {activeImg.caption && (
//                     <p style={{ color: 'white', marginTop: '15px', fontSize: '1rem', background: 'rgba(0,0,0,0.5)', padding: '8px 16px', borderRadius: '20px', pointerEvents: 'none' }}>
//                         {activeImg.caption}
//                     </p>
//                 )}
//             </div>
//             <div style={{ position: 'absolute', bottom: '20px', color: 'rgba(255,255,255,0.6)', fontSize: '0.8rem', pointerEvents: 'none', background: 'rgba(0,0,0,0.45)', padding: '6px 14px', borderRadius: '20px' }}>
//                 Scroll to zoom • Click and drag to pan{hasMultiple ? ' • Use ← / → arrows to switch images' : ''}
//             </div>
//         </div>,
//         document.body
//     );
// };

// const RichMathText: React.FC<{ html?: any; className?: string; style?: React.CSSProperties }> = ({ html, className, style }) => {
//     const containerRef = useRef<HTMLDivElement>(null);
//     const safeHtml = cleanRichText(html);

//     useEffect(() => {
//         if (!containerRef.current || !safeHtml) return;

//         // @ts-ignore
//         import('katex/dist/contrib/auto-render.mjs').then((module) => {
//             if (containerRef.current) {
//                 module.default(containerRef.current, {
//                     delimiters: [
//                         { left: '$$', right: '$$', display: true },
//                         { left: '$', right: '$', display: false },
//                         { left: '\\(', right: '\\)', display: false },
//                         { left: '\\[', right: '\\]', display: true }
//                     ],
//                     throwOnError: false
//                 });
//             }
//         }).catch(err => console.error("Failed to load KaTeX auto-render:", err));
//     }, [safeHtml]);

//     return (
//         <div
//             ref={containerRef}
//             className={`quill-read-only-content ${className || ''}`}
//             style={{ wordBreak: 'normal', overflowWrap: 'break-word', lineHeight: 1.6, ...style }}
//             dangerouslySetInnerHTML={{ __html: safeHtml }}
//         />
//     );
// };

// const renderResourceLinks = (links: any[]) => {
//     if (!links || links.length === 0) return null;

//     const getCategoryIcon = (category: string) => {
//         switch (category) {
//             case 'live': return <Globe size={15} color="#10b981" />;
//             case 'github': return <Github size={15} color="#6366f1" />;
//             case 'apk': return <Smartphone size={15} color="#f59e0b" />;
//             case 'figma': return <Figma size={15} color="#ec4899" />;
//             case 'doc': return <FileText size={15} color="#06b6d4" />;
//             default: return <LinkIcon size={15} color="#64748b" />;
//         }
//     };

//     return (
//         <div style={{ marginTop: '1rem', marginBottom: '1rem', background: '#f8fafc', border: '1px solid #cbd5e1', borderRadius: '6px', padding: '1rem' }}>
//             <div style={{ fontSize: '0.8rem', fontWeight: 'bold', color: '#334155', marginBottom: '8px', textTransform: 'uppercase', letterSpacing: '0.05em' }}>
//                 External Resources & Links
//             </div>
//             <div style={{ display: 'flex', flexDirection: 'column', gap: '8px' }}>
//                 {links.map((link: any, idx: number) => (
//                     <div key={link.id || idx} style={{ display: 'flex', alignItems: 'center', gap: '8px', background: 'white', border: '1px solid #e2e8f0', padding: '8px 12px', borderRadius: '4px', flexWrap: 'wrap' }}>
//                         {getCategoryIcon(link.category)}
//                         <span style={{ fontSize: '0.85rem', fontWeight: 600, color: '#475569', minWidth: '150px' }}>{link.label}</span>
//                         <a href={link.url} target="_blank" rel="noopener noreferrer" style={{ color: '#2563eb', fontSize: '0.85rem', textDecoration: 'none', display: 'flex', alignItems: 'center', gap: '4px', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
//                             {link.url} <ExternalLink size={12} />
//                         </a>
//                     </div>
//                 ))}
//             </div>
//         </div>
//     );
// };

// /* ── MULTI-IMAGE CONTEXT RENDERER (SINGLE OR HORIZONTAL STRIP) ── */
// const renderBlockImages = (
//     block: any,
//     onOpenGallery?: (images: Array<{ id?: string; url: string; caption?: string }>, index: number) => void
// ) => {
//     const images: Array<{ id?: string; url: string; caption?: string }> =
//         Array.isArray(block.images) && block.images.length > 0
//             ? block.images
//             : block.imageUrl
//                 ? [{ id: `img-${block.id}`, url: block.imageUrl, caption: block.imageCaption }]
//                 : [];

//     if (images.length === 0) return null;

//     if (images.length === 1) {
//         const single = images[0];
//         return (
//             <div className="no-print" style={{ margin: '1rem 0', textAlign: 'center' }}>
//                 <div
//                     style={{ cursor: onOpenGallery ? 'pointer' : 'default', position: 'relative', display: 'inline-block' }}
//                     onClick={() => onOpenGallery?.(images, 0)}
//                 >
//                     <img
//                         src={single.url}
//                         alt={single.caption || "Assessment attachment"}
//                         style={{ maxWidth: '100%', maxHeight: '400px', borderRadius: '8px', border: '1px solid #e2e8f0', objectFit: 'contain', display: 'block', margin: '0 auto' }}
//                     />
//                     {onOpenGallery && (
//                         <div style={{
//                             position: 'absolute', top: '10px', right: '10px', background: 'rgba(15, 23, 42, 0.72)', color: 'white',
//                             padding: '5px 9px', borderRadius: '4px', fontSize: '0.72rem', display: 'inline-flex', alignItems: 'center', gap: '5px',
//                             backdropFilter: 'blur(4px)'
//                         }}>
//                             <Maximize size={13} /> Expand
//                         </div>
//                     )}
//                 </div>
//                 {single.caption && (
//                     <p style={{ fontSize: '0.85rem', color: '#64748b', marginTop: '8px', fontStyle: 'italic' }}>
//                         {single.caption}
//                     </p>
//                 )}
//             </div>
//         );
//     }

//     return (
//         <ReviewHorizontalStrip
//             icon={<ImageIcon size={13} color="#0284c7" />}
//             label={`Context Images (${images.length})`}
//             itemCount={images.length}
//         >
//             {images.map((img, idx) => (
//                 <div
//                     key={img.id || idx}
//                     onClick={() => onOpenGallery?.(images, idx)}
//                     style={{
//                         flex: '0 0 235px',
//                         width: '235px',
//                         borderRadius: '8px',
//                         overflow: 'hidden',
//                         background: '#ffffff',
//                         border: '1px solid #cbd5e1',
//                         borderTop: '3px solid #0284c7',
//                         display: 'flex',
//                         flexDirection: 'column',
//                         justifyContent: 'space-between',
//                         cursor: onOpenGallery ? 'pointer' : 'default',
//                         boxShadow: '0 1px 3px rgba(15, 23, 42, 0.06)'
//                     }}
//                 >
//                     <div style={{ position: 'relative', width: '100%', height: '132px', background: '#0f172a' }}>
//                         <img
//                             src={img.url}
//                             alt={img.caption || `Context image ${idx + 1}`}
//                             draggable={false}
//                             style={{ width: '100%', height: '100%', objectFit: 'cover', display: 'block' }}
//                         />
//                         <span style={{
//                             position: 'absolute', top: '8px', left: '8px',
//                             background: 'rgba(15, 23, 42, 0.82)', color: '#ffffff',
//                             padding: '2px 7px', borderRadius: '4px', fontSize: '0.68rem', fontWeight: 700
//                         }}>
//                             #{String(idx + 1).padStart(2, '0')}
//                         </span>
//                         {onOpenGallery && (
//                             <span style={{
//                                 position: 'absolute', top: '8px', right: '8px',
//                                 background: 'rgba(15, 23, 42, 0.82)', color: '#ffffff',
//                                 padding: '4px 7px', borderRadius: '4px', fontSize: '0.68rem',
//                                 display: 'inline-flex', alignItems: 'center', gap: '4px'
//                             }}>
//                                 <Maximize size={11} /> Expand
//                             </span>
//                         )}
//                     </div>
//                     <div style={{ padding: '8px 10px', fontSize: '0.78rem', color: img.caption ? '#334155' : '#94a3b8', fontStyle: img.caption ? 'normal' : 'italic', lineHeight: 1.35 }}>
//                         {img.caption || `Figure ${idx + 1}`}
//                     </div>
//                 </div>
//             ))}
//         </ReviewHorizontalStrip>
//     );
// };

// /* ── MULTI-DOCUMENT RESOURCE RENDERER (SINGLE OR HORIZONTAL STRIP) ── */
// const renderBlockFiles = (
//     block: any,
//     onOpenDocPreview?: (documents: PreviewDocumentItem[], index: number) => void
// ) => {
//     const files: PreviewDocumentItem[] =
//         Array.isArray(block.files) && block.files.length > 0
//             ? block.files
//             : block.fileUrl
//                 ? [{ id: `file-${block.id}`, url: block.fileUrl, name: block.fileName || "Download Starter File" }]
//                 : [];

//     if (files.length === 0) return null;

//     if (files.length === 1) {
//         const single = files[0];
//         const ext = (single.name.split('.').pop() || 'FILE').toUpperCase();
//         return (
//             <div className="no-print" style={{ margin: '1rem 0', padding: '12px 16px', background: '#f0fdf4', border: '1px solid #bbf7d0', borderRadius: '8px', display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: '12px', flexWrap: 'wrap' }}>
//                 <div
//                     onClick={() => onOpenDocPreview?.(files, 0)}
//                     style={{ display: 'flex', alignItems: 'center', gap: '10px', overflow: 'hidden', flex: 1, minWidth: '200px', cursor: onOpenDocPreview ? 'pointer' : 'default' }}
//                 >
//                     <FileText size={20} color="#166534" style={{ flexShrink: 0 }} />
//                     <div style={{ overflow: 'hidden' }}>
//                         <span style={{ fontSize: '0.85rem', fontWeight: 'bold', color: '#14532d', display: 'block', textOverflow: 'ellipsis', overflow: 'hidden', whiteSpace: 'nowrap' }}>
//                             {single.name}
//                         </span>
//                         <span style={{ fontSize: '0.75rem', color: '#15803d' }}>{ext} • Resource / Template provided for this task</span>
//                     </div>
//                 </div>
//                 <div style={{ display: 'flex', alignItems: 'center', gap: '8px', flexShrink: 0 }}>
//                     {onOpenDocPreview && (
//                         <button
//                             type="button"
//                             onClick={() => onOpenDocPreview(files, 0)}
//                             style={{ display: 'inline-flex', alignItems: 'center', gap: '6px', fontSize: '0.8rem', padding: '6px 12px', background: '#ffffff', color: '#073f4e', border: '1px solid #cbd5e1', borderRadius: '4px', fontWeight: 'bold', cursor: 'pointer' }}
//                         >
//                             <Eye size={14} /> View
//                         </button>
//                     )}
//                     <a href={single.url} download={single.name} style={{ textDecoration: 'none', display: 'inline-flex', alignItems: 'center', gap: '6px', fontSize: '0.8rem', padding: '6px 14px', background: '#166534', color: 'white', borderRadius: '4px', fontWeight: 'bold' }}>
//                         <UploadCloud size={14} style={{ transform: 'rotate(180deg)' }} /> Download File
//                     </a>
//                 </div>
//             </div>
//         );
//     }

//     return (
//         <ReviewHorizontalStrip
//             icon={<FileText size={13} color="#166534" />}
//             label={`Reference Documents & Starter Files (${files.length})`}
//             itemCount={files.length}
//         >
//             {files.map((fileItem, idx) => {
//                 const ext = (fileItem.name.split('.').pop() || 'FILE').toUpperCase();
//                 const isPdf = ext === 'PDF';
//                 const isSheet = ['XLS', 'XLSX', 'CSV'].includes(ext);

//                 return (
//                     <div
//                         key={fileItem.id || idx}
//                         title={fileItem.name}
//                         onClick={() => onOpenDocPreview?.(files, idx)}
//                         style={{
//                             flex: '0 0 250px',
//                             width: '250px',
//                             padding: '12px',
//                             borderRadius: '8px',
//                             background: '#ffffff',
//                             border: '1px solid #cbd5e1',
//                             borderTop: '3px solid #16a34a',
//                             display: 'flex',
//                             flexDirection: 'column',
//                             justifyContent: 'space-between',
//                             gap: '10px',
//                             cursor: onOpenDocPreview ? 'pointer' : 'default'
//                         }}
//                     >
//                         <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: '8px' }}>
//                             <span style={{ fontSize: '0.68rem', fontWeight: 700, color: '#64748b' }}>
//                                 #{String(idx + 1).padStart(2, '0')}
//                             </span>
//                             <span style={{
//                                 display: 'inline-flex', alignItems: 'center', gap: '4px',
//                                 padding: '2px 7px', borderRadius: '4px', fontSize: '0.65rem', fontWeight: 700,
//                                 background: isPdf ? '#fef2f2' : isSheet ? '#dcfce7' : '#e0f2fe',
//                                 color: isPdf ? '#b91c1c' : isSheet ? '#166534' : '#0369a1',
//                                 border: `1px solid ${isPdf ? '#fecaca' : isSheet ? '#bbf7d0' : '#bae6fd'}`
//                             }}>
//                                 <FileText size={10} /> {ext}
//                             </span>
//                         </div>

//                         <div style={{
//                             fontSize: '0.82rem', fontWeight: 700, color: '#0f172a', lineHeight: 1.35,
//                             display: '-webkit-box', WebkitLineClamp: 2, WebkitBoxOrient: 'vertical',
//                             overflow: 'hidden', wordBreak: 'break-word'
//                         }}>
//                             {fileItem.name}
//                         </div>

//                         <div
//                             onClick={(e) => e.stopPropagation()}
//                             style={{ paddingTop: '8px', borderTop: '1px solid #e2e8f0', display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}
//                         >
//                             <a
//                                 href={fileItem.url}
//                                 download={fileItem.name}
//                                 style={{
//                                     display: 'inline-flex', alignItems: 'center', gap: '5px',
//                                     fontSize: '0.75rem', fontWeight: 700, color: '#166534', textDecoration: 'none'
//                                 }}
//                             >
//                                 <UploadCloud size={13} style={{ transform: 'rotate(180deg)' }} /> Download
//                             </a>
//                             <button
//                                 type="button"
//                                 onClick={() => onOpenDocPreview?.(files, idx)}
//                                 style={{
//                                     display: 'inline-flex', alignItems: 'center', gap: '4px',
//                                     fontSize: '0.75rem', fontWeight: 700, color: '#0284c7',
//                                     background: 'transparent', border: 'none', padding: 0, cursor: 'pointer'
//                                 }}
//                             >
//                                 <Eye size={12} /> View
//                             </button>
//                         </div>
//                     </div>
//                 );
//             })}
//         </ReviewHorizontalStrip>
//     );
// };

// const ExpandableInfoBlock: React.FC<{
//     block: any;
//     isPrintMode: boolean;
//     onOpenGallery?: (images: Array<{ id?: string; url: string; caption?: string }>, index: number) => void;
//     onOpenDocPreview?: (documents: PreviewDocumentItem[], index: number) => void;
// }> = ({ block, isPrintMode, onOpenGallery, onOpenDocPreview }) => {
//     const [isExpanded, setIsExpanded] = useState(false);
//     const [isOverflowing, setIsOverflowing] = useState(false);
//     const contentRef = useRef<HTMLDivElement>(null);

//     useEffect(() => {
//         if (contentRef.current) {
//             setIsOverflowing(contentRef.current.scrollHeight > 250);
//         }
//     }, [block.content, block.imageUrl, block.images, block.fileUrl, block.files]);

//     const shouldCollapse = !isPrintMode && !isExpanded && isOverflowing;

//     return (
//         <div className="sr-q-card" style={{ borderLeft: '4px solid #0ea5e9', background: '#f0f9ff', padding: '1.25rem', marginBottom: '1.5rem', borderRadius: '6px' }}>
//             <div style={{ display: 'flex', alignItems: 'center', gap: '8px', color: '#0284c7', fontWeight: 'bold', marginBottom: '10px', fontSize: '0.9rem', textTransform: 'uppercase', letterSpacing: '0.05em' }}>
//                 <Info size={16} /> {block.title || 'Reading Material'}
//             </div>
//             <div style={{ position: 'relative' }}>
//                 <div
//                     ref={contentRef}
//                     style={{
//                         maxHeight: shouldCollapse ? '250px' : 'none',
//                         overflow: 'hidden',
//                         transition: 'max-height 0.3s ease-out'
//                     }}
//                 >
//                     {block.content && (
//                         <RichMathText html={block.content} style={{ color: '#0c4a6e', fontSize: '0.92rem' }} />
//                     )}
//                     {renderBlockImages(block, onOpenGallery)}
//                     {renderBlockFiles(block, onOpenDocPreview)}
//                 </div>
//                 {shouldCollapse && (
//                     <div style={{
//                         position: 'absolute',
//                         bottom: 0,
//                         left: 0,
//                         right: 0,
//                         height: '80px',
//                         background: 'linear-gradient(to bottom, transparent, #f0f9ff)',
//                         pointerEvents: 'none'
//                     }} />
//                 )}
//             </div>
//             {!isPrintMode && isOverflowing && (
//                 <button
//                     type="button"
//                     onClick={() => setIsExpanded(!isExpanded)}
//                     style={{
//                         marginTop: '12px',
//                         background: '#e0f2fe',
//                         border: '1px solid #bae6fd',
//                         color: '#0369a1',
//                         padding: '6px 14px',
//                         borderRadius: '4px',
//                         fontSize: '0.8rem',
//                         fontWeight: 'bold',
//                         cursor: 'pointer',
//                         display: 'inline-flex',
//                         alignItems: 'center',
//                         gap: '6px'
//                     }}
//                 >
//                     {isExpanded ? <ChevronUp size={15} /> : <ChevronDown size={15} />}
//                     {isExpanded ? 'Show Less' : 'Read More'}
//                 </button>
//             )}
//         </div>
//     );
// };

// const ReviewAxisGraph: React.FC<{ block: any; learnerAns: any }> = ({ learnerAns }) => {
//     const containerRef = useRef<HTMLDivElement>(null);
//     const canvasRef = useRef<HTMLCanvasElement>(null);
//     const planeRef = useRef<CartesianPlane | null>(null);

//     useEffect(() => {
//         if (!canvasRef.current) return;

//         const plane = new CartesianPlane(canvasRef.current, {
//             stepSequences: [1, 2, 5],
//             autoFit: false,
//         });
//         planeRef.current = plane;

//         const ro = new ResizeObserver(() => {
//             plane.resize();
//         });
//         if (containerRef.current) {
//             ro.observe(containerRef.current);
//         }

//         return () => {
//             ro.disconnect();
//             plane.destroy();
//             planeRef.current = null;
//         };
//     }, []);

//     useEffect(() => {
//         const plane = planeRef.current;
//         if (!plane) return;

//         plane.clear();
//         const allCoords: { x: number; y: number }[] = [];

//         const pointsList = learnerAns?.points || [];
//         const shapesList = learnerAns?.shapes || [];

//         pointsList.forEach((p: any, i: number) => {
//             const px = parseFloat(String(p.x));
//             const py = parseFloat(String(p.y));
//             if (!isNaN(px) && !isNaN(py)) {
//                 allCoords.push({ x: px, y: py });
//                 const color = POINT_COLORS[i % POINT_COLORS.length];
//                 plane.addPoint(px, py, color, `(${px}, ${py})`, true, 5);
//             }
//         });

//         shapesList.forEach((shape: any) => {
//             const shapeCoords: { x: number; y: number }[] = [];
//             shape.points?.forEach((p: any) => {
//                 const px = parseFloat(String(p.x));
//                 const py = parseFloat(String(p.y));
//                 if (!isNaN(px) && !isNaN(py)) {
//                     shapeCoords.push({ x: px, y: py });
//                     allCoords.push({ x: px, y: py });
//                 }
//             });

//             if (shapeCoords.length > 0) {
//                 plane.addPolygon(shapeCoords, `${shape.color}1f`, shape.color, 2);
//                 shapeCoords.forEach((coord) => {
//                     plane.addPoint(coord.x, coord.y, shape.color, `(${coord.x}, ${coord.y})`, false, 5);
//                 });
//             }
//         });

//         if (allCoords.length > 0) {
//             setTimeout(() => {
//                 planeRef.current?.animateToFit(allCoords);
//             }, 100);
//         } else {
//             setTimeout(() => {
//                 planeRef.current?.animateToFit([{ x: -10, y: -10 }, { x: 10, y: 10 }], 0);
//             }, 50);
//         }
//     }, [learnerAns]);

//     return (
//         <div ref={containerRef} style={{ position: 'relative', width: '100%', height: '420px', border: '1px solid #cbd5e1', background: '#ffffff', borderRadius: '6px', overflow: 'hidden' }}>
//             <canvas ref={canvasRef} style={{ display: 'block', width: '100%', height: '100%' }} />
//         </div>
//     );
// };

// // REAL-TIME CODE SANDBOX REVIEW COMPONENT WITH DIRECT STORAGE FETCHING
// const ReviewCodeSandbox: React.FC<{ block: any; learnerAns: any; submissionId: string }> = ({ block, learnerAns, submissionId }) => {
//     const [snapshot, setSnapshot] = useState<any>(null);
//     const [isLoading, setIsLoading] = useState<boolean>(true);
//     const [isBooted, setIsBooted] = useState<boolean>(false);

//     const codePayload = useMemo(() => {
//         if (!learnerAns) return null;
//         if (typeof learnerAns === 'object' && learnerAns.codeData) return learnerAns.codeData;
//         return learnerAns;
//     }, [learnerAns]);

//     const storagePath = codePayload?.storagePath;
//     const inlineSnapshot = codePayload?.snapshot;
//     const lastSavedAt = codePayload?.lastSavedAt;

//     useEffect(() => {
//         if (!isBooted) return;

//         let isMounted = true;
//         setIsLoading(true);

//         const loadLearnerCode = async () => {
//             if (storagePath) {
//                 try {
//                     const storage = getStorage();
//                     const jsonRef = fbStorageRef(storage, storagePath);
//                     const buffer = await getBytes(jsonRef);
//                     const jsonStr = new TextDecoder().decode(buffer);
//                     const files = JSON.parse(jsonStr);
//                     if (isMounted) {
//                         setSnapshot(files);
//                     }
//                 } catch (err) {
//                     console.error(`Failed to download Storage snapshot for block [${block.id}]:`, err);
//                 } finally {
//                     if (isMounted) setIsLoading(false);
//                 }
//             } else if (inlineSnapshot) {
//                 if (isMounted) {
//                     const parsed = typeof inlineSnapshot === 'string' ? JSON.parse(inlineSnapshot) : inlineSnapshot;
//                     setSnapshot(parsed);
//                     setIsLoading(false);
//                 }
//             } else {
//                 if (isMounted) {
//                     setSnapshot(null);
//                     setIsLoading(false);
//                 }
//             }
//         };

//         loadLearnerCode();

//         return () => {
//             isMounted = false;
//         };
//     }, [block.id, storagePath, inlineSnapshot, lastSavedAt, isBooted]);

//     if (!isBooted) {
//         return (
//             <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'center', justifyContent: 'center', padding: '3rem', background: '#f8fafc', border: '1px dashed #cbd5e1', borderRadius: '8px', color: '#64748b', gap: '10px' }}>
//                 <Code size={32} color="#94a3b8" />
//                 <p style={{ margin: 0, fontSize: '0.9rem', fontWeight: 'bold', color: '#334155' }}>Facilitator Code Preview is Paused</p>
//                 <p style={{ margin: '0 0 10px 0', fontSize: '0.8rem', textAlign: 'center', maxWidth: '400px' }}>This button boots the IDE on <strong>YOUR</strong> screen to inspect learner code. Use the Network Control switch above to unlock the Learner's screen in real-time.</p>
//                 <button
//                     onClick={() => setIsBooted(true)}
//                     style={{ background: '#3b82f6', color: 'white', padding: '8px 16px', borderRadius: '6px', border: 'none', display: 'flex', alignItems: 'center', gap: '6px', cursor: 'pointer', fontWeight: 'bold', fontSize: '0.85rem', boxShadow: '0 2px 4px rgba(59,130,246,0.3)' }}
//                 >
//                     <Play size={14} /> Boot Facilitator Preview (Local)
//                 </button>
//             </div>
//         );
//     }

//     if (isLoading) {
//         return (
//             <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'center', justifyContent: 'center', padding: '3rem', background: '#1e293b', borderRadius: '8px', color: '#94a3b8', gap: '10px' }}>
//                 <Loader2 size={24} className="animate-spin" />
//                 <p style={{ margin: 0, fontSize: '0.85rem' }}>Retrieving learner's code snapshot from cloud storage...</p>
//             </div>
//         );
//     }

//     const mappedLearnerAns = snapshot
//         ? { ...(codePayload || {}), storagePath: undefined, snapshot }
//         : learnerAns;

//     return (
//         <div style={{ height: '600px', width: '100%', border: '1px solid #cbd5e1', borderRadius: '6px', overflow: 'hidden' }}>
//             <CodeSandboxPlayer
//                 block={block}
//                 learnerAns={mappedLearnerAns}
//                 readOnly={true}
//                 submissionId={submissionId}
//             />
//         </div>
//     );
// };

// export const RenderBlocks: React.FC<RenderBlocksProps> = (props) => {
//     const {
//         isSECAM,
//         assessment, submission, facBreakdown, assBreakdown, modBreakdown,
//         activeTabs, setActiveTabs, sectionTotals,
//         isPrintMode, canFacilitatorMark, canGrade, canModerate,
//         isFacDone, isAssDone, isModDone, isMentor, isWorkplaceModule,
//         savedFacRole, facReadOnlyLabel,
//         handleVisualMark, handleScoreChange, handleFeedbackChange,
//         handleCriterionChange, handleActivityStatusChange, handleActivityCommentChange,
//         handleGlobalChecklistChange, handleSetToNow
//     } = props;

//     const [expandedGraphMemos, setExpandedGraphMemos] = useState<Record<string, boolean>>({});
//     const [togglingIDE, setTogglingIDE] = useState<string | null>(null);
//     const [expandedGallery, setExpandedGallery] = useState<{
//         images: Array<{ id?: string; url: string; caption?: string }>;
//         initialIndex: number;
//     } | null>(null);
//     const [previewDocsState, setPreviewDocsState] = useState<{
//         documents: PreviewDocumentItem[];
//         initialIndex: number;
//     } | null>(null);

//     const openGallery = useCallback(
//         (images: Array<{ id?: string; url: string; caption?: string }>, initialIndex = 0) => {
//             setExpandedGallery({ images, initialIndex });
//         },
//         []
//     );

//     const openDocPreview = useCallback(
//         (documents: PreviewDocumentItem[], initialIndex = 0) => {
//             setPreviewDocsState({ documents, initialIndex });
//         },
//         []
//     );

//     const toggleGraphMemo = (blockId: string) => {
//         setExpandedGraphMemos(prev => ({ ...prev, [blockId]: !prev[blockId] }));
//     };

//     const handleNetworkIDEToggle = async (blockId: string, currentState: boolean) => {
//         if (!submission?.id) return;
//         setTogglingIDE(blockId);
//         try {
//             const dbInstance = getFirestore();
//             const subRef = doc(dbInstance, 'learner_submissions', submission.id);
//             const nextState = !currentState;

//             await updateDoc(subRef, {
//                 [`ideUnlocks.${blockId}`]: nextState,
//                 lastStaffEditAt: new Date().toISOString()
//             });
//         } catch {
//             try {
//                 const dbInstance = getFirestore();
//                 const subRef = doc(dbInstance, 'learner_submissions', submission.id);
//                 await setDoc(subRef, {
//                     ideUnlocks: { [blockId]: !currentState },
//                     lastStaffEditAt: new Date().toISOString()
//                 }, { merge: true });
//             } catch (e) {
//                 console.error("Failed to toggle IDE network access:", e);
//             }
//         } finally {
//             setTogglingIDE(null);
//         }
//     };

//     const renderNetworkIDEToggleUI = (block: any) => {
//         const hasIDE = block.type === 'code_sandbox' || (['task', 'checklist', 'qcto_workplace'].includes(block.type) && block.allowCode !== false);
//         if (!hasIDE || isPrintMode) return null;

//         const isUnlocked = submission?.ideUnlocks?.[block.id] === true;
//         const isProcessing = togglingIDE === block.id;

//         return (
//             <div className="no-print" style={{ marginBottom: '1rem', background: isUnlocked ? '#eff6ff' : '#f8fafc', border: isUnlocked ? '1px solid #bfdbfe' : '1px dashed #cbd5e1', borderRadius: '6px', padding: '12px', display: 'flex', alignItems: 'center', justifyContent: 'space-between', flexWrap: 'wrap', gap: '10px' }}>
//                 <div style={{ display: 'flex', alignItems: 'center', gap: '10px' }}>
//                     <div style={{ background: isUnlocked ? '#dbeafe' : '#e2e8f0', padding: '8px', borderRadius: '8px' }}>
//                         <Code size={18} color={isUnlocked ? '#2563eb' : '#64748b'} />
//                     </div>
//                     <div>
//                         <div style={{ fontSize: '0.85rem', fontWeight: 'bold', color: isUnlocked ? '#1e3a8a' : '#334155' }}>Network IDE Access (Remote Control)</div>
//                         <div style={{ fontSize: '0.75rem', color: '#64748b', marginTop: '2px' }}>Remotely unlock the Live IDE on the learner's screen in real-time.</div>
//                     </div>
//                 </div>
//                 <button
//                     type="button"
//                     disabled={isProcessing}
//                     onClick={() => handleNetworkIDEToggle(block.id, isUnlocked)}
//                     style={{ display: 'flex', alignItems: 'center', gap: '6px', background: isUnlocked ? '#2563eb' : 'white', color: isUnlocked ? 'white' : '#475569', padding: '6px 12px', borderRadius: '20px', border: isUnlocked ? '1px solid #2563eb' : '1px solid #cbd5e1', cursor: isProcessing ? 'wait' : 'pointer', fontWeight: 'bold', fontSize: '0.8rem', transition: 'all 0.2s ease' }}
//                 >
//                     {isProcessing ? <Loader2 size={14} className="animate-spin" /> : (isUnlocked ? <CheckCircle size={14} /> : <Lock size={14} />)}
//                     {isUnlocked ? 'Unlocked for Learner' : 'Unlock for Learner'}
//                 </button>
//             </div>
//         );
//     };

//     const getStatusLabel = (status: CompetencyStatus, roleType: 'mentor' | 'facilitator' | 'assessor' | 'mod', isWP: boolean) => {
//         if (!status) return 'Not Reviewed';
//         const str = String(status).toUpperCase();
//         if (str === 'HC' || str === '4') return 'Highly Competent (HC)';
//         if (str === 'C' || str === '3') {
//             if (roleType === 'mentor') return isWP ? 'Verified ✓' : 'Observed ✓';
//             return 'Competent (C)';
//         }
//         if (str === 'DEV' || str === '2') return 'Developing (DEV)';
//         if (str === 'NYC' || str === '1') {
//             if (roleType === 'mentor') return isWP ? 'Not Verified ✗' : 'Not Observed ✗';
//             return 'Not Yet Competent (NYC)';
//         }
//         return status as string;
//     };

//     let qNum = 0;

//     if (!assessment?.blocks || !Array.isArray(assessment.blocks)) return null;

//     return (
//         <>
//             {expandedGallery && (
//                 <ReviewFullscreenImageModal
//                     images={expandedGallery.images}
//                     initialIndex={expandedGallery.initialIndex}
//                     onClose={() => setExpandedGallery(null)}
//                 />
//             )}

//             {previewDocsState && (
//                 <DocumentPreviewModal
//                     documents={previewDocsState.documents}
//                     initialIndex={previewDocsState.initialIndex}
//                     onClose={() => setPreviewDocsState(null)}
//                 />
//             )}

//             {assessment.blocks.map((block: any) => {
//                 if (block.type === 'section') {
//                     const totals = sectionTotals[block.id];
//                     return (
//                         <div key={(isPrintMode ? 'print-' : '') + block.id} className="sr-section-title-wrap" style={{ display: 'flex', flexDirection: 'column', gap: '10px', borderBottom: '2px solid #e2e8f0', marginBottom: '1.5rem', paddingBottom: '1rem' }}>
//                             <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
//                                 <h2 className="sr-section-title" style={{ color: '#073f4e', margin: 0, border: 'none', padding: 0 }}>{block.title}</h2>
//                                 {isAssDone && totals && totals.total > 0 && (
//                                     <span className="no-print" style={{ fontSize: '0.8rem', background: '#f1f5f9', color: '#64748b', padding: '4px 10px', display: 'flex', alignItems: 'center', gap: '5px', fontFamily: 'var(--font-heading)', letterSpacing: '0.06em', borderRadius: '4px', fontWeight: 'bold' }}>
//                                         <BarChart size={14} /> {totals.awarded}/{totals.total}
//                                     </span>
//                                 )}
//                             </div>
//                             {block.content && (
//                                 <RichMathText html={block.content} style={{ color: '#334155', fontSize: '0.95rem' }} />
//                             )}
//                             {renderBlockImages(block, openGallery)}
//                             {renderBlockFiles(block, openDocPreview)}
//                         </div>
//                     );
//                 }

//                 if (block.type === 'info') {
//                     return (
//                         <ExpandableInfoBlock
//                             key={(isPrintMode ? 'print-' : '') + block.id}
//                             block={block}
//                             isPrintMode={isPrintMode}
//                             onOpenGallery={openGallery}
//                             onOpenDocPreview={openDocPreview}
//                         />
//                     );
//                 }

//                 if (['mcq', 'text', 'task', 'checklist', 'logbook', 'qcto_workplace', 'code_sandbox', 'mathpad', 'graph'].includes(block.type)) {
//                     qNum++;

//                     let learnerAns = submission.answers?.[block.id];

//                     if (learnerAns === undefined && submission.answers && Object.keys(submission.answers).length > 0) {
//                         const answerKeys = Object.keys(submission.answers);
//                         const scorableBlocks = assessment.blocks.filter((b: any) =>
//                             ['mcq', 'text', 'task', 'checklist', 'logbook', 'qcto_workplace', 'code_sandbox', 'mathpad', 'graph'].includes(b.type)
//                         );

//                         const currentBlockIndex = scorableBlocks.findIndex((b: any) => b.id === block.id);

//                         if (currentBlockIndex >= 0 && currentBlockIndex < answerKeys.length) {
//                             const recoveredKey = answerKeys[currentBlockIndex];
//                             learnerAns = submission.answers[recoveredKey];
//                         }
//                     }

//                     const maxM = block.marks || 0;

//                     const fData = facBreakdown[block.id] || { score: 0, feedback: '', isCorrect: null, criteriaResults: [], activityResults: [] };
//                     const aData = assBreakdown[block.id] || { score: 0, feedback: '', isCorrect: null, criteriaResults: [], activityResults: [] };
//                     const mData = modBreakdown[block.id] || { score: 0, feedback: '', isCorrect: null, criteriaResults: [], activityResults: [] };

//                     let activeInkColor = 'blue';
//                     let activeData = fData;
//                     let isActiveRole = false;

//                     if (canFacilitatorMark) { activeInkColor = 'blue'; activeData = fData; isActiveRole = true; }
//                     else if (canGrade) { activeInkColor = 'red'; activeData = aData; isActiveRole = true; }
//                     else if (canModerate) { activeInkColor = 'green'; activeData = mData; isActiveRole = true; }
//                     else {
//                         if (isModDone) { activeInkColor = 'green'; activeData = mData; }
//                         else if (isAssDone) { activeInkColor = 'red'; activeData = aData; }
//                         else { activeInkColor = 'blue'; activeData = fData; }
//                     }

//                     const renderFacReadOnly = (isFacDone || fData?.feedback || fData?.score > 0) && (!canFacilitatorMark || isPrintMode);
//                     const renderAssReadOnly = (isAssDone || aData?.feedback || aData?.score > 0) && (!canGrade || isPrintMode);
//                     const renderModReadOnly = (isModDone || mData?.feedback) && (!canModerate || isPrintMode);

//                     const mentorActiveOnScorableBlock = isMentor && canFacilitatorMark && ['mcq', 'text', 'task', 'code_sandbox', 'mathpad', 'graph'].includes(block.type);

//                     let decData = activeData;
//                     let isDeclarationInteractive = isActiveRole;
//                     if (canModerate) {
//                         decData = isWorkplaceModule ? fData : aData;
//                         isDeclarationInteractive = false;
//                     } else if (canGrade && isWorkplaceModule) {
//                         decData = fData;
//                         isDeclarationInteractive = false;
//                     }

//                     const renderReadOnlyLayers = () => (
//                         <div style={{ display: 'flex', flexDirection: 'column', gap: '0.5rem', marginBottom: (!isPrintMode && isActiveRole) ? '1rem' : '0' }}>
//                             {renderFacReadOnly && (
//                                 <div style={{ background: '#eff6ff', padding: '0.75rem', borderRadius: '4px' }}>
//                                     <div style={{ color: '#0284c7', fontSize: '0.7rem', textTransform: 'uppercase', fontWeight: 'bold', marginBottom: '4px' }}>
//                                         <Info size={13} /> {facReadOnlyLabel}
//                                     </div>
//                                     <div style={{ color: '#0369a1', fontSize: '0.85rem', whiteSpace: 'pre-wrap', wordBreak: 'break-word', overflowWrap: 'break-word' }}>
//                                         {savedFacRole !== 'mentor' && !isWorkplaceModule && (
//                                             <span style={{ fontWeight: 'bold', marginRight: '6px' }}>[{fData.score ?? 0}/{maxM}]</span>
//                                         )}
//                                         {fData.feedback || <em style={{ opacity: 0.7 }}>No specific {savedFacRole === 'mentor' ? 'supervisor comments' : 'coaching'} provided.</em>}
//                                     </div>
//                                 </div>
//                             )}
//                             {renderAssReadOnly && (
//                                 <div style={{ background: '#fef2f2', padding: '0.75rem', borderRadius: '4px' }}>
//                                     <div style={{ color: '#b91c1c', fontSize: '0.7rem', textTransform: 'uppercase', fontWeight: 'bold', marginBottom: '4px' }}><AwardIcon size={13} /> Assessor Grade</div>
//                                     <div style={{ color: '#991b1b', fontSize: '0.85rem', whiteSpace: 'pre-wrap', wordBreak: 'break-word', overflowWrap: 'break-word' }}>
//                                         {!isWorkplaceModule && <span style={{ fontWeight: 'bold', marginRight: '6px' }}>[{aData.score ?? 0}/{maxM}]</span>}
//                                         {aData.feedback || <em style={{ opacity: 0.7 }}>No specific feedback provided.</em>}
//                                     </div>
//                                 </div>
//                             )}
//                             {renderModReadOnly && (
//                                 <div style={{ background: '#f0fdf4', padding: '0.75rem', borderRadius: '4px' }}>
//                                     <div style={{ color: '#15803d', fontSize: '0.7rem', textTransform: 'uppercase', fontWeight: 'bold', marginBottom: '4px' }}><ShieldCheck size={13} /> Moderator QA</div>
//                                     <div style={{ color: '#16a34a', fontSize: '0.85rem', whiteSpace: 'pre-wrap', wordBreak: 'break-word', overflowWrap: 'break-word' }}>
//                                         {!isWorkplaceModule && <span style={{ fontWeight: 'bold', marginRight: '6px' }}>[{mData.score ?? 0}/{maxM}]</span>}
//                                         {mData.feedback || <em style={{ opacity: 0.7 }}>No QA feedback provided.</em>}
//                                     </div>
//                                 </div>
//                             )}
//                         </div>
//                     );

//                     const renderActiveGradeControls = (blockId: string) => {
//                         if (canModerate && isWorkplaceModule) {
//                             return (
//                                 <div>
//                                     <div style={{ background: '#f0fdf4', border: '1px solid #bbf7d0', borderRadius: '6px', padding: '1rem', marginTop: '1rem' }}>
//                                         <div style={{ display: 'flex', alignItems: 'center', gap: '6px', marginBottom: '8px', color: '#15803d', fontWeight: 'bold', fontSize: '0.8rem', textTransform: 'uppercase' }}>
//                                             <ShieldCheck size={14} /> Moderator QA Notes
//                                         </div>
//                                         <textarea
//                                             className="sr-feedback-input"
//                                             rows={2}
//                                             style={{ width: '100%', color: 'green', fontStyle: 'italic', padding: '8px', border: '1px solid #bbf7d0', borderRadius: '4px', resize: 'vertical', background: 'white' }}
//                                             placeholder="Moderator Green Pen QA notes for this item (optional)..."
//                                             value={activeData.feedback || ''}
//                                             onChange={e => handleFeedbackChange(blockId, e.target.value)}
//                                         />
//                                     </div>
//                                 </div>
//                             );
//                         }

//                         if (mentorActiveOnScorableBlock) {
//                             return (
//                                 <div>
//                                     <div style={{ background: '#eff6ff', border: '1px solid #bfdbfe', borderRadius: '6px', padding: '1rem', marginTop: '1rem' }}>
//                                         <div style={{ display: 'flex', alignItems: 'center', gap: '6px', marginBottom: '8px', color: '#1d4ed8', fontWeight: 'bold', fontSize: '0.8rem', textTransform: 'uppercase' }}>
//                                             <ShieldCheck size={14} /> Supervisor Observation Comments
//                                         </div>
//                                         <textarea
//                                             className="sr-feedback-input"
//                                             rows={2}
//                                             style={{ width: '100%', color: 'blue', fontStyle: 'italic', padding: '8px', border: '1px solid #bfdbfe', borderRadius: '4px', resize: 'vertical', background: 'white' }}
//                                             placeholder="Add any supervisor observation notes for this item (optional)..."
//                                             value={activeData.feedback || ''}
//                                             onChange={e => handleFeedbackChange(blockId, e.target.value)}
//                                         />
//                                     </div>
//                                 </div>
//                             );
//                         }

//                         return (
//                             <div>
//                                 <div className="sr-score-input-wrap" style={{ display: 'flex', alignItems: 'center', gap: '8px', marginBottom: '10px' }}>
//                                     <label style={{ color: '#0f172a', fontWeight: 'bold', fontSize: '0.85rem' }}>Total Marks Awarded for this block:</label>
//                                     <input
//                                         type="number"
//                                         className="sr-score-input"
//                                         style={{ color: activeInkColor, width: '60px', padding: '4px 8px', border: `1px solid ${activeInkColor}`, borderRadius: '4px', textAlign: 'center', fontWeight: 'bold' }}
//                                         value={activeData.score ?? 0}
//                                         onChange={e => handleScoreChange(blockId, parseInt(e.target.value) || 0, maxM)}
//                                     />
//                                     <span style={{ color: '#0f172a', fontWeight: 'bold' }}>/ {maxM}</span>
//                                 </div>
//                                 <div className="sr-feedback-wrap" style={{ display: 'flex', alignItems: 'flex-start', gap: '8px' }}>
//                                     <Edit3 size={16} color={activeInkColor} style={{ marginTop: '6px' }} />
//                                     <textarea
//                                         className="sr-feedback-input"
//                                         rows={2}
//                                         style={{ width: '100%', color: activeInkColor, fontStyle: 'italic', padding: '8px', border: '1px solid #e2e8f0', borderRadius: '4px', resize: 'vertical' }}
//                                         placeholder={canModerate ? "Moderator Green Pen QA Notes..." : canGrade ? "Assessor Red Pen feedback..." : "Facilitator Blue Pen feedback..."}
//                                         value={activeData.feedback || ''}
//                                         onChange={e => handleFeedbackChange(blockId, e.target.value)}
//                                     />
//                                 </div>
//                             </div>
//                         );
//                     };

//                     if (block.type === 'graph') {
//                         return (
//                             <div key={block.id} className="sr-q-card" style={{ borderTop: '4px solid black', marginBottom: '2rem' }}>
//                                 <div className="sr-q-header">
//                                     <div style={{ display: 'flex', alignItems: 'flex-start', gap: '10px', width: '100%' }}>
//                                         <span className="sr-q-num" style={{ background: '#ccfbf1', color: '#0f766e', flexShrink: 0 }}>PLOT</span>
//                                         <RichMathText html={block.question} style={{ color: '#073f4e', fontWeight: 'bold', margin: 0, flex: 1, minWidth: 0 }} />
//                                     </div>
//                                     {!isPrintMode && isActiveRole && !isMentor && !(canModerate && isWorkplaceModule) && (
//                                         <div className="sr-visual-mark" style={{ flexShrink: 0, marginLeft: '10px' }}>
//                                             <button onClick={() => handleVisualMark(block.id, true, maxM)} className="sr-mark-btn" style={activeData.isCorrect === true ? { color: activeInkColor, border: `1px solid ${activeInkColor}`, background: 'white' } : {}} title="Mark Correct"><Check size={20} /></button>
//                                             <button onClick={() => handleVisualMark(block.id, false, maxM)} className="sr-mark-btn" style={activeData.isCorrect === false ? { color: activeInkColor, border: `1px solid ${activeInkColor}`, background: 'white' } : {}} title="Mark Incorrect"><X size={20} /></button>
//                                         </div>
//                                     )}
//                                 </div>
//                                 <div className="sr-q-body">
//                                     {renderBlockImages(block, openGallery)}
//                                     {renderBlockFiles(block, openDocPreview)}

//                                     <div className="sr-answer-box">
//                                         <div className="sr-answer-label" style={{ color: 'black', marginBottom: '8px', display: 'flex', alignItems: 'center', gap: '4px' }}>
//                                             <BarChart size={14} /> Learner's Plotted Cartesian Graph:
//                                         </div>
//                                         <ReviewAxisGraph block={block} learnerAns={learnerAns} />
//                                     </div>

//                                     {(block.memoGraph?.points?.length > 0 || block.memoGraph?.shapes?.length > 0) && (
//                                         <div style={{ marginTop: '1rem', padding: '1rem', background: '#fdf2f8', border: '1px solid #fbcfe8', borderRadius: '6px' }}>
//                                             <div style={{ display: 'flex', alignItems: 'center', gap: '6px', color: '#be185d', fontSize: '0.85rem', marginBottom: '12px', fontWeight: 'bold' }}>
//                                                 <Lock size={14} /> Assessor Memorandum Graph (Hidden from Learner)
//                                             </div>
//                                             <ReviewAxisGraph block={block} learnerAns={block.memoGraph} />
//                                         </div>
//                                     )}

//                                     <div className="sr-grade-box" style={{ borderLeft: `4px solid ${activeInkColor}`, marginTop: '1rem', padding: '1rem', background: 'white', borderRadius: '6px' }}>
//                                         {renderReadOnlyLayers()}
//                                         {(!isPrintMode && isActiveRole) && renderActiveGradeControls(block.id)}
//                                     </div>
//                                 </div>
//                             </div>
//                         );
//                     }

//                     if (block.type === 'mathpad') {
//                         const safeLearnerAns = typeof learnerAns === 'object' && learnerAns !== null ? learnerAns : { equation: getAnswerString(learnerAns) };

//                         const mathTabs = [
//                             { id: 'equation', icon: <Sigma size={13} />, label: 'Equation Editor', val: safeLearnerAns.equation !== undefined ? safeLearnerAns.equation : null, theme: { text: '#be185d', bg: '#fdf2f8', border: '#fbcfe8', activeBg: '#fce7f3' } },
//                             { id: 'graph', icon: <BarChart size={13} />, label: 'Graphing Calculator', val: safeLearnerAns.graphState, theme: { text: '#166534', bg: '#f0fdf4', border: '#bbf7d0', activeBg: '#dcfce7' } }
//                         ].filter(t => t.val !== null && t.val !== undefined);

//                         const activeTabId = activeTabs[block.id] || (mathTabs.length > 0 ? mathTabs[0].id : 'equation');
//                         const isGraphMemoExpanded = expandedGraphMemos[block.id] || false;

//                         return (
//                             <div key={block.id} className="sr-q-card" style={{ borderTop: '4px solid black', marginBottom: '2rem' }}>
//                                 <div className="sr-q-header">
//                                     <div style={{ display: 'flex', alignItems: 'flex-start', gap: '10px', width: '100%' }}>
//                                         <span className="sr-q-num" style={{ background: '#fce7f3', color: '#db2777', flexShrink: 0 }}>MATH</span>
//                                         <RichMathText html={block.question} style={{ color: '#073f4e', fontWeight: 'bold', margin: 0, flex: 1, minWidth: 0 }} />
//                                     </div>
//                                     {!isPrintMode && isActiveRole && !isMentor && !(canModerate && isWorkplaceModule) && (
//                                         <div className="sr-visual-mark" style={{ flexShrink: 0, marginLeft: '10px' }}>
//                                             <button onClick={() => handleVisualMark(block.id, true, maxM)} className="sr-mark-btn" style={activeData.isCorrect === true ? { color: activeInkColor, border: `1px solid ${activeInkColor}`, background: 'white' } : {}} title="Mark Correct"><Check size={20} /></button>
//                                             <button onClick={() => handleVisualMark(block.id, false, maxM)} className="sr-mark-btn" style={activeData.isCorrect === false ? { color: activeInkColor, border: `1px solid ${activeInkColor}`, background: 'white' } : {}} title="Mark Incorrect"><X size={20} /></button>
//                                         </div>
//                                     )}
//                                 </div>
//                                 <div className="sr-q-body">
//                                     {renderBlockImages(block, openGallery)}
//                                     {renderBlockFiles(block, openDocPreview)}

//                                     <div className="sr-answer-box">
//                                         <div className="sr-answer-label" style={{ color: 'black', marginBottom: '8px' }}>
//                                             <Layers size={14} style={{ display: 'inline', marginBottom: '-2px', marginRight: '4px' }} />Learner's Math Response:
//                                         </div>

//                                         {mathTabs.length === 0 ? (
//                                             <span style={{ color: '#64748b', fontStyle: 'italic' }}>No answer provided.</span>
//                                         ) : (
//                                             <div style={{ border: '1px solid #e2e8f0', borderRadius: '8px', overflow: 'hidden', background: 'white' }}>
//                                                 {mathTabs.length > 1 && (
//                                                     <div className="no-print" style={{ paddingTop: 8, paddingLeft: 8, paddingRight: 8, display: 'flex', gap: '8px', background: '#f8fafc', borderBottom: '1px solid #e2e8f0', overflowX: 'auto', padding: '10px' }}>
//                                                         {mathTabs.map(t => {
//                                                             const isActive = activeTabId === t.id;
//                                                             return (
//                                                                 <button
//                                                                     key={t.id}
//                                                                     onClick={() => setActiveTabs({ ...activeTabs, [block.id]: t.id })}
//                                                                     style={{
//                                                                         display: 'flex', alignItems: 'center', gap: '6px', fontSize: '0.8rem',
//                                                                         background: isActive ? t.theme.activeBg : t.theme.bg,
//                                                                         padding: '6px 14px', borderRadius: '20px', color: t.theme.text,
//                                                                         border: `1px solid ${isActive ? t.theme.text : t.theme.border}`,
//                                                                         cursor: 'pointer', fontWeight: isActive ? 'bold' : 'normal',
//                                                                         boxShadow: isActive ? `0 2px 4px ${t.theme.border}` : 'none',
//                                                                         transition: 'all 0.2s ease',
//                                                                         opacity: isActive ? 1 : 0.7,
//                                                                         whiteSpace: 'nowrap'
//                                                                     }}
//                                                                     onMouseEnter={(e) => e.currentTarget.style.opacity = '1'}
//                                                                     onMouseLeave={(e) => { if (!isActive) e.currentTarget.style.opacity = '0.7'; }}
//                                                                 >
//                                                                     {t.icon} {t.label}
//                                                                 </button>
//                                                             );
//                                                         })}
//                                                     </div>
//                                                 )}

//                                                 <div style={{ padding: '15px' }}>
//                                                     {activeTabId === 'equation' && (
//                                                         <div style={{ background: '#f8fafc', padding: '12px', borderRadius: '6px', border: '1px solid #e2e8f0' }}>
//                                                             {React.createElement('math-field', {
//                                                                 'read-only': 'true',
//                                                                 style: { width: '100%', fontSize: '1.4rem', outline: 'none', background: 'transparent', border: 'none', color: '#0f172a' }
//                                                             }, safeLearnerAns.equation || '')}
//                                                         </div>
//                                                     )}
//                                                     {activeTabId === 'graph' && (
//                                                         <ReviewAxisGraph block={block} learnerAns={safeLearnerAns.graphState} />
//                                                     )}
//                                                 </div>
//                                             </div>
//                                         )}

//                                         {(block.correctAnswer || block.modelSolution || block.memoGraph) && (
//                                             <div style={{ marginTop: '1rem', padding: '1rem', background: '#fdf2f8', border: '1px solid #fbcfe8', borderRadius: '6px' }}>
//                                                 <div style={{ display: 'flex', alignItems: 'center', gap: '6px', color: '#be185d', fontSize: '0.85rem', marginBottom: '12px', fontWeight: 'bold' }}>
//                                                     <Lock size={14} /> Assessor Memorandum (Hidden from Learner)
//                                                 </div>

//                                                 {block.correctAnswer && (
//                                                     <div style={{ marginBottom: '12px' }}>
//                                                         <div style={{ fontSize: '0.75rem', fontWeight: 'bold', color: '#9d174d', marginBottom: '4px', textTransform: 'uppercase' }}>Expected Final Answer</div>
//                                                         {React.createElement('math-field', {
//                                                             'read-only': 'true',
//                                                             style: { width: '100%', fontSize: '1.2rem', padding: '8px', background: 'white', border: '1px solid #fbcfe8', borderRadius: '4px', color: '#0f172a' }
//                                                         }, block.correctAnswer)}
//                                                     </div>
//                                                 )}

//                                                 {block.modelSolution && (
//                                                     <div style={{ marginBottom: '12px' }}>
//                                                         <div style={{ fontSize: '0.75rem', fontWeight: 'bold', color: '#9d174d', marginBottom: '4px', textTransform: 'uppercase' }}>Step-by-Step Solution</div>
//                                                         <RichMathText html={block.modelSolution} style={{ background: 'white', padding: '10px', borderRadius: '4px', border: '1px dashed #fbcfe8', fontSize: '0.9rem', color: '#334155' }} />
//                                                     </div>
//                                                 )}

//                                                 {(block.memoGraph?.points?.length > 0 || block.memoGraph?.shapes?.length > 0) && (
//                                                     <div style={{ marginTop: '1rem', paddingTop: '1rem', borderTop: '1px dashed #fbcfe8' }}>
//                                                         <div
//                                                             style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', cursor: 'pointer', background: '#fce7f3', padding: '8px 12px', borderRadius: '6px', border: '1px solid #fbcfe8' }}
//                                                             onClick={(e) => { e.stopPropagation(); toggleGraphMemo(block.id); }}
//                                                         >
//                                                             <div>
//                                                                 <label style={{ color: '#9d174d', display: 'flex', alignItems: 'center', gap: '6px', cursor: 'pointer', margin: 0, fontWeight: 'bold', fontSize: '0.8rem', textTransform: 'uppercase' }}>
//                                                                     <BarChart size={14} /> Expected Graph Solution
//                                                                 </label>
//                                                                 <p style={{ fontSize: '0.75rem', color: '#be185d', margin: '2px 0 0 0' }}>
//                                                                     Click to {isGraphMemoExpanded ? 'collapse' : 'expand'} the expected visual solution graph.
//                                                                 </p>
//                                                             </div>
//                                                             <div style={{ color: '#9d174d', padding: '4px', background: '#fdf2f8', borderRadius: '4px' }}>
//                                                                 {isGraphMemoExpanded ? <ChevronUp size={16} /> : <ChevronDown size={16} />}
//                                                             </div>
//                                                         </div>

//                                                         {isGraphMemoExpanded && (
//                                                             <div style={{ marginTop: '12px', animation: 'fadeIn 0.2s ease-out' }}>
//                                                                 <ReviewAxisGraph block={block} learnerAns={block.memoGraph} />
//                                                             </div>
//                                                         )}
//                                                     </div>
//                                                 )}
//                                             </div>
//                                         )}
//                                     </div>
//                                     <div className="sr-grade-box" style={{ borderLeft: `4px solid ${activeInkColor}`, marginTop: '1rem', padding: '1rem', background: 'white', borderRadius: '6px' }}>
//                                         {renderReadOnlyLayers()}
//                                         {(!isPrintMode && isActiveRole) && renderActiveGradeControls(block.id)}
//                                     </div>
//                                 </div>
//                             </div>
//                         );
//                     }

//                     if (block.type === 'code_sandbox') {
//                         const codePayload = typeof learnerAns === 'object' && learnerAns?.codeData ? learnerAns.codeData : learnerAns;
//                         return (
//                             <div key={block.id} className="sr-q-card" style={{ borderTop: '4px solid black', marginBottom: '2rem' }}>
//                                 <div className="sr-q-header">
//                                     <div style={{ display: 'flex', alignItems: 'flex-start', gap: '10px', width: '100%' }}>
//                                         <span className="sr-q-num" style={{ background: '#eff6ff', color: '#3b82f6', flexShrink: 0 }}>IDE</span>
//                                         <div style={{ display: 'flex', flexDirection: 'column', width: '100%' }}>
//                                             <div className="ap-code-sandbox-instructions" style={{ background: '#f8fafc', border: '1px solid #e2e8f0', borderRadius: '6px', padding: '1rem', width: '100%' }}>
//                                                 {block.title && (
//                                                     <h3 style={{ fontSize: '1.05rem', fontWeight: 700, color: '#0f172a', marginBottom: '0.75rem', borderBottom: '1px solid #e2e8f0', paddingBottom: '0.5rem' }}>
//                                                         {block.title}
//                                                     </h3>
//                                                 )}
//                                                 {block.question && (
//                                                     <RichMathText html={block.question} style={{ color: '#334155' }} />
//                                                 )}
//                                             </div>
//                                         </div>
//                                     </div>

//                                     {!isPrintMode && isActiveRole && !isMentor && !(canModerate && isWorkplaceModule) && (
//                                         <div className="sr-visual-mark" style={{ flexShrink: 0, marginLeft: '10px' }}>
//                                             <button onClick={() => handleVisualMark(block.id, true, maxM)} className="sr-mark-btn" style={activeData.isCorrect === true ? { color: activeInkColor, border: `1px solid ${activeInkColor}`, background: 'white' } : {}} title="Mark Correct"><Check size={20} /></button>
//                                             <button onClick={() => handleVisualMark(block.id, false, maxM)} className="sr-mark-btn" style={activeData.isCorrect === false ? { color: activeInkColor, border: `1px solid ${activeInkColor}`, background: 'white' } : {}} title="Mark Incorrect"><X size={20} /></button>
//                                         </div>
//                                     )}
//                                 </div>

//                                 <div className="sr-q-body">
//                                     {renderNetworkIDEToggleUI(block)}
//                                     {renderBlockImages(block, openGallery)}
//                                     {renderBlockFiles(block, openDocPreview)}
//                                     {renderResourceLinks(codePayload?.resourceLinks || learnerAns?.resourceLinks)}

//                                     <ReviewCodeSandbox
//                                         block={block}
//                                         learnerAns={learnerAns}
//                                         submissionId={submission.id}
//                                     />

//                                     <div className="sr-grade-box" style={{ borderLeft: `4px solid ${activeInkColor}`, marginTop: '1rem', padding: '1rem', background: 'white', borderRadius: '6px' }}>
//                                         {renderReadOnlyLayers()}
//                                         {(!isPrintMode && isActiveRole) && renderActiveGradeControls(block.id)}
//                                     </div>
//                                 </div>
//                             </div>
//                         );
//                     }

//                     if (block.type === 'mcq') {
//                         return (
//                             <div key={block.id} className="sr-q-card" style={{ borderTop: '4px solid black', marginBottom: '2rem' }}>
//                                 <div className="sr-q-header">
//                                     <div style={{ display: 'flex', alignItems: 'flex-start', gap: '10px', width: '100%' }}>
//                                         <span className="sr-q-num" style={{ background: '#f1f5f9', color: '#073f4e', flexShrink: 0 }}>Q{qNum}</span>
//                                         <RichMathText html={block.question} style={{ color: '#073f4e', fontWeight: 'bold', margin: 0, flex: 1, minWidth: 0 }} />
//                                     </div>
//                                     {!isPrintMode && isActiveRole && !isMentor && !(canModerate && isWorkplaceModule) && (
//                                         <div className="sr-visual-mark" style={{ flexShrink: 0, marginLeft: '10px' }}>
//                                             <button onClick={() => handleVisualMark(block.id, true, maxM)} className="sr-mark-btn" style={activeData.isCorrect === true ? { color: activeInkColor, border: `1px solid ${activeInkColor}`, background: 'white' } : {}} title="Mark Correct"><Check size={20} /></button>
//                                             <button onClick={() => handleVisualMark(block.id, false, maxM)} className="sr-mark-btn" style={activeData.isCorrect === false ? { color: activeInkColor, border: `1px solid ${activeInkColor}`, background: 'white' } : {}} title="Mark Incorrect"><X size={20} /></button>
//                                         </div>
//                                     )}
//                                 </div>
//                                 <div className="sr-q-body">
//                                     {renderBlockImages(block, openGallery)}
//                                     {renderBlockFiles(block, openDocPreview)}
//                                     <div className="sr-answer-box">
//                                         <div className="sr-answer-label" style={{ color: 'black' }}>Learner's Response:</div>
//                                         <div className={`sr-mcq-ans ${learnerAns === block.correctOption ? 'correct' : 'wrong'}`}>
//                                             <span style={{ color: 'black', wordBreak: 'break-word', overflowWrap: 'anywhere' }}>{learnerAns !== undefined ? `${String.fromCharCode(65 + Number(learnerAns))}. ${block.options?.[learnerAns] || ''}` : 'No answer provided.'}</span>
//                                             {learnerAns === block.correctOption && <CheckCircle size={14} color="black" />}
//                                         </div>
//                                         <div className="sr-mcq-correct-hint" style={{ color: 'black' }}>Correct Answer: <strong>{String.fromCharCode(65 + Number(block.correctOption))}. {block.options?.[block.correctOption]}</strong></div>
//                                     </div>
//                                     <div className="sr-grade-box" style={{ borderLeft: `4px solid ${activeInkColor}`, marginTop: '1rem', padding: '1rem', background: 'white', borderRadius: '6px' }}>
//                                         {renderReadOnlyLayers()}
//                                         {(!isPrintMode && isActiveRole) && renderActiveGradeControls(block.id)}
//                                     </div>
//                                 </div>
//                             </div>
//                         );
//                     }

//                     if (block.type === 'text') {
//                         return (
//                             <div key={block.id} className="sr-q-card" style={{ borderTop: '4px solid black', marginBottom: '2rem' }}>
//                                 <div className="sr-q-header">
//                                     <div style={{ display: 'flex', alignItems: 'flex-start', gap: '10px', width: '100%' }}>
//                                         <span className="sr-q-num" style={{ background: '#f1f5f9', color: '#073f4e', flexShrink: 0 }}>Q{qNum}</span>
//                                         <RichMathText html={block.question} style={{ color: '#073f4e', fontWeight: 'bold', margin: 0, flex: 1, minWidth: 0 }} />
//                                     </div>
//                                     {!isPrintMode && isActiveRole && !isMentor && !(canModerate && isWorkplaceModule) && (
//                                         <div className="sr-visual-mark" style={{ flexShrink: 0, marginLeft: '10px' }}>
//                                             <button onClick={() => handleVisualMark(block.id, true, maxM)} className="sr-mark-btn" style={activeData.isCorrect === true ? { color: activeInkColor, border: `1px solid ${activeInkColor}`, background: 'white' } : {}} title="Mark Correct"><Check size={20} /></button>
//                                             <button onClick={() => handleVisualMark(block.id, false, maxM)} className="sr-mark-btn" style={activeData.isCorrect === false ? { color: activeInkColor, border: `1px solid ${activeInkColor}`, background: 'white' } : {}} title="Mark Incorrect"><X size={20} /></button>
//                                         </div>
//                                     )}
//                                 </div>
//                                 <div className="sr-q-body">
//                                     {renderBlockImages(block, openGallery)}
//                                     {renderBlockFiles(block, openDocPreview)}
//                                     <div className="sr-answer-box">
//                                         <div className="sr-answer-label" style={{ color: 'black' }}>Learner's Response:</div>
//                                         <div className="sr-text-ans">
//                                             {learnerAns ? <RichMathText html={getAnswerString(learnerAns)} style={{ color: 'black' }} /> : <span style={{ color: 'black', fontStyle: 'italic' }}>No answer provided.</span>}
//                                         </div>
//                                     </div>
//                                     <div className="sr-grade-box" style={{ borderLeft: `4px solid ${activeInkColor}`, marginTop: '1rem', padding: '1rem', background: 'white', borderRadius: '6px' }}>
//                                         {renderReadOnlyLayers()}
//                                         {(!isPrintMode && isActiveRole) && renderActiveGradeControls(block.id)}
//                                     </div>
//                                 </div>
//                             </div>
//                         );
//                     }

//                     if (block.type === 'task') {
//                         const safeLearnerAns = typeof learnerAns === 'object' && learnerAns !== null ? learnerAns : { text: getAnswerString(learnerAns) };
//                         const uploadedFiles = getNormalizedEvidenceFiles(safeLearnerAns, block.id);

//                         const taskTabs = [
//                             { id: 'text', icon: <FileText size={14} />, label: 'Rich Text', val: safeLearnerAns.text },
//                             { id: 'audio', icon: <Mic size={14} />, label: 'Audio', val: safeLearnerAns.audioUrl },
//                             { id: 'url', icon: <LinkIcon size={14} />, label: 'Link', val: safeLearnerAns.url },
//                             { id: 'upload', icon: <UploadCloud size={14} />, label: uploadedFiles.length > 1 ? `File Upload (${uploadedFiles.length})` : 'File Upload', val: uploadedFiles.length > 0 },
//                             { id: 'code', icon: <Code size={14} />, label: 'Code IDE', val: safeLearnerAns.codeData || safeLearnerAns.code }
//                         ].filter(t => !!t.val);

//                         const activeTabId = activeTabs[block.id] || taskTabs[0]?.id;

//                         return (
//                             <div key={block.id} className="sr-q-card" style={{ borderTop: '4px solid black', marginBottom: '2rem' }}>
//                                 <div className="sr-q-header">
//                                     <div style={{ display: 'flex', alignItems: 'flex-start', gap: '10px', width: '100%' }}>
//                                         <span className="sr-q-num" style={{ background: '#ede9fe', color: '#8b5cf6', flexShrink: 0 }}>Q{qNum}</span>
//                                         <RichMathText html={block.question} style={{ color: '#073f4e', fontWeight: 'bold', margin: 0, flex: 1, minWidth: 0 }} />
//                                     </div>
//                                     {!isPrintMode && isActiveRole && !isMentor && !(canModerate && isWorkplaceModule) && (
//                                         <div className="sr-visual-mark" style={{ flexShrink: 0, marginLeft: '10px' }}>
//                                             <button onClick={() => handleVisualMark(block.id, true, maxM)} className="sr-mark-btn" style={activeData.isCorrect === true ? { color: activeInkColor, border: `1px solid ${activeInkColor}`, background: 'white' } : {}} title="Mark Correct"><Check size={20} /></button>
//                                             <button onClick={() => handleVisualMark(block.id, false, maxM)} className="sr-mark-btn" style={activeData.isCorrect === false ? { color: activeInkColor, border: `1px solid ${activeInkColor}`, background: 'white' } : {}} title="Mark Incorrect"><X size={20} /></button>
//                                         </div>
//                                     )}
//                                 </div>
//                                 <div className="sr-q-body">
//                                     {renderNetworkIDEToggleUI(block)}
//                                     {renderBlockImages(block, openGallery)}
//                                     {renderBlockFiles(block, openDocPreview)}
//                                     <div className="sr-answer-box">
//                                         <div className="sr-answer-label" style={{ color: 'black', display: 'flex', alignItems: 'center', gap: '6px' }}><Layers size={14} /> Learner Evidence Submitted:</div>

//                                         {(!safeLearnerAns || Object.keys(safeLearnerAns).length === 0 || (!safeLearnerAns.text && !safeLearnerAns.audioUrl && !safeLearnerAns.url && uploadedFiles.length === 0 && !safeLearnerAns.code && !safeLearnerAns.codeData && !safeLearnerAns.resourceLinks)) ? (
//                                             <span style={{ color: '#64748b', fontStyle: 'italic', display: 'block', padding: '10px' }}>No evidence uploaded by learner.</span>
//                                         ) : isPrintMode ? (
//                                             <div style={{ border: '1px solid #cbd5e1', borderRadius: '6px', padding: '10px', background: 'white' }}>
//                                                 {safeLearnerAns.text && <div style={{ marginBottom: '10px' }}><strong style={{ fontSize: '0.75rem', color: '#475569' }}>Rich Text Response:</strong><RichMathText html={safeLearnerAns.text} /></div>}
//                                                 {safeLearnerAns.audioUrl && <div style={{ marginBottom: '10px' }}><strong style={{ fontSize: '0.75rem', color: '#475569' }}>Audio Recording:</strong><div>URL: {safeLearnerAns.audioUrl}</div></div>}
//                                                 {safeLearnerAns.url && <div style={{ marginBottom: '10px' }}><strong style={{ fontSize: '0.75rem', color: '#475569' }}>Link:</strong><div><a href={safeLearnerAns.url} target="_blank" rel="noreferrer">{safeLearnerAns.url}</a></div></div>}
//                                                 {uploadedFiles.length > 0 && <div style={{ marginBottom: '10px' }}><MultiFilePreview files={uploadedFiles} /></div>}
//                                                 {(safeLearnerAns.codeData || safeLearnerAns.code) && <div><strong style={{ fontSize: '0.75rem', color: '#475569' }}>Code:</strong><pre style={{ background: '#f1f5f9', padding: '8px', borderRadius: '4px', overflowX: 'auto', fontSize: '0.8rem', fontFamily: 'monospace' }}>{typeof safeLearnerAns.code === 'string' ? safeLearnerAns.code : '[Interactive IDE Snapshot]'}</pre></div>}
//                                             </div>
//                                         ) : (
//                                             <>
//                                                 {renderResourceLinks(safeLearnerAns?.resourceLinks || safeLearnerAns?.codeData?.resourceLinks)}
//                                                 {taskTabs.length === 0 ? null : (
//                                                     <div style={{ border: '1px solid #e2e8f0', borderRadius: '8px', overflow: 'hidden', background: 'white' }}>
//                                                         <div className="no-print" style={{ display: 'flex', background: '#f8fafc', borderBottom: '1px solid #e2e8f0', overflowX: 'auto' }}>
//                                                             {taskTabs.map(t => (
//                                                                 <button key={t.id} onClick={() => setActiveTabs({ ...activeTabs, [block.id]: t.id })} style={{ padding: '10px 15px', border: 'none', borderBottom: activeTabId === t.id ? '2px solid var(--mlab-blue)' : '2px solid transparent', background: activeTabId === t.id ? 'white' : 'transparent', color: activeTabId === t.id ? 'var(--mlab-blue)' : '#64748b', fontWeight: activeTabId === t.id ? 'bold' : 'normal', fontSize: '0.8rem', display: 'flex', alignItems: 'center', gap: '6px', cursor: 'pointer', whiteSpace: 'nowrap' }}>
//                                                                     {t.icon} {t.label}
//                                                                 </button>
//                                                             ))}
//                                                         </div>
//                                                         <div style={{ padding: '15px' }}>
//                                                             {activeTabId === 'text' && <RichMathText html={safeLearnerAns.text} />}
//                                                             {activeTabId === 'audio' && <audio controls src={safeLearnerAns.audioUrl} style={{ width: '100%', height: '40px' }} />}
//                                                             {activeTabId === 'url' && <UrlPreview url={safeLearnerAns.url} />}
//                                                             {activeTabId === 'upload' && <MultiFilePreview files={uploadedFiles} onOpenDocPreview={openDocPreview} />}
//                                                             {activeTabId === 'code' && (
//                                                                 <ReviewCodeSandbox
//                                                                     block={{ id: `${block.id}_task`, title: `Live IDE Evidence`, template: 'vanilla' }}
//                                                                     learnerAns={safeLearnerAns.codeData || safeLearnerAns}
//                                                                     submissionId={submission.id}
//                                                                 />
//                                                             )}
//                                                         </div>
//                                                     </div>
//                                                 )}
//                                             </>
//                                         )}
//                                     </div>
//                                     <div className="sr-grade-box" style={{ borderLeft: `4px solid ${activeInkColor}`, marginTop: '1rem', padding: '1rem', background: 'white', borderRadius: '6px' }}>
//                                         {renderReadOnlyLayers()}
//                                         {(!isPrintMode && isActiveRole) && renderActiveGradeControls(block.id)}
//                                     </div>
//                                 </div>
//                             </div>
//                         );
//                     }

//                     if (block.type === 'logbook') {
//                         const entries = Array.isArray(learnerAns) ? learnerAns : [];
//                         const totalHours = entries.reduce((acc: number, curr: any) => acc + (Number(curr.hours) || 0), 0);

//                         return (
//                             <div key={block.id} className="sr-q-card" style={{ borderTop: '4px solid black', marginBottom: '2rem' }}>
//                                 <div className="sr-q-header">
//                                     <div style={{ display: 'flex', alignItems: 'flex-start', gap: '10px', width: '100%' }}>
//                                         <span className="sr-q-num" style={{ background: '#ffedd5', color: '#ea580c', flexShrink: 0 }}>LOG</span>
//                                         <RichMathText html={block.title} style={{ color: '#073f4e', fontWeight: 'bold', margin: 0, flex: 1, minWidth: 0 }} />
//                                     </div>
//                                 </div>
//                                 <div className="sr-q-body">
//                                     {renderBlockImages(block, openGallery)}
//                                     {renderBlockFiles(block, openDocPreview)}
//                                     <div className="sr-answer-box">
//                                         <div className="sr-answer-label" style={{ color: 'black', display: 'flex', alignItems: 'center', gap: '6px' }}><CalendarRange size={14} /> Workplace Hours Logged:</div>
//                                         {entries.length === 0 ? (
//                                             <span style={{ color: '#64748b', fontStyle: 'italic', display: 'block', padding: '10px' }}>No entries logged by learner.</span>
//                                         ) : (
//                                             <div>
//                                                 <div style={{ overflowX: 'auto', border: '1px solid #e2e8f0', borderRadius: '6px' }}>
//                                                     <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: '0.85rem', textAlign: 'left', background: 'white' }}>
//                                                         <thead>
//                                                             <tr style={{ background: '#f8fafc', borderBottom: '2px solid #cbd5e1', color: '#334155' }}>
//                                                                 <th style={{ padding: '10px' }}>Date</th>
//                                                                 <th style={{ padding: '10px' }}>Assignment Task & Evidence</th>
//                                                                 <th style={{ padding: '10px' }}>Start Time</th>
//                                                                 <th style={{ padding: '10px' }}>Finish Time</th>
//                                                                 <th style={{ padding: '10px' }}>Total Hours</th>
//                                                             </tr>
//                                                         </thead>
//                                                         <tbody>
//                                                             {entries.map((entry: any, i: number) => {
//                                                                 const entryFiles = getNormalizedEvidenceFiles(entry, `${block.id}_log_${i}`);
//                                                                 return (
//                                                                     <tr key={i} style={{ borderBottom: '1px solid #f1f5f9', background: 'white', verticalAlign: 'top' }}>
//                                                                         <td style={{ padding: '10px', color: '#0f172a', fontWeight: 'bold' }}>{entry.date}</td>
//                                                                         <td style={{ padding: '10px', color: '#334155' }}>
//                                                                             <RichMathText html={entry.task || '<em>No task description provided.</em>'} style={{ fontSize: '0.85rem' }} />
//                                                                             {entryFiles.length > 0 && <div style={{ marginTop: '10px' }}><MultiFilePreview files={entryFiles} onOpenDocPreview={openDocPreview} /></div>}
//                                                                             {entry.url && <div style={{ marginTop: '10px' }}><UrlPreview url={entry.url} /></div>}
//                                                                         </td>
//                                                                         <td style={{ padding: '10px', color: '#475569' }}>{entry.startTime}</td>
//                                                                         <td style={{ padding: '10px', color: '#475569' }}>{entry.endTime}</td>
//                                                                         <td style={{ padding: '10px', color: '#0f172a', fontWeight: 'bold' }}>{entry.hours}</td>
//                                                                     </tr>
//                                                                 );
//                                                             })}
//                                                             <tr style={{ background: '#f1f5f9', fontWeight: 'bold' }}>
//                                                                 <td colSpan={4} style={{ padding: '10px', textAlign: 'right', fontFamily: 'var(--font-heading)', textTransform: 'uppercase', fontSize: '0.8rem', color: '#475569' }}>Total Logged Hours:</td>
//                                                                 <td style={{ padding: '10px', color: '#ea580c', fontSize: '1.1rem' }}>{totalHours}</td>
//                                                             </tr>
//                                                         </tbody>
//                                                     </table>
//                                                 </div>

//                                                 <LogbookHoursTally entries={entries} requiredHours={block.requiredHours} />

//                                                 {isMentor && canFacilitatorMark && (
//                                                     <div style={{ marginTop: '1rem', background: '#eff6ff', border: '1px solid #bfdbfe', borderRadius: '6px', padding: '1rem' }}>
//                                                         <div style={{ display: 'flex', alignItems: 'center', gap: '6px', marginBottom: '8px', color: '#1d4ed8', fontWeight: 'bold', fontSize: '0.8rem', textTransform: 'uppercase' }}>
//                                                             <ShieldCheck size={14} /> Supervisor Comments on Logbook
//                                                         </div>
//                                                         <textarea
//                                                             className="sr-feedback-input"
//                                                             rows={3}
//                                                             style={{ width: '100%', color: 'blue', fontStyle: 'italic', padding: '8px', border: '1px solid #bfdbfe', borderRadius: '4px', resize: 'vertical', background: 'white' }}
//                                                             placeholder="Comment on the accuracy and completeness of hours logged..."
//                                                             value={activeData.feedback || ''}
//                                                             onChange={e => handleFeedbackChange(block.id, e.target.value)}
//                                                         />
//                                                     </div>
//                                                 )}
//                                             </div>
//                                         )}
//                                     </div>
//                                 </div>
//                             </div>
//                         );
//                     }

//                     if (block.type === 'checklist') {
//                         return (
//                             <div key={block.id} className="sr-q-card" style={{ borderTop: '4px solid black', marginBottom: '2rem' }}>
//                                 <div className="sr-q-header">
//                                     <div style={{ display: 'flex', alignItems: 'flex-start', gap: '10px', width: '100%' }}>
//                                         <span className="sr-q-num" style={{ background: '#ccfbf1', color: '#0d9488', flexShrink: 0 }}>CHK</span>
//                                         <div style={{ display: 'flex', flexDirection: 'column', gap: '4px', flex: 1, minWidth: 0 }}>
//                                             <RichMathText html={block.title} style={{ color: '#073f4e', fontWeight: 'bold', margin: 0 }} />
//                                             <span style={{ fontSize: '0.75rem', color: '#64748b' }}>
//                                                 {isMentor ? 'Workplace observation checklist — verify each criterion.' : isSECAM ? 'mLab SECAM practical skill checklist.' : 'Assessor observation checklist.'}
//                                             </span>
//                                         </div>
//                                     </div>
//                                 </div>
//                                 <div className="sr-q-body">
//                                     {renderNetworkIDEToggleUI(block)}
//                                     {renderBlockImages(block, openGallery)}
//                                     {renderBlockFiles(block, openDocPreview)}
//                                     <div style={{ marginTop: '1rem' }}>
//                                         {block.criteria?.map((crit: string, i: number) => {
//                                             const mentorResult = fData.criteriaResults?.[i] || { status: null, comment: '' };
//                                             const assessorResult = aData.criteriaResults?.[i] || { status: null, comment: '' };
//                                             const modResult = mData.criteriaResults?.[i] || { status: null, comment: '' };
//                                             const myResult = activeData.criteriaResults?.[i] || { status: null, comment: '', startTime: '', endTime: '' };

//                                             let durationStr = '0m 0s';
//                                             if (myResult.startTime && myResult.endTime) {
//                                                 const diffMs = new Date(myResult.endTime).getTime() - new Date(myResult.startTime).getTime();
//                                                 if (diffMs > 0) {
//                                                     const m = Math.floor(diffMs / 60000);
//                                                     const s = Math.floor((diffMs % 60000) / 1000);
//                                                     durationStr = `${m}m ${s}s`;
//                                                 }
//                                             }

//                                             return (
//                                                 <div key={i} style={{ marginBottom: '1.5rem', padding: '1.25rem', border: '1px solid #cbd5e1', borderRadius: '8px', background: isActiveRole ? 'white' : '#f8fafc' }}>
//                                                     <p style={{ margin: '0 0 12px 0', fontWeight: 'bold', color: '#0f172a', fontSize: '0.95rem' }}>{i + 1}. {crit}</p>

//                                                     {block.requireEvidencePerCriterion !== false && (() => {
//                                                         const rawEv = learnerAns?.[`evidence_${i}`];
//                                                         const critEvidence = typeof rawEv === 'string' ? { text: rawEv } : (rawEv || {});
//                                                         const uploadedFiles = getNormalizedEvidenceFiles(critEvidence, `${block.id}_ev_${i}`);
//                                                         const safeText = getAnswerString(critEvidence.text);
//                                                         const cleanTextCheck = safeText ? safeText.replace(/<[^>]*>/g, '').trim() : '';
//                                                         const isTextTrulyEmpty = cleanTextCheck.length === 0;

//                                                         const allTabs = [
//                                                             { id: 'upload', icon: <UploadCloud size={13} />, label: uploadedFiles.length > 1 ? `File Artifacts (${uploadedFiles.length})` : 'File Artifact', val: uploadedFiles.length > 0, render: () => <MultiFilePreview files={uploadedFiles} onOpenDocPreview={openDocPreview} /> },
//                                                             { id: 'url', icon: <LinkIcon size={13} />, label: 'Web Link', val: critEvidence.url, render: () => <UrlPreview url={critEvidence.url} /> },
//                                                             { id: 'code', icon: <Code size={13} />, label: 'Source Code', val: critEvidence.codeData || critEvidence.code, render: () => <ReviewCodeSandbox block={{ id: `${block.id}_ev_${i}`, title: `Criterion ${i + 1} Code Evidence`, template: 'vanilla' }} learnerAns={critEvidence.codeData || critEvidence} submissionId={submission.id} /> },
//                                                             { id: 'text', icon: <FileText size={13} />, label: 'Learner Notes', val: isTextTrulyEmpty ? null : critEvidence.text, render: () => <RichMathText html={critEvidence.text} /> }
//                                                         ];

//                                                         const activeEvidenceTabs = allTabs.filter(t => !!t.val);
//                                                         const hasUploadedEvidence = activeEvidenceTabs.length > 0;
//                                                         const isObservedOrTimed = !!(myResult.startTime || myResult.status || mentorResult.status || assessorResult.status);

//                                                         if (!hasUploadedEvidence) {
//                                                             if (isObservedOrTimed) {
//                                                                 return (
//                                                                     <div style={{ background: '#fffbeb', border: '1px solid #fef3c7', padding: '12px 15px', borderRadius: '6px', marginBottom: '15px', display: 'flex', alignItems: 'center', gap: '8px', color: '#b45309' }}>
//                                                                         <AlertCircle size={18} className="animate-pulse" style={{ color: '#d97706', flexShrink: 0 }} />
//                                                                         <div>
//                                                                             <span style={{ fontSize: '0.8rem', fontWeight: 'bold', textTransform: 'uppercase', letterSpacing: '0.05em', display: 'block' }}>Evidence Pending</span>
//                                                                             <span style={{ fontSize: '0.75rem', color: '#78350f' }}>Observation logged, but waiting for the learner to upload their supporting files.</span>
//                                                                         </div>
//                                                                     </div>
//                                                                 );
//                                                             }
//                                                             return <p style={{ margin: '0 0 12px 0', fontSize: '0.8rem', color: '#64748b', fontStyle: 'italic', background: '#f1f5f9', padding: '8px', borderRadius: '4px' }}>Awaiting learner evidence upload.</p>;
//                                                         }

//                                                         const isDraft = ['not_started', 'in_progress'].includes(String(submission?.status || '').toLowerCase());
//                                                         const subTabKey = `${block.id}_ev_${i}`;
//                                                         const activeSubTab = activeTabs[subTabKey] || activeEvidenceTabs[0]?.id;
//                                                         const selectedTabConfig = activeEvidenceTabs.find(t => t.id === activeSubTab) || activeEvidenceTabs[0];
//                                                         const expandKey = `${subTabKey}_expanded`;
//                                                         const isTabExpanded = activeTabs[expandKey] === 'true';

//                                                         return (
//                                                             <div style={{ background: isDraft ? '#fffdf5' : '#f5f3ff', border: isDraft ? '1px solid #fef08a' : '1px solid #c4b5fd', padding: '15px', borderRadius: '6px', marginBottom: '15px' }}>
//                                                                 <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: '10px', flexWrap: 'wrap', gap: '8px' }}>
//                                                                     <label style={{ display: 'flex', alignItems: 'center', gap: '6px', fontSize: '0.85rem', fontWeight: 'bold', color: isDraft ? '#b45309' : '#6d28d9', textTransform: 'uppercase' }}>
//                                                                         <Layers size={16} /> {isDraft ? 'Learner Evidence (Live Draft Preview)' : 'Learner Evidence Submitted'}
//                                                                     </label>
//                                                                     {isDraft && (
//                                                                         <span style={{ fontSize: '0.68rem', background: '#d97706', color: 'white', padding: '2px 8px', borderRadius: '4px', fontWeight: 'bold', textTransform: 'uppercase', letterSpacing: '0.05em' }}>
//                                                                             Learner Modifying · Not Yet Submitted
//                                                                         </span>
//                                                                     )}
//                                                                 </div>

//                                                                 {renderResourceLinks(critEvidence.resourceLinks || critEvidence.codeData?.resourceLinks)}

//                                                                 <div className="no-print" style={{ display: 'flex', borderBottom: '1px solid #cbd5e1', gap: '4px', marginBottom: '10px', overflowX: 'auto', paddingBottom: '2px' }}>
//                                                                     {activeEvidenceTabs.map(tab => (
//                                                                         <button key={tab.id} type="button" onClick={() => setActiveTabs({ ...activeTabs, [subTabKey]: tab.id })} style={{ display: 'flex', alignItems: 'center', gap: '5px', padding: '6px 12px', fontSize: '0.75rem', border: 'none', borderBottom: activeSubTab === tab.id ? (isDraft ? '2px solid #b45309' : '2px solid #6d28d9') : '2px solid transparent', background: activeSubTab === tab.id ? 'white' : 'transparent', color: activeSubTab === tab.id ? (isDraft ? '#b45309' : '#6d28d9') : '#64748b', fontWeight: activeSubTab === tab.id ? 'bold' : 'normal', cursor: 'pointer', whiteSpace: 'nowrap', borderRadius: '4px 4px 0 0' }}>
//                                                                             {tab.icon} {tab.label}
//                                                                         </button>
//                                                                     ))}
//                                                                 </div>

//                                                                 <div style={{ position: 'relative' }}>
//                                                                     <div style={{ maxHeight: isTabExpanded ? 'none' : '150px', overflow: 'hidden', transition: 'max-height 0.2s ease-out', border: '1px solid #cbd5e1', borderRadius: '4px', padding: '10px', background: 'white' }}>
//                                                                         {selectedTabConfig?.render()}
//                                                                         {!isTabExpanded && <div style={{ position: 'absolute', bottom: 0, left: 0, right: 0, height: '30px', background: 'linear-gradient(to top, white, transparent)', pointerEvents: 'none' }} />}
//                                                                     </div>
//                                                                     <div style={{ marginTop: '6px', display: 'flex', justifyContent: 'flex-start' }}>
//                                                                         <button type="button" onClick={() => setActiveTabs({ ...activeTabs, [expandKey]: isTabExpanded ? 'false' : 'true' })} style={{ background: '#f1f5f9', border: '1px solid #cbd5e1', padding: '3px 8px', fontSize: '0.7rem', fontWeight: 'bold', color: '#475569', borderRadius: '4px', cursor: 'pointer' }}>
//                                                                             {isTabExpanded ? 'Collapse Evidence View ↑' : 'Expand Evidence View ↓'}
//                                                                         </button>
//                                                                     </div>
//                                                                 </div>
//                                                             </div>
//                                                         );
//                                                     })()}

//                                                     {(isFacDone || mentorResult.status) && (!canFacilitatorMark || isPrintMode) && (
//                                                         <div style={{ background: '#eff6ff', border: '1px solid #bfdbfe', borderRadius: '6px', padding: '10px', marginBottom: '10px' }}>
//                                                             <span style={{ fontSize: '0.7rem', fontWeight: 'bold', color: '#1d4ed8', textTransform: 'uppercase', display: 'flex', gap: '5px' }}>
//                                                                 <ShieldCheck size={12} /> {savedFacRole === 'mentor' ? 'Workplace Mentor Observation' : 'Facilitator Pre-Mark'}
//                                                             </span>
//                                                             <span style={{ fontSize: '0.85rem', fontWeight: 'bold', color: mentorResult.status === 'C' || mentorResult.status === 'HC' ? '#166534' : mentorResult.status === 'NYC' ? '#991b1b' : '#64748b' }}>
//                                                                 {getStatusLabel(mentorResult.status, savedFacRole === 'mentor' ? 'mentor' : 'facilitator', false)}
//                                                             </span>
//                                                             {mentorResult.comment && <div style={{ fontSize: '0.82rem', color: '#1e40af', fontStyle: 'italic', marginTop: '4px' }}>{mentorResult.comment}</div>}
//                                                         </div>
//                                                     )}

//                                                     {(isAssDone || assessorResult.status) && (!canGrade || isPrintMode) && (
//                                                         <div style={{ background: '#fef2f2', border: '1px solid #fca5a5', borderRadius: '6px', padding: '10px', marginBottom: '10px' }}>
//                                                             <span style={{ fontSize: '0.7rem', fontWeight: 'bold', color: '#b91c1c', textTransform: 'uppercase', display: 'flex', gap: '5px' }}>
//                                                                 <AwardIcon size={12} /> Assessor Grade
//                                                             </span>
//                                                             <span style={{ fontSize: '0.85rem', fontWeight: 'bold', color: assessorResult.status === 'C' || assessorResult.status === 'HC' ? '#166534' : assessorResult.status === 'NYC' ? '#991b1b' : '#64748b' }}>
//                                                                 {getStatusLabel(assessorResult.status, 'assessor', false)}
//                                                             </span>
//                                                             {assessorResult.comment && <div style={{ fontSize: '0.82rem', color: '#991b1b', fontStyle: 'italic', marginTop: '4px' }}>{assessorResult.comment}</div>}
//                                                         </div>
//                                                     )}

//                                                     {(isModDone || modResult.status || modResult.comment) && (!canModerate || isPrintMode) && (
//                                                         <div style={{ background: '#f0fdf4', border: '1px solid #bbf7d0', borderRadius: '6px', padding: '10px', marginBottom: '10px' }}>
//                                                             <span style={{ fontSize: '0.7rem', fontWeight: 'bold', color: '#15803d', textTransform: 'uppercase', display: 'flex', gap: '5px' }}>
//                                                                 <ShieldCheck size={12} /> Moderator QA
//                                                             </span>
//                                                             {modResult.status && (
//                                                                 <span style={{ fontSize: '0.85rem', fontWeight: 'bold', color: modResult.status === 'C' || modResult.status === 'HC' ? '#166534' : modResult.status === 'NYC' ? '#991b1b' : '#64748b' }}>
//                                                                     {getStatusLabel(modResult.status, 'mod', false)}
//                                                                 </span>
//                                                             )}
//                                                             {modResult.comment && <div style={{ fontSize: '0.82rem', color: '#15803d', fontStyle: 'italic', marginTop: '4px' }}>{modResult.comment}</div>}
//                                                         </div>
//                                                     )}

//                                                     {(!isPrintMode && isActiveRole) && (
//                                                         <div style={{ display: 'flex', gap: '10px', alignItems: 'flex-start', flexWrap: 'wrap', borderTop: '1px dashed #cbd5e1', paddingTop: '10px', marginTop: '10px' }}>
//                                                             {block.requirePerCriterionTiming !== false && !canModerate && (
//                                                                 <div style={{ width: '100%', display: 'flex', alignItems: 'center', gap: '10px', marginBottom: '10px', background: '#f1f5f9', padding: '8px 12px', borderRadius: '6px', border: '1px solid #e2e8f0', flexWrap: 'wrap' }}>
//                                                                     <Timer size={16} color="#64748b" style={{ flexShrink: 0 }} />
//                                                                     <span style={{ fontSize: '0.8rem', fontWeight: 'bold', color: '#475569', minWidth: '80px' }}>Task Timer:</span>

//                                                                     {!myResult.startTime ? (
//                                                                         <button onClick={() => handleCriterionChange(block.id, i, 'startTime', new Date().toISOString())} className="ab-btn sm" style={{ background: '#10b981', color: 'white', border: 'none', padding: '4px 12px', borderRadius: '4px', fontSize: '0.75rem', display: 'flex', alignItems: 'center', gap: '4px', cursor: 'pointer' }}><Play size={12} /> Start</button>
//                                                                     ) : (
//                                                                         <div style={{ display: 'flex', gap: '15px', flexWrap: 'wrap', alignItems: 'center', flex: 1 }}>
//                                                                             <div style={{ display: 'flex', alignItems: 'center', gap: '6px', fontSize: '0.75rem', color: '#334155' }}>
//                                                                                 <strong>Start:</strong>
//                                                                                 <input type="datetime-local" className="datetime-input" value={myResult.startTime ? moment(myResult.startTime).format('YYYY-MM-DDTHH:mm') : ''} onChange={(e) => handleCriterionChange(block.id, i, 'startTime', e.target.value ? new Date(e.target.value).toISOString() : '')} style={{ padding: '2px 6px', fontSize: '0.75rem', borderRadius: '4px', border: '1px solid #cbd5e1', background: 'white', color: 'black' }} />
//                                                                             </div>

//                                                                             {!myResult.endTime ? (
//                                                                                 <button onClick={() => handleCriterionChange(block.id, i, 'endTime', new Date().toISOString())} className="ab-btn sm" style={{ background: '#ef4444', color: 'white', border: 'none', padding: '4px 12px', borderRadius: '4px', fontSize: '0.75rem', display: 'flex', alignItems: 'center', gap: '4px', cursor: 'pointer' }}><Square size={12} /> Stop</button>
//                                                                             ) : (
//                                                                                 <div style={{ display: 'flex', alignItems: 'center', gap: '10px' }}>
//                                                                                     <div style={{ display: 'flex', alignItems: 'center', gap: '6px', fontSize: '0.75rem', color: '#334155' }}>
//                                                                                         <strong>End:</strong>
//                                                                                         <input type="datetime-local" className="datetime-input" value={myResult.endTime ? moment(myResult.endTime).format('YYYY-MM-DDTHH:mm') : ''} onChange={(e) => handleCriterionChange(block.id, i, 'endTime', e.target.value ? new Date(e.target.value).toISOString() : '')} style={{ padding: '2px 6px', fontSize: '0.75rem', borderRadius: '4px', border: '1px solid #cbd5e1', background: 'white', color: 'black' }} />
//                                                                                     </div>
//                                                                                     <span style={{ color: '#0ea5e9', fontWeight: 'bold', background: '#e0f2fe', padding: '4px 8px', borderRadius: '4px', fontSize: '0.75rem' }}>Duration: {durationStr}</span>
//                                                                                 </div>
//                                                                             )}
//                                                                         </div>
//                                                                     )}
//                                                                 </div>
//                                                             )}
//                                                             <div style={{ display: 'flex', gap: '10px', flexWrap: 'wrap' }}>
//                                                                 {isSECAM ? (
//                                                                     <>
//                                                                         <label style={{ display: 'flex', alignItems: 'center', gap: '4px', fontSize: '0.8rem', background: myResult.status === 'HC' ? '#dcfce7' : '#f8fafc', padding: '6px 10px', borderRadius: '4px', border: myResult.status === 'HC' ? '2px solid #16a34a' : '1px solid #cbd5e1', color: myResult.status === 'HC' ? '#15803d' : '#64748b', fontWeight: 'bold', cursor: canModerate ? 'not-allowed' : 'pointer' }}>
//                                                                             <input type="radio" disabled={canModerate} checked={myResult.status === 'HC'} onChange={() => handleCriterionChange(block.id, i, 'status', 'HC')} style={{ accentColor: '#16a34a' }} />
//                                                                             L4: Highly Competent
//                                                                         </label>
//                                                                         <label style={{ display: 'flex', alignItems: 'center', gap: '4px', fontSize: '0.8rem', background: myResult.status === 'C' ? '#e0f2fe' : '#f8fafc', padding: '6px 10px', borderRadius: '4px', border: myResult.status === 'C' ? '2px solid #0284c7' : '1px solid #cbd5e1', color: myResult.status === 'C' ? '#0369a1' : '#64748b', fontWeight: 'bold', cursor: canModerate ? 'not-allowed' : 'pointer' }}>
//                                                                             <input type="radio" disabled={canModerate} checked={myResult.status === 'C'} onChange={() => handleCriterionChange(block.id, i, 'status', 'C')} style={{ accentColor: '#0284c7' }} />
//                                                                             L3: Competent
//                                                                         </label>
//                                                                         <label style={{ display: 'flex', alignItems: 'center', gap: '4px', fontSize: '0.8rem', background: myResult.status === 'DEV' ? '#fef3c7' : '#f8fafc', padding: '6px 10px', borderRadius: '4px', border: myResult.status === 'DEV' ? '2px solid #d97706' : '1px solid #cbd5e1', color: myResult.status === 'DEV' ? '#b45309' : '#64748b', fontWeight: 'bold', cursor: canModerate ? 'not-allowed' : 'pointer' }}>
//                                                                             <input type="radio" disabled={canModerate} checked={myResult.status === 'DEV'} onChange={() => handleCriterionChange(block.id, i, 'status', 'DEV')} style={{ accentColor: '#d97706' }} />
//                                                                             L2: Developing
//                                                                         </label>
//                                                                         <label style={{ display: 'flex', alignItems: 'center', gap: '4px', fontSize: '0.8rem', background: myResult.status === 'NYC' ? '#fee2e2' : '#f8fafc', padding: '6px 10px', borderRadius: '4px', border: myResult.status === 'NYC' ? '2px solid #ef4444' : '1px solid #cbd5e1', color: myResult.status === 'NYC' ? '#991b1b' : '#64748b', fontWeight: 'bold', cursor: canModerate ? 'not-allowed' : 'pointer' }}>
//                                                                             <input type="radio" disabled={canModerate} checked={myResult.status === 'NYC'} onChange={() => handleCriterionChange(block.id, i, 'status', 'NYC')} style={{ accentColor: '#ef4444' }} />
//                                                                             L1: NYC
//                                                                         </label>
//                                                                     </>
//                                                                 ) : (
//                                                                     <>
//                                                                         <label style={{ display: 'flex', alignItems: 'center', gap: '4px', fontSize: '0.85rem', background: myResult.status === 'C' ? '#dcfce7' : '#f8fafc', padding: '8px 12px', borderRadius: '4px', border: myResult.status === 'C' ? '2px solid #22c55e' : '1px solid #cbd5e1', color: myResult.status === 'C' ? '#166534' : '#64748b', fontWeight: 'bold', cursor: canModerate ? 'not-allowed' : 'pointer' }}>
//                                                                             <input type="radio" disabled={canModerate} checked={myResult.status === 'C'} onChange={() => handleCriterionChange(block.id, i, 'status', 'C')} style={{ accentColor: '#22c55e' }} />
//                                                                             {isMentor ? 'Observed ✓' : 'Competent (C)'}
//                                                                         </label>
//                                                                         <label style={{ display: 'flex', alignItems: 'center', gap: '4px', fontSize: '0.85rem', background: myResult.status === 'NYC' ? '#fee2e2' : '#f8fafc', padding: '8px 12px', borderRadius: '4px', border: myResult.status === 'NYC' ? '2px solid #ef4444' : '1px solid #cbd5e1', color: myResult.status === 'NYC' ? '#991b1b' : '#64748b', fontWeight: 'bold', cursor: canModerate ? 'not-allowed' : 'pointer' }}>
//                                                                             <input type="radio" disabled={canModerate} checked={myResult.status === 'NYC'} onChange={() => handleCriterionChange(block.id, i, 'status', 'NYC')} style={{ accentColor: '#ef4444' }} />
//                                                                             {isMentor ? 'Not Observed ✗' : 'NYC'}
//                                                                         </label>
//                                                                     </>
//                                                                 )}
//                                                             </div>
//                                                             <div style={{ flex: 1, minWidth: '250px' }}>
//                                                                 <textarea className="ab-input" disabled={canModerate && !isWorkplaceModule && !myResult.comment} rows={2} placeholder={isMentor ? "Supervisor observation notes..." : canModerate ? "Assessor's comments" : "Assessor comments / reasoning..."} value={myResult.comment} onChange={e => handleCriterionChange(block.id, i, 'comment', e.target.value)} style={{ fontSize: '0.85rem', width: '100%', border: '1px solid #e2e8f0', resize: 'vertical', background: 'white' }} />
//                                                             </div>
//                                                         </div>
//                                                     )}
//                                                 </div>
//                                             );
//                                         })}

//                                         <div className="sr-grade-box" style={{ borderTop: `1px dashed #cbd5e1`, marginTop: '1rem', paddingTop: '1rem' }}>
//                                             {renderReadOnlyLayers()}
//                                             {(!isPrintMode && isActiveRole) && renderActiveGradeControls(block.id)}
//                                         </div>

//                                         {block.requireObservationDeclaration !== false && !canModerate && (
//                                             <div style={{ marginTop: '2rem', padding: '1.5rem', background: '#f8fafc', border: '1px solid #cbd5e1', borderRadius: '8px', borderLeft: `4px solid ${activeInkColor}` }}>
//                                                 <h4 style={{ fontSize: '0.9rem', color: '#0f172a', margin: '0 0 15px 0', textTransform: 'uppercase', display: 'flex', alignItems: 'center', gap: '6px' }}>
//                                                     <ShieldCheck size={16} color={activeInkColor} />
//                                                     {isWorkplaceModule ? 'Mentor Verification Declaration' : isSECAM ? 'SECAM Evaluation Declaration' : 'Observation Declaration'}
//                                                 </h4>

//                                                 {block.requireTimeTracking !== false && (
//                                                     <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(180px, 1fr))', gap: '15px', marginBottom: '15px' }}>
//                                                         {(['obsDate', 'obsStartTime', 'obsEndTime'] as const).map((field, fi) => {
//                                                             const labels = ['Date of Observation', 'Session Start Time', 'Session End Time'];
//                                                             const types = ['date', 'time', 'time'];
//                                                             const val = decData[field];
//                                                             return (
//                                                                 <div key={field}>
//                                                                     <label style={{ fontSize: '0.75rem', fontWeight: 'bold', color: '#475569', marginBottom: '4px', display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
//                                                                         {labels[fi]}
//                                                                         {isDeclarationInteractive && !isPrintMode && <button className="ab-text-btn" style={{ fontSize: '0.65rem', padding: 0 }} onClick={() => handleSetToNow(block.id, field)}>Set Now</button>}
//                                                                     </label>
//                                                                     {(!isDeclarationInteractive || isPrintMode)
//                                                                         ? <div style={{ fontWeight: 'bold', fontSize: '0.9rem', color: '#0f172a' }}>{field === 'obsDate' ? (val ? moment(val).format('DD/MM/YYYY') : '—') : (val || '—')}</div>
//                                                                         : <input type={types[fi]} className="ab-input" value={val || ''} onChange={e => handleGlobalChecklistChange(block.id, field, e.target.value)} />
//                                                                     }
//                                                                 </div>
//                                                             );
//                                                         })}
//                                                     </div>
//                                                 )}

//                                                 <label style={{ display: 'flex', alignItems: 'center', gap: '10px', fontSize: '0.85rem', color: '#0f172a', fontWeight: 'bold', background: decData.obsDeclaration ? '#eff6ff' : 'white', padding: '10px', borderRadius: '6px', border: '1px solid #bfdbfe', cursor: isDeclarationInteractive && !isPrintMode ? 'pointer' : 'default' }}>
//                                                     <input type="checkbox" disabled={!isDeclarationInteractive || isPrintMode} checked={decData.obsDeclaration || false} onChange={e => handleGlobalChecklistChange(block.id, 'obsDeclaration', e.target.checked)} style={{ width: '18px', height: '18px', accentColor: isDeclarationInteractive ? activeInkColor : '#64748b' }} />
//                                                     {isWorkplaceModule
//                                                         ? 'I confirm that I have directly observed this learner performing the above workplace activities in a real work environment, and that the evidence submitted is authentic.'
//                                                         : isSECAM
//                                                             ? 'I officially declare that I have evaluated the learner performing these practical skills and verified their submission.'
//                                                             : 'I officially declare that I have observed the learner performing these tasks and that the evidence was submitted by the learner.'}
//                                                 </label>
//                                             </div>
//                                         )}
//                                     </div>
//                                 </div>
//                             </div>
//                         );
//                     }

//                     if (block.type === 'qcto_workplace') {
//                         return (
//                             <div key={block.id} className="sr-q-card" style={{ borderTop: '4px solid black', marginBottom: '2rem' }}>
//                                 <div className="sr-q-header">
//                                     <div style={{ display: 'flex', alignItems: 'flex-start', gap: '10px', width: '100%' }}>
//                                         <span className="sr-q-num" style={{ background: isSECAM ? '#e0f2fe' : '#ffe4e6', color: isSECAM ? '#0369a1' : '#e11d48', flexShrink: 0 }}>
//                                             {isSECAM ? 'SECAM' : 'QCTO'}
//                                         </span>
//                                         <div style={{ display: 'flex', flexDirection: 'column', gap: '4px', flex: 1, minWidth: 0 }}>
//                                             <RichMathText html={`${block.weCode} – ${block.weTitle}`} style={{ color: '#073f4e', fontWeight: 'bold', margin: 0 }} />
//                                             <span style={{ fontSize: '0.75rem', color: '#64748b' }}>
//                                                 {isMentor ? 'Workplace Experience — Mentor Verification' : isSECAM ? 'SECAM Practical Skill Evaluation' : 'Workplace Experience Checkpoint'}
//                                             </span>
//                                         </div>
//                                     </div>
//                                 </div>

//                                 <div className="sr-q-body">
//                                     {renderNetworkIDEToggleUI(block)}
//                                     {renderBlockImages(block, openGallery)}
//                                     {renderBlockFiles(block, openDocPreview)}
//                                     {block.workActivities?.map((wa: any, actIdx: number) => {
//                                         const taskKey = `wa_${wa.id}_task`;
//                                         const dateKey = `wa_${wa.id}_date`;
//                                         const task = learnerAns?.[taskKey] || '';
//                                         const date = learnerAns?.[dateKey] || '';

//                                         const mentorResult = fData.activityResults?.[actIdx] || { status: null, comment: '' };
//                                         const assessorResult = aData.activityResults?.[actIdx] || { status: null, comment: '' };
//                                         const modResult = mData.activityResults?.[actIdx] || { status: null, comment: '' };
//                                         const myResult = activeData.activityResults?.[actIdx] || { status: null, comment: '' };

//                                         return (
//                                             <div key={wa.id} style={{ marginBottom: '2rem', border: '1px solid #cbd5e1', borderRadius: '8px', background: isActiveRole ? 'white' : '#f8fafc' }}>
//                                                 <div style={{ padding: '1rem', background: '#f8fafc', borderBottom: '1px solid #e2e8f0' }}>
//                                                     <h4 style={{ margin: '0 0 8px 0', color: '#073f4e' }}>{wa.code}: {wa.description}</h4>
//                                                 </div>
//                                                 <div style={{ padding: '1rem' }}>
//                                                     <div style={{ marginBottom: '1.5rem' }}>
//                                                         <div style={{ display: 'flex', gap: '20px', marginBottom: '15px', flexWrap: 'wrap' }}>
//                                                             {task && <div style={{ flex: 1, minWidth: '250px' }}><strong style={{ fontSize: '0.75rem', color: '#64748b' }}>Task Performed:</strong><RichMathText html={task} style={{ marginTop: '6px' }} /></div>}
//                                                             {date && <div style={{ minWidth: '120px' }}><strong style={{ fontSize: '0.75rem', color: '#64748b' }}>Date:</strong><div style={{ marginTop: '6px' }}>{new Date(date).toLocaleDateString()}</div></div>}
//                                                         </div>

//                                                         {wa.evidenceItems?.map((evItem: any) => {
//                                                             const seKey = `se_${evItem.id}`;
//                                                             const rawSe = learnerAns?.[seKey];
//                                                             const seData = typeof rawSe === 'string' ? { text: rawSe } : (rawSe || {});
//                                                             const uploadedFiles = getNormalizedEvidenceFiles(seData, `${block.id}_se_${evItem.id}`);

//                                                             return (
//                                                                 <div key={evItem.id} style={{ marginBottom: '1.5rem', background: '#f8fafc', padding: '10px', borderRadius: '6px', border: '1px solid #e2e8f0' }}>
//                                                                     <span style={{ fontSize: '0.75rem', fontWeight: 'bold', color: '#e11d48', display: 'block', marginBottom: '8px' }}>
//                                                                         Evidence: {evItem.code} - {evItem.description}
//                                                                     </span>
//                                                                     {uploadedFiles.length > 0 && <div style={{ marginBottom: '10px' }}><MultiFilePreview files={uploadedFiles} onOpenDocPreview={openDocPreview} /></div>}
//                                                                     {seData.url && <div style={{ marginBottom: '10px' }}><UrlPreview url={seData.url} /></div>}
//                                                                     {(seData.codeData || seData.code) && (
//                                                                         <div style={{ marginBottom: '10px' }}>
//                                                                             {renderResourceLinks(seData.codeData?.resourceLinks || seData.resourceLinks)}
//                                                                             <ReviewCodeSandbox
//                                                                                 block={{ id: `${block.id}_se_${evItem.id}`, title: `Evidence: ${evItem.code}`, template: 'vanilla' }}
//                                                                                 learnerAns={seData.codeData || seData}
//                                                                                 submissionId={submission.id}
//                                                                             />
//                                                                         </div>
//                                                                     )}
//                                                                     {seData.text && <RichMathText html={seData.text} />}
//                                                                     {(uploadedFiles.length === 0 && !seData.url && !seData.code && !seData.codeData && !seData.text) && <span style={{ fontSize: '0.8rem', color: '#94a3b8', fontStyle: 'italic' }}>No evidence attached for this item.</span>}
//                                                                 </div>
//                                                             );
//                                                         })}
//                                                     </div>

//                                                     <div style={{ borderTop: '1px dashed #cbd5e1', paddingTop: '1rem' }}>
//                                                         {(isFacDone || mentorResult.status) && (!canFacilitatorMark || isPrintMode) && (
//                                                             <div style={{ background: '#eff6ff', border: '1px solid #bfdbfe', borderRadius: '6px', padding: '10px', marginBottom: '10px' }}>
//                                                                 <span style={{ fontSize: '0.7rem', fontWeight: 'bold', color: '#1d4ed8', textTransform: 'uppercase', display: 'flex', gap: '5px' }}>
//                                                                     <ShieldCheck size={12} /> {savedFacRole === 'mentor' ? 'Workplace Mentor Observation' : 'Facilitator Pre-Mark'}
//                                                                 </span>
//                                                                 <span style={{ fontSize: '0.85rem', fontWeight: 'bold', color: mentorResult.status === 'C' || mentorResult.status === 'HC' ? '#166534' : mentorResult.status === 'NYC' ? '#991b1b' : '#64748b' }}>
//                                                                     {getStatusLabel(mentorResult.status, savedFacRole === 'mentor' ? 'mentor' : 'facilitator', true)}
//                                                                 </span>
//                                                                 {mentorResult.comment && <div style={{ fontSize: '0.82rem', color: '#1e40af', fontStyle: 'italic', marginTop: '4px' }}>{mentorResult.comment}</div>}
//                                                             </div>
//                                                         )}

//                                                         {(isAssDone || assessorResult.status) && (!canGrade || isPrintMode) && (
//                                                             <div style={{ background: '#fef2f2', border: '1px solid #fca5a5', borderRadius: '6px', padding: '10px', marginBottom: '10px' }}>
//                                                                 <span style={{ fontSize: '0.7rem', fontWeight: 'bold', color: '#b91c1c', textTransform: 'uppercase', display: 'flex', gap: '5px' }}>
//                                                                     <AwardIcon size={12} /> Assessor Grade
//                                                                 </span>
//                                                                 <span style={{ fontSize: '0.85rem', fontWeight: 'bold', color: assessorResult.status === 'C' || assessorResult.status === 'HC' ? '#166534' : assessorResult.status === 'NYC' ? '#991b1b' : '#64748b' }}>
//                                                                     {getStatusLabel(assessorResult.status, 'assessor', true)}
//                                                                 </span>
//                                                                 {assessorResult.comment && <div style={{ fontSize: '0.82rem', color: '#991b1b', fontStyle: 'italic', marginTop: '4px' }}>{assessorResult.comment}</div>}
//                                                             </div>
//                                                         )}

//                                                         {(isModDone || modResult.status || modResult.comment) && (!canModerate || isPrintMode) && (
//                                                             <div style={{ background: '#f0fdf4', border: '1px solid #bbf7d0', borderRadius: '6px', padding: '10px', marginBottom: '10px' }}>
//                                                                 <span style={{ fontSize: '0.7rem', fontWeight: 'bold', color: '#15803d', textTransform: 'uppercase', display: 'flex', gap: '5px' }}>
//                                                                     <ShieldCheck size={12} /> Moderator QA
//                                                                 </span>
//                                                                 {modResult.status && (
//                                                                     <span style={{ fontSize: '0.85rem', fontWeight: 'bold', color: modResult.status === 'C' || modResult.status === 'HC' ? '#166534' : modResult.status === 'NYC' ? '#991b1b' : '#64748b' }}>
//                                                                         {getStatusLabel(modResult.status, 'mod', true)}
//                                                                     </span>
//                                                                 )}
//                                                                 {modResult.comment && <div style={{ fontSize: '0.82rem', color: '#15803d', fontStyle: 'italic', marginTop: '4px' }}>{modResult.comment}</div>}
//                                                             </div>
//                                                         )}

//                                                         {(!isPrintMode && isActiveRole) && (
//                                                             <div style={{ display: 'flex', gap: '10px', alignItems: 'flex-start', flexWrap: 'wrap', borderTop: '1px dashed #cbd5e1', paddingTop: '10px', marginTop: '10px' }}>
//                                                                 <div style={{ display: 'flex', gap: '10px', flexWrap: 'wrap' }}>
//                                                                     {isSECAM ? (
//                                                                         <>
//                                                                             <label style={{ display: 'flex', alignItems: 'center', gap: '4px', fontSize: '0.8rem', background: myResult.status === 'HC' ? '#dcfce7' : '#f8fafc', padding: '6px 10px', borderRadius: '4px', border: myResult.status === 'HC' ? '2px solid #16a34a' : '1px solid #cbd5e1', color: myResult.status === 'HC' ? '#15803d' : '#64748b', fontWeight: 'bold', cursor: canModerate ? 'not-allowed' : 'pointer' }}>
//                                                                                 <input type="radio" disabled={canModerate} checked={myResult.status === 'HC'} onChange={() => handleActivityStatusChange(block.id, actIdx, 'HC')} style={{ accentColor: '#16a34a' }} />
//                                                                                 L4: Highly Competent
//                                                                             </label>
//                                                                             <label style={{ display: 'flex', alignItems: 'center', gap: '4px', fontSize: '0.8rem', background: myResult.status === 'C' ? '#e0f2fe' : '#f8fafc', padding: '6px 10px', borderRadius: '4px', border: myResult.status === 'C' ? '2px solid #0284c7' : '1px solid #cbd5e1', color: myResult.status === 'C' ? '#0369a1' : '#64748b', fontWeight: 'bold', cursor: canModerate ? 'not-allowed' : 'pointer' }}>
//                                                                                 <input type="radio" disabled={canModerate} checked={myResult.status === 'C'} onChange={() => handleActivityStatusChange(block.id, actIdx, 'C')} style={{ accentColor: '#0284c7' }} />
//                                                                                 L3: Competent
//                                                                             </label>
//                                                                             <label style={{ display: 'flex', alignItems: 'center', gap: '4px', fontSize: '0.8rem', background: myResult.status === 'DEV' ? '#fef3c7' : '#f8fafc', padding: '6px 10px', borderRadius: '4px', border: myResult.status === 'DEV' ? '2px solid #d97706' : '1px solid #cbd5e1', color: myResult.status === 'DEV' ? '#b45309' : '#64748b', fontWeight: 'bold', cursor: canModerate ? 'not-allowed' : 'pointer' }}>
//                                                                                 <input type="radio" disabled={canModerate} checked={myResult.status === 'DEV'} onChange={() => handleActivityStatusChange(block.id, actIdx, 'DEV')} style={{ accentColor: '#d97706' }} />
//                                                                                 L2: Developing
//                                                                             </label>
//                                                                             <label style={{ display: 'flex', alignItems: 'center', gap: '4px', fontSize: '0.8rem', background: myResult.status === 'NYC' ? '#fee2e2' : '#f8fafc', padding: '6px 10px', borderRadius: '4px', border: myResult.status === 'NYC' ? '2px solid #ef4444' : '1px solid #cbd5e1', color: myResult.status === 'NYC' ? '#991b1b' : '#64748b', fontWeight: 'bold', cursor: canModerate ? 'not-allowed' : 'pointer' }}>
//                                                                                 <input type="radio" disabled={canModerate} checked={myResult.status === 'NYC'} onChange={() => handleActivityStatusChange(block.id, actIdx, 'NYC')} style={{ accentColor: '#ef4444' }} />
//                                                                                 L1: NYC
//                                                                             </label>
//                                                                         </>
//                                                                     ) : (
//                                                                         <>
//                                                                             <label style={{ display: 'flex', alignItems: 'center', gap: '4px', fontSize: '0.85rem', background: myResult.status === 'C' ? '#dcfce7' : '#f8fafc', padding: '8px 12px', borderRadius: '4px', border: myResult.status === 'C' ? '2px solid #22c55e' : '1px solid #cbd5e1', color: myResult.status === 'C' ? '#166534' : '#64748b', fontWeight: 'bold', cursor: canModerate ? 'not-allowed' : 'pointer' }}>
//                                                                                 <input type="radio" disabled={canModerate} checked={myResult.status === 'C'} onChange={() => handleActivityStatusChange(block.id, actIdx, 'C')} style={{ accentColor: '#22c55e' }} />
//                                                                                 {isMentor ? 'Verified ✓' : 'Competent (C)'}
//                                                                             </label>
//                                                                             <label style={{ display: 'flex', alignItems: 'center', gap: '4px', fontSize: '0.85rem', background: myResult.status === 'NYC' ? '#fee2e2' : '#f8fafc', padding: '8px 12px', borderRadius: '4px', border: myResult.status === 'NYC' ? '2px solid #ef4444' : '1px solid #cbd5e1', color: myResult.status === 'NYC' ? '#991b1b' : '#64748b', fontWeight: 'bold', cursor: canModerate ? 'not-allowed' : 'pointer' }}>
//                                                                                 <input type="radio" disabled={canModerate} checked={myResult.status === 'NYC'} onChange={() => handleActivityStatusChange(block.id, actIdx, 'NYC')} style={{ accentColor: '#ef4444' }} />
//                                                                                 {isMentor ? 'Not Verified ✗' : 'NYC'}
//                                                                             </label>
//                                                                         </>
//                                                                     )}
//                                                                 </div>
//                                                                 <div style={{ flex: 1, minWidth: '250px' }}>
//                                                                     <textarea className="ab-input" disabled={canModerate && !myResult.comment} rows={2} placeholder={isMentor ? "Supervisor verification notes..." : canModerate ? "Assessor's comments" : "Assessor comments / reasoning..."} value={myResult.comment} onChange={e => handleActivityCommentChange(block.id, actIdx, e.target.value)} style={{ fontSize: '0.85rem', width: '100%', border: '1px solid #e2e8f0', resize: 'vertical', background: 'white' }} />
//                                                                 </div>
//                                                             </div>
//                                                         )}
//                                                     </div>
//                                                 </div>
//                                             </div>
//                                         );
//                                     })}
//                                     <div className="ap-workplace__toggles" style={{ marginTop: '1rem' }}>
//                                         {block.requireSelfAssessment !== false && (
//                                             <label className={`ap-workplace__toggle${learnerAns?.selfAssessmentDone ? ' ap-workplace__toggle--checked' : ''}`}>
//                                                 <CheckCircle size={16} color={learnerAns?.selfAssessmentDone ? 'var(--mlab-green)' : 'var(--mlab-grey-light)'} />
//                                                 <span className="ap-workplace__toggle-label" style={{ color: learnerAns?.selfAssessmentDone ? 'black' : 'var(--mlab-grey-light)' }}>Learner completed self-assessment.</span>
//                                             </label>
//                                         )}
//                                         {block.requireGoalPlanning !== false && (
//                                             <label className={`ap-workplace__toggle${learnerAns?.goalPlanningDone ? ' ap-workplace__toggle--checked' : ''}`}>
//                                                 <CheckCircle size={16} color={learnerAns?.goalPlanningDone ? 'var(--mlab-green)' : 'var(--mlab-grey-light)'} />
//                                                 <span className="ap-workplace__toggle-label" style={{ color: learnerAns?.goalPlanningDone ? 'black' : 'var(--mlab-grey-light)' }}>Learner updated goal planning document.</span>
//                                             </label>
//                                         )}
//                                     </div>

//                                     <div className="sr-grade-box" style={{ borderTop: `1px dashed #cbd5e1`, marginTop: '1rem', paddingTop: '1rem' }}>
//                                         {renderReadOnlyLayers()}
//                                         {(!isPrintMode && isActiveRole) && renderActiveGradeControls(block.id)}
//                                     </div>

//                                     {block.requireObservationDeclaration !== false && !canModerate && (
//                                         <div style={{ marginTop: '2rem', padding: '1.5rem', background: '#f8fafc', border: '1px solid #cbd5e1', borderRadius: '8px', borderLeft: `4px solid ${activeInkColor}` }}>
//                                             <h4 style={{ fontSize: '0.9rem', color: '#0f172a', margin: '0 0 15px 0', textTransform: 'uppercase', display: 'flex', alignItems: 'center', gap: '6px' }}>
//                                                 <ShieldCheck size={16} color={activeInkColor} />
//                                                 {isWorkplaceModule ? 'Mentor Verification Declaration' : isSECAM ? 'SECAM Evaluation Declaration' : 'Observation Declaration'}
//                                             </h4>

//                                             {block.requireTimeTracking !== false && (
//                                                 <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(180px, 1fr))', gap: '15px', marginBottom: '15px' }}>
//                                                     {(['obsDate', 'obsStartTime', 'obsEndTime'] as const).map((field, fi) => {
//                                                         const labels = ['Date of Observation', 'Session Start Time', 'Session End Time'];
//                                                         const types = ['date', 'time', 'time'];
//                                                         const val = decData[field];
//                                                         return (
//                                                             <div key={field}>
//                                                                 <label style={{ fontSize: '0.75rem', fontWeight: 'bold', color: '#475569', marginBottom: '4px', display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
//                                                                     {labels[fi]}
//                                                                     {isDeclarationInteractive && !isPrintMode && <button className="ab-text-btn" style={{ fontSize: '0.65rem', padding: 0 }} onClick={() => handleSetToNow(block.id, field)}>Set Now</button>}
//                                                                 </label>
//                                                                 {(!isDeclarationInteractive || isPrintMode)
//                                                                     ? <div style={{ fontWeight: 'bold', fontSize: '0.9rem', color: '#0f172a' }}>{field === 'obsDate' ? (val ? moment(val).format('DD/MM/YYYY') : '—') : (val || '—')}</div>
//                                                                     : <input type={types[fi]} className="ab-input" value={val || ''} onChange={e => handleGlobalChecklistChange(block.id, field, e.target.value)} />
//                                                                 }
//                                                             </div>
//                                                         );
//                                                     })}
//                                                 </div>
//                                             )}

//                                             <label style={{ display: 'flex', alignItems: 'center', gap: '10px', fontSize: '0.85rem', color: '#0f172a', fontWeight: 'bold', background: decData.obsDeclaration ? '#eff6ff' : 'white', padding: '10px', borderRadius: '6px', border: '1px solid #bfdbfe', cursor: isDeclarationInteractive && !isPrintMode ? 'pointer' : 'default' }}>
//                                                 <input type="checkbox" disabled={!isDeclarationInteractive || isPrintMode} checked={decData.obsDeclaration || false} onChange={e => handleGlobalChecklistChange(block.id, 'obsDeclaration', e.target.checked)} style={{ width: '18px', height: '18px', accentColor: isDeclarationInteractive ? activeInkColor : '#64748b' }} />
//                                                 {isWorkplaceModule
//                                                     ? 'I confirm that I have directly observed this learner performing the above workplace activities in a real work environment, and that the evidence submitted is authentic.'
//                                                     : isSECAM
//                                                         ? 'I officially declare that I have evaluated the learner performing these practical skills and verified their submission.'
//                                                         : 'I officially declare that I have observed the learner performing these tasks and that the evidence was submitted by the learner.'}
//                                             </label>
//                                         </div>
//                                     )}
//                                 </div>
//                             </div>
//                         );
//                     }
//                 }
//                 return null;
//             })}
//         </>
//     );
// };


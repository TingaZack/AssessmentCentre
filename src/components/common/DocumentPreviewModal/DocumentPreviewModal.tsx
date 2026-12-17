// src/components/common/DocumentPreviewModal/DocumentPreviewModal.tsx

import React, { useState, useEffect, useCallback } from 'react';
import { createPortal } from 'react-dom';
import JSZip from 'jszip';
import {
    X, ChevronLeft, ChevronRight, Download, FileText,
    ExternalLink, Loader2, AlertCircle, Table as TableIcon
} from 'lucide-react';

export interface PreviewDocumentItem {
    id?: string;
    url: string;
    name: string;
}

interface DocumentPreviewModalProps {
    documents: PreviewDocumentItem[];
    initialIndex?: number;
    onClose: () => void;
    portalTarget?: HTMLElement | null;
    isProctored?: boolean;
}

interface ParsedSheet {
    name: string;
    rows: string[][];
}

const getFileExtension = (doc: PreviewDocumentItem): string => {
    const fromName = doc.name?.split('.').pop()?.toLowerCase() || '';
    if (fromName && fromName.length <= 6 && !fromName.includes('/')) {
        return fromName;
    }
    const cleanUrl = doc.url.split('?')[0];
    return cleanUrl.split('.').pop()?.toLowerCase() || '';
};

const escapeHtml = (str: string): string =>
    str
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;');

const colLettersToIndex = (letters: string): number => {
    let col = 0;
    for (let i = 0; i < letters.length; i++) {
        col = col * 26 + (letters.charCodeAt(i) - 64);
    }
    return Math.max(0, col - 1);
};

const parseCsvRows = (raw: string): string[][] => {
    const lines = raw.split(/\r?\n/).filter((l) => l.trim().length > 0);
    return lines.slice(0, 300).map((line) => {
        const cells: string[] = [];
        let current = '';
        let inQuotes = false;
        for (let i = 0; i < line.length; i++) {
            const ch = line[i];
            if (ch === '"') {
                if (inQuotes && line[i + 1] === '"') {
                    current += '"';
                    i++;
                } else {
                    inQuotes = !inQuotes;
                }
            } else if (ch === ',' && !inQuotes) {
                cells.push(current.trim());
                current = '';
            } else {
                current += ch;
            }
        }
        cells.push(current.trim());
        return cells;
    });
};

/* ── CLIENT-SIDE DOCX TO HTML PARSER (VIA JSZIP) ── */
async function parseDocxToHtml(buffer: ArrayBuffer): Promise<string> {
    const zip = await JSZip.loadAsync(buffer);
    const docFile = zip.file('word/document.xml');
    if (!docFile) {
        throw new Error('Legacy binary .doc format cannot be previewed inline. Please download the file to view it.');
    }

    const xmlText = await docFile.async('string');
    const parser = new DOMParser();
    const xml = parser.parseFromString(xmlText, 'application/xml');

    const getAttr = (el: Element | null, name: string): string => {
        if (!el) return '';
        return el.getAttribute(`w:${name}`) || el.getAttribute(name) || '';
    };

    const renderParagraph = (pEl: Element): string => {
        const pPr = Array.from(pEl.children).find((c) => c.localName === 'pPr');
        const pStyleEl = pPr ? Array.from(pPr.children).find((c) => c.localName === 'pStyle') || null : null;
        const styleVal = getAttr(pStyleEl, 'val').toLowerCase();
        const isList = pPr ? Array.from(pPr.children).some((c) => c.localName === 'numPr') : false;

        let innerHtml = '';
        const runs = Array.from(pEl.getElementsByTagName('*')).filter((el) => el.localName === 'r');

        for (const r of runs) {
            const rPr = Array.from(r.children).find((c) => c.localName === 'rPr');
            const isBold = rPr
                ? Array.from(rPr.children).some((c) => c.localName === 'b' && getAttr(c, 'val') !== '0' && getAttr(c, 'val') !== 'false')
                : false;
            const isItalic = rPr
                ? Array.from(rPr.children).some((c) => c.localName === 'i' && getAttr(c, 'val') !== '0' && getAttr(c, 'val') !== 'false')
                : false;
            const isUnderline = rPr
                ? Array.from(rPr.children).some((c) => c.localName === 'u' && getAttr(c, 'val') !== 'none')
                : false;

            let runText = '';
            for (const child of Array.from(r.children)) {
                if (child.localName === 't') {
                    runText += escapeHtml(child.textContent || '');
                } else if (child.localName === 'br') {
                    runText += '<br />';
                } else if (child.localName === 'tab') {
                    runText += '&nbsp;&nbsp;&nbsp;&nbsp;';
                }
            }

            if (!runText) continue;
            if (isBold) runText = `<strong>${runText}</strong>`;
            if (isItalic) runText = `<em>${runText}</em>`;
            if (isUnderline) runText = `<u>${runText}</u>`;
            innerHtml += runText;
        }

        if (!innerHtml.trim()) {
            return '<div style="height:10px"></div>';
        }

        if (styleVal.includes('title') || styleVal === 'heading1' || styleVal === '1') {
            return `<h2 style="margin:18px 0 8px;font-size:1.3rem;color:#073f4e;border-bottom:2px solid #e2e8f0;padding-bottom:4px;">${innerHtml}</h2>`;
        }
        if (styleVal === 'heading2' || styleVal === '2' || styleVal.includes('subtitle')) {
            return `<h3 style="margin:14px 0 6px;font-size:1.08rem;color:#0f172a;">${innerHtml}</h3>`;
        }
        if (styleVal.startsWith('heading') || styleVal === '3') {
            return `<h4 style="margin:12px 0 4px;font-size:0.96rem;color:#1e293b;">${innerHtml}</h4>`;
        }
        if (isList) {
            return `<div style="margin:4px 0 4px 18px;display:flex;gap:8px;line-height:1.55;color:#1e293b;"><span>•</span><div>${innerHtml}</div></div>`;
        }
        return `<p style="margin:6px 0;line-height:1.6;color:#1e293b;">${innerHtml}</p>`;
    };

    const renderTable = (tblEl: Element): string => {
        const rows = Array.from(tblEl.children).filter((c) => c.localName === 'tr');
        if (rows.length === 0) return '';

        const rowsHtml = rows
            .map((tr, rIdx) => {
                const cells = Array.from(tr.children).filter((c) => c.localName === 'tc');
                const cellsHtml = cells
                    .map((tc) => {
                        const paras = Array.from(tc.children).filter((c) => c.localName === 'p');
                        const cellBody = paras.map(renderParagraph).join('') || '&nbsp;';
                        const tag = rIdx === 0 ? 'th' : 'td';
                        const bg = rIdx === 0 ? '#073f4e' : rIdx % 2 === 0 ? '#f8fafc' : '#ffffff';
                        const fg = rIdx === 0 ? '#ffffff' : '#0f172a';
                        return `<${tag} style="border:1px solid #cbd5e1;padding:8px 10px;text-align:left;vertical-align:top;background:${bg};color:${fg};font-size:0.84rem;">${cellBody}</${tag}>`;
                    })
                    .join('');
                return `<tr>${cellsHtml}</tr>`;
            })
            .join('');

        return `<div style="overflow-x:auto;margin:14px 0;"><table style="width:100%;border-collapse:collapse;border:1px solid #cbd5e1;">${rowsHtml}</table></div>`;
    };

    const bodyEl = Array.from(xml.getElementsByTagName('*')).find((el) => el.localName === 'body');
    if (!bodyEl) {
        return '<p style="color:#64748b;">Document body is empty.</p>';
    }

    const parts: string[] = [];
    for (const child of Array.from(bodyEl.children)) {
        if (child.localName === 'p') {
            parts.push(renderParagraph(child));
        } else if (child.localName === 'tbl') {
            parts.push(renderTable(child));
        }
    }

    return parts.join('') || '<p style="color:#64748b;">No readable text content found in document.</p>';
}

/* ── CLIENT-SIDE XLSX WORKBOOK PARSER (VIA JSZIP) ── */
async function parseXlsxToSheets(buffer: ArrayBuffer): Promise<ParsedSheet[]> {
    const zip = await JSZip.loadAsync(buffer);
    const workbookFile = zip.file('xl/workbook.xml');
    if (!workbookFile) {
        throw new Error('Legacy binary .xls format cannot be previewed inline. Please download the file to open it in Excel.');
    }

    const parser = new DOMParser();

    // 1. Parse Shared Strings
    const sharedStrings: string[] = [];
    const ssFile = zip.file('xl/sharedStrings.xml');
    if (ssFile) {
        const ssXml = parser.parseFromString(await ssFile.async('string'), 'application/xml');
        const siNodes = Array.from(ssXml.getElementsByTagName('*')).filter((el) => el.localName === 'si');
        for (const si of siNodes) {
            const tNodes = Array.from(si.getElementsByTagName('*')).filter((el) => el.localName === 't');
            sharedStrings.push(tNodes.map((t) => t.textContent || '').join(''));
        }
    }

    // 2. Map Relationship IDs -> Sheet XML paths
    const relMap: Record<string, string> = {};
    const relsFile = zip.file('xl/_rels/workbook.xml.rels');
    if (relsFile) {
        const relsXml = parser.parseFromString(await relsFile.async('string'), 'application/xml');
        const relNodes = Array.from(relsXml.getElementsByTagName('*')).filter((el) => el.localName === 'Relationship');
        for (const rel of relNodes) {
            const id = rel.getAttribute('Id') || '';
            let target = rel.getAttribute('Target') || '';
            if (target.startsWith('/')) target = target.slice(1);
            if (!target.startsWith('xl/')) target = `xl/${target}`;
            if (id) relMap[id] = target;
        }
    }

    // 3. Resolve ordered sheets from workbook.xml
    const wbXml = parser.parseFromString(await workbookFile.async('string'), 'application/xml');
    const sheetNodes = Array.from(wbXml.getElementsByTagName('*')).filter((el) => el.localName === 'sheet');

    const sheetEntries: Array<{ name: string; path: string }> = [];
    sheetNodes.forEach((sNode, idx) => {
        const name = sNode.getAttribute('name') || `Sheet ${idx + 1}`;
        const rId = sNode.getAttribute('r:id') || sNode.getAttribute('id') || '';
        const resolvedPath = (rId && relMap[rId]) || `xl/worksheets/sheet${idx + 1}.xml`;
        sheetEntries.push({ name, path: resolvedPath });
    });

    const parsedSheets: ParsedSheet[] = [];

    for (const entry of sheetEntries) {
        const wsFile = zip.file(entry.path);
        if (!wsFile) continue;

        const wsXml = parser.parseFromString(await wsFile.async('string'), 'application/xml');
        const rowNodes = Array.from(wsXml.getElementsByTagName('*')).filter((el) => el.localName === 'row');

        const matrix: string[][] = [];
        let maxCols = 0;

        for (const rowEl of rowNodes.slice(0, 350)) {
            const cells = Array.from(rowEl.children).filter((c) => c.localName === 'c');
            const rowArr: string[] = [];

            for (const cEl of cells) {
                const ref = cEl.getAttribute('r') || '';
                const colMatch = ref.match(/^[A-Z]+/i);
                const colIdx = colMatch ? colLettersToIndex(colMatch[0].toUpperCase()) : rowArr.length;
                const cellType = cEl.getAttribute('t');

                const vNode = Array.from(cEl.children).find((c) => c.localName === 'v');
                const vRaw = vNode?.textContent ?? '';

                let cellVal = '';
                if (cellType === 's') {
                    cellVal = sharedStrings[Number(vRaw)] ?? '';
                } else if (cellType === 'inlineStr') {
                    const tNodes = Array.from(cEl.getElementsByTagName('*')).filter((el) => el.localName === 't');
                    cellVal = tNodes.map((t) => t.textContent || '').join('');
                } else if (cellType === 'b') {
                    cellVal = vRaw === '1' ? 'TRUE' : 'FALSE';
                } else {
                    cellVal = vRaw;
                }

                rowArr[colIdx] = cellVal;
                if (colIdx + 1 > maxCols) maxCols = colIdx + 1;
            }

            matrix.push(rowArr);
        }

        // Normalize row lengths so empty trailing cells render grid borders cleanly
        const normalized = matrix.map((r) => {
            const out = new Array(Math.max(maxCols, 1)).fill('');
            for (let i = 0; i < r.length; i++) {
                out[i] = r[i] ?? '';
            }
            return out;
        });

        parsedSheets.push({ name: entry.name, rows: normalized });
    }

    return parsedSheets;
}

/* ── CLIENT-SIDE PPTX SLIDES PARSER (VIA JSZIP) ── */
async function parsePptxToSlides(buffer: ArrayBuffer): Promise<Array<{ title: string; paragraphs: string[] }>> {
    const zip = await JSZip.loadAsync(buffer);
    const slidePaths = Object.keys(zip.files)
        .filter((p) => /^ppt\/slides\/slide\d+\.xml$/i.test(p))
        .sort((a, b) => {
            const nA = Number(a.match(/\d+/)?.[0] || 0);
            const nB = Number(b.match(/\d+/)?.[0] || 0);
            return nA - nB;
        });

    if (slidePaths.length === 0) {
        throw new Error('Legacy .ppt format cannot be previewed inline. Please download the file.');
    }

    const parser = new DOMParser();
    const slides: Array<{ title: string; paragraphs: string[] }> = [];

    for (let i = 0; i < slidePaths.length; i++) {
        const file = zip.file(slidePaths[i]);
        if (!file) continue;
        const xml = parser.parseFromString(await file.async('string'), 'application/xml');
        const pNodes = Array.from(xml.getElementsByTagName('*')).filter((el) => el.localName === 'p');
        const lines = pNodes
            .map((p) =>
                Array.from(p.getElementsByTagName('*'))
                    .filter((el) => el.localName === 't')
                    .map((t) => t.textContent || '')
                    .join('')
                    .trim()
            )
            .filter(Boolean);

        slides.push({
            title: lines[0] || `Slide ${i + 1}`,
            paragraphs: lines.slice(1),
        });
    }

    return slides;
}

export const DocumentPreviewModal: React.FC<DocumentPreviewModalProps> = ({
    documents,
    initialIndex = 0,
    onClose,
    portalTarget,
    isProctored = false,
}) => {
    const [currentIndex, setCurrentIndex] = useState(initialIndex);

    // PDF Blob URL state
    const [pdfBlobUrl, setPdfBlobUrl] = useState<string | null>(null);

    // Parsed Office / Text states
    const [docxHtml, setDocxHtml] = useState<string | null>(null);
    const [sheets, setSheets] = useState<ParsedSheet[]>([]);
    const [activeSheetIdx, setActiveSheetIdx] = useState(0);
    const [slides, setSlides] = useState<Array<{ title: string; paragraphs: string[] }>>([]);
    const [textContent, setTextContent] = useState<string | null>(null);

    const [loadingDoc, setLoadingDoc] = useState(false);
    const [docError, setDocError] = useState<string | null>(null);

    const activeDoc = documents[currentIndex] || documents[0];
    const hasMultiple = documents.length > 1;
    const ext = activeDoc ? getFileExtension(activeDoc) : '';

    const isPdf = ext === 'pdf';
    const isDocx = ext === 'docx' || ext === 'doc';
    const isXlsx = ext === 'xlsx' || ext === 'xls';
    const isPptx = ext === 'pptx' || ext === 'ppt';
    const isCsv = ext === 'csv';
    const isTextLike = ['txt', 'md', 'json', 'log', 'xml', 'sql', 'py', 'js', 'ts', 'html', 'css'].includes(ext);
    const isImage = ['png', 'jpg', 'jpeg', 'gif', 'webp', 'svg'].includes(ext);

    const goPrev = useCallback(() => {
        setCurrentIndex((i) => (i - 1 + documents.length) % documents.length);
    }, [documents.length]);

    const goNext = useCallback(() => {
        setCurrentIndex((i) => (i + 1) % documents.length);
    }, [documents.length]);

    useEffect(() => {
        const onKeyDown = (e: KeyboardEvent) => {
            if (e.key === 'Escape') {
                e.stopPropagation();
                onClose();
            } else if (hasMultiple && e.key === 'ArrowLeft') {
                goPrev();
            } else if (hasMultiple && e.key === 'ArrowRight') {
                goNext();
            }
        };
        window.addEventListener('keydown', onKeyDown, true);
        return () => window.removeEventListener('keydown', onKeyDown, true);
    }, [hasMultiple, goPrev, goNext, onClose]);

    // Fetch and parse active document locally in the browser
    useEffect(() => {
        if (!activeDoc || isImage) {
            setLoadingDoc(false);
            setDocError(null);
            return;
        }

        let cancelled = false;
        let objectUrl: string | null = null;

        setLoadingDoc(true);
        setDocError(null);
        setPdfBlobUrl(null);
        setDocxHtml(null);
        setSheets([]);
        setActiveSheetIdx(0);
        setSlides([]);
        setTextContent(null);

        const loadDocument = async () => {
            try {
                if (isPdf) {
                    const res = await fetch(activeDoc.url);
                    if (!res.ok) throw new Error(`Failed to fetch PDF (HTTP ${res.status})`);
                    const buffer = await res.arrayBuffer();
                    if (cancelled) return;
                    const blob = new Blob([buffer], { type: 'application/pdf' });
                    objectUrl = URL.createObjectURL(blob);
                    setPdfBlobUrl(objectUrl);
                } else if (isDocx) {
                    const res = await fetch(activeDoc.url);
                    if (!res.ok) throw new Error(`Failed to fetch document (HTTP ${res.status})`);
                    const buffer = await res.arrayBuffer();
                    const html = await parseDocxToHtml(buffer);
                    if (!cancelled) setDocxHtml(html);
                } else if (isXlsx) {
                    const res = await fetch(activeDoc.url);
                    if (!res.ok) throw new Error(`Failed to fetch spreadsheet (HTTP ${res.status})`);
                    const buffer = await res.arrayBuffer();
                    const parsedSheets = await parseXlsxToSheets(buffer);
                    if (!cancelled) {
                        setSheets(parsedSheets);
                        setActiveSheetIdx(0);
                    }
                } else if (isPptx) {
                    const res = await fetch(activeDoc.url);
                    if (!res.ok) throw new Error(`Failed to fetch presentation (HTTP ${res.status})`);
                    const buffer = await res.arrayBuffer();
                    const parsedSlides = await parsePptxToSlides(buffer);
                    if (!cancelled) setSlides(parsedSlides);
                } else if (isCsv || isTextLike) {
                    const res = await fetch(activeDoc.url);
                    if (!res.ok) throw new Error(`Failed to fetch file (HTTP ${res.status})`);
                    const txt = await res.text();
                    if (!cancelled) setTextContent(txt);
                }
            } catch (err: any) {
                console.error('[DocumentPreviewModal] Preview failed:', err);
                if (!cancelled) {
                    setDocError(err?.message || 'Could not render inline preview. Use Download to open locally.');
                }
            } finally {
                if (!cancelled) setLoadingDoc(false);
            }
        };

        loadDocument();

        return () => {
            cancelled = true;
            if (objectUrl) {
                URL.revokeObjectURL(objectUrl);
            }
        };
    }, [activeDoc, isPdf, isDocx, isXlsx, isPptx, isCsv, isTextLike, isImage]);

    if (!activeDoc) return null;

    const targetContainer =
        portalTarget ||
        document.getElementById('proctor-portal-root') ||
        (document.fullscreenElement as HTMLElement) ||
        document.body;

    const activeSheet = sheets[activeSheetIdx];

    return createPortal(
        <div
            onClick={onClose}
            style={{
                position: 'fixed',
                inset: 0,
                zIndex: 9999999,
                background: 'rgba(5, 22, 29, 0.88)',
                backdropFilter: 'blur(6px)',
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'center',
                padding: '16px',
                pointerEvents: 'auto',
            }}
        >
            <div
                onClick={(e) => e.stopPropagation()}
                style={{
                    width: '100%',
                    maxWidth: '1160px',
                    height: '88vh',
                    background: '#0f172a',
                    border: '1px solid rgba(148, 163, 184, 0.28)',
                    borderTop: '4px solid #94c73d',
                    borderRadius: '8px',
                    display: 'flex',
                    flexDirection: 'column',
                    overflow: 'hidden',
                    boxShadow: '0 25px 60px rgba(0, 0, 0, 0.65)',
                }}
            >
                {/* ── HEADER BAR ── */}
                <div
                    style={{
                        display: 'flex',
                        alignItems: 'center',
                        justifyContent: 'space-between',
                        gap: '12px',
                        padding: '12px 16px',
                        background: '#073f4e',
                        borderBottom: '1px solid rgba(255, 255, 255, 0.14)',
                        flexWrap: 'wrap',
                    }}
                >
                    <div style={{ display: 'flex', alignItems: 'center', gap: '10px', minWidth: 0, flex: 1 }}>
                        <span
                            style={{
                                display: 'inline-flex',
                                alignItems: 'center',
                                gap: '4px',
                                padding: '3px 8px',
                                borderRadius: '4px',
                                background: 'rgba(148, 199, 61, 0.18)',
                                border: '1px solid rgba(148, 199, 61, 0.45)',
                                color: '#94c73d',
                                fontSize: '0.7rem',
                                fontWeight: 800,
                                textTransform: 'uppercase',
                                letterSpacing: '0.06em',
                                flexShrink: 0,
                            }}
                        >
                            <FileText size={12} /> {ext || 'DOC'}
                        </span>

                        <strong
                            title={activeDoc.name}
                            style={{
                                color: '#ffffff',
                                fontSize: '0.92rem',
                                overflow: 'hidden',
                                textOverflow: 'ellipsis',
                                whiteSpace: 'nowrap',
                            }}
                        >
                            {activeDoc.name}
                        </strong>

                        {hasMultiple && (
                            <span
                                style={{
                                    padding: '2px 9px',
                                    borderRadius: '999px',
                                    background: 'rgba(255, 255, 255, 0.12)',
                                    color: '#e2e8f0',
                                    fontSize: '0.72rem',
                                    fontWeight: 700,
                                    flexShrink: 0,
                                }}
                            >
                                {currentIndex + 1} / {documents.length}
                            </span>
                        )}
                    </div>

                    <div style={{ display: 'flex', alignItems: 'center', gap: '8px', flexWrap: 'wrap' }}>
                        {hasMultiple && (
                            <div style={{ display: 'inline-flex', alignItems: 'center', gap: '4px', marginRight: '4px' }}>
                                <button
                                    type="button"
                                    onClick={goPrev}
                                    title="Previous document (←)"
                                    style={{
                                        display: 'inline-flex',
                                        alignItems: 'center',
                                        justifyContent: 'center',
                                        width: '30px',
                                        height: '30px',
                                        borderRadius: '5px',
                                        background: 'rgba(255, 255, 255, 0.1)',
                                        border: '1px solid rgba(255, 255, 255, 0.22)',
                                        color: '#ffffff',
                                        cursor: 'pointer',
                                    }}
                                >
                                    <ChevronLeft size={16} />
                                </button>
                                <button
                                    type="button"
                                    onClick={goNext}
                                    title="Next document (→)"
                                    style={{
                                        display: 'inline-flex',
                                        alignItems: 'center',
                                        justifyContent: 'center',
                                        width: '30px',
                                        height: '30px',
                                        borderRadius: '5px',
                                        background: 'rgba(255, 255, 255, 0.1)',
                                        border: '1px solid rgba(255, 255, 255, 0.22)',
                                        color: '#ffffff',
                                        cursor: 'pointer',
                                    }}
                                >
                                    <ChevronRight size={16} />
                                </button>
                            </div>
                        )}

                        <a
                            href={activeDoc.url}
                            download={activeDoc.name}
                            style={{
                                display: 'inline-flex',
                                alignItems: 'center',
                                gap: '6px',
                                height: '30px',
                                padding: '0 12px',
                                borderRadius: '5px',
                                background: '#94c73d',
                                color: '#052e3a',
                                fontSize: '0.76rem',
                                fontWeight: 700,
                                textDecoration: 'none',
                            }}
                        >
                            <Download size={13} /> Download
                        </a>

                        {!isProctored && (
                            <a
                                href={activeDoc.url}
                                target="_blank"
                                rel="noopener noreferrer"
                                style={{
                                    display: 'inline-flex',
                                    alignItems: 'center',
                                    gap: '5px',
                                    height: '30px',
                                    padding: '0 10px',
                                    borderRadius: '5px',
                                    background: 'rgba(255, 255, 255, 0.1)',
                                    border: '1px solid rgba(255, 255, 255, 0.22)',
                                    color: '#ffffff',
                                    fontSize: '0.74rem',
                                    fontWeight: 600,
                                    textDecoration: 'none',
                                }}
                                title="Open in browser tab"
                            >
                                <ExternalLink size={12} /> New Tab
                            </a>
                        )}

                        <button
                            type="button"
                            onClick={onClose}
                            aria-label="Close document viewer"
                            style={{
                                display: 'inline-flex',
                                alignItems: 'center',
                                justifyContent: 'center',
                                width: '30px',
                                height: '30px',
                                borderRadius: '5px',
                                background: 'rgba(239, 68, 68, 0.85)',
                                border: 'none',
                                color: '#ffffff',
                                cursor: 'pointer',
                            }}
                        >
                            <X size={16} />
                        </button>
                    </div>
                </div>

                {/* ── VIEWPORT BODY ── */}
                <div style={{ flex: 1, minHeight: 0, background: '#1e293b', position: 'relative', overflow: 'hidden', display: 'flex', flexDirection: 'column' }}>
                    {loadingDoc && (
                        <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'center', justifyContent: 'center', height: '100%', gap: '10px', color: '#e2e8f0' }}>
                            <Loader2 size={26} className="animate-spin" color="#94c73d" />
                            <span style={{ fontSize: '0.85rem' }}>Rendering document inline…</span>
                        </div>
                    )}

                    {!loadingDoc && docError && (
                        <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'center', justifyContent: 'center', height: '100%', gap: '12px', color: '#f8fafc', padding: '24px', textAlign: 'center' }}>
                            <AlertCircle size={36} color="#f87171" />
                            <strong style={{ fontSize: '0.98rem' }}>{activeDoc.name}</strong>
                            <p style={{ margin: 0, fontSize: '0.85rem', color: '#cbd5e1', maxWidth: '460px' }}>{docError}</p>
                            <a
                                href={activeDoc.url}
                                download={activeDoc.name}
                                style={{
                                    display: 'inline-flex',
                                    alignItems: 'center',
                                    gap: '7px',
                                    padding: '10px 18px',
                                    borderRadius: '6px',
                                    background: '#94c73d',
                                    color: '#052e3a',
                                    fontWeight: 700,
                                    fontSize: '0.85rem',
                                    textDecoration: 'none',
                                }}
                            >
                                <Download size={15} /> Download File
                            </a>
                        </div>
                    )}

                    {!loadingDoc && !docError && isPdf && pdfBlobUrl && (
                        <iframe
                            key={pdfBlobUrl}
                            src={`${pdfBlobUrl}#toolbar=1&navpanes=0`}
                            title={activeDoc.name}
                            style={{ width: '100%', height: '100%', border: 'none', background: '#525659' }}
                        />
                    )}

                    {/* ── NATIVE WORD (.DOCX) PAPER VIEWER ── */}
                    {!loadingDoc && !docError && isDocx && docxHtml && (
                        <div style={{ flex: 1, overflow: 'auto', background: '#e2e8f0', padding: '24px 16px' }}>
                            <div
                                style={{
                                    maxWidth: '820px',
                                    margin: '0 auto',
                                    background: '#ffffff',
                                    padding: '36px 44px',
                                    borderRadius: '6px',
                                    boxShadow: '0 4px 20px rgba(15, 23, 42, 0.12)',
                                    fontFamily: 'system-ui, -apple-system, sans-serif',
                                    fontSize: '0.95rem',
                                }}
                                dangerouslySetInnerHTML={{ __html: docxHtml }}
                            />
                        </div>
                    )}

                    {/* ── NATIVE EXCEL (.XLSX) MULTI-SHEET GRID VIEWER ── */}
                    {!loadingDoc && !docError && isXlsx && sheets.length > 0 && (
                        <div style={{ flex: 1, display: 'flex', flexDirection: 'column', minHeight: 0, background: '#ffffff' }}>
                            {sheets.length > 1 && (
                                <div style={{ display: 'flex', alignItems: 'center', gap: '6px', padding: '8px 14px', background: '#f1f5f9', borderBottom: '1px solid #cbd5e1', overflowX: 'auto' }}>
                                    <TableIcon size={14} color="#073f4e" style={{ flexShrink: 0 }} />
                                    {sheets.map((sh, sIdx) => (
                                        <button
                                            key={`${sh.name}_${sIdx}`}
                                            type="button"
                                            onClick={() => setActiveSheetIdx(sIdx)}
                                            style={{
                                                padding: '5px 12px',
                                                borderRadius: '5px',
                                                border: sIdx === activeSheetIdx ? '1px solid #073f4e' : '1px solid #cbd5e1',
                                                background: sIdx === activeSheetIdx ? '#073f4e' : '#ffffff',
                                                color: sIdx === activeSheetIdx ? '#94c73d' : '#334155',
                                                fontSize: '0.76rem',
                                                fontWeight: 700,
                                                cursor: 'pointer',
                                                whiteSpace: 'nowrap',
                                            }}
                                        >
                                            {sh.name}
                                        </button>
                                    ))}
                                </div>
                            )}

                            <div style={{ flex: 1, overflow: 'auto', padding: '16px' }}>
                                {activeSheet && activeSheet.rows.length > 0 ? (
                                    <div style={{ overflowX: 'auto', border: '1px solid #cbd5e1', borderRadius: '6px' }}>
                                        <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: '0.82rem', color: '#0f172a' }}>
                                            <tbody>
                                                {activeSheet.rows.map((row, rIdx) => (
                                                    <tr
                                                        key={rIdx}
                                                        style={{
                                                            background: rIdx === 0 ? '#073f4e' : rIdx % 2 === 0 ? '#f8fafc' : '#ffffff',
                                                            color: rIdx === 0 ? '#ffffff' : '#0f172a',
                                                            fontWeight: rIdx === 0 ? 700 : 400,
                                                            borderBottom: '1px solid #e2e8f0',
                                                        }}
                                                    >
                                                        <td
                                                            style={{
                                                                padding: '7px 10px',
                                                                borderRight: '1px solid #cbd5e1',
                                                                background: rIdx === 0 ? '#052e3a' : '#f1f5f9',
                                                                color: rIdx === 0 ? '#94c73d' : '#64748b',
                                                                fontWeight: 700,
                                                                fontSize: '0.72rem',
                                                                textAlign: 'center',
                                                                width: '40px',
                                                            }}
                                                        >
                                                            {rIdx + 1}
                                                        </td>
                                                        {row.map((cell, cIdx) => (
                                                            <td key={cIdx} style={{ padding: '7px 12px', borderRight: '1px solid #e2e8f0', whiteSpace: 'nowrap' }}>
                                                                {cell}
                                                            </td>
                                                        ))}
                                                    </tr>
                                                ))}
                                            </tbody>
                                        </table>
                                    </div>
                                ) : (
                                    <p style={{ color: '#64748b', fontStyle: 'italic' }}>This worksheet is empty.</p>
                                )}
                            </div>
                        </div>
                    )}

                    {/* ── NATIVE POWERPOINT (.PPTX) SLIDE DECK VIEWER ── */}
                    {!loadingDoc && !docError && isPptx && slides.length > 0 && (
                        <div style={{ flex: 1, overflow: 'auto', background: '#e2e8f0', padding: '24px 16px', display: 'flex', flexDirection: 'column', gap: '16px' }}>
                            {slides.map((slide, sIdx) => (
                                <div
                                    key={sIdx}
                                    style={{
                                        maxWidth: '820px',
                                        width: '100%',
                                        margin: '0 auto',
                                        background: '#ffffff',
                                        borderRadius: '8px',
                                        borderTop: '4px solid #073f4e',
                                        padding: '24px 28px',
                                        boxShadow: '0 3px 12px rgba(15, 23, 42, 0.1)',
                                    }}
                                >
                                    <div style={{ fontSize: '0.7rem', fontWeight: 700, color: '#64748b', textTransform: 'uppercase', letterSpacing: '0.06em', marginBottom: '6px' }}>
                                        Slide {sIdx + 1} of {slides.length}
                                    </div>
                                    <h3 style={{ margin: '0 0 12px 0', color: '#073f4e', fontSize: '1.12rem' }}>{slide.title}</h3>
                                    {slide.paragraphs.map((p, pIdx) => (
                                        <p key={pIdx} style={{ margin: '6px 0', color: '#334155', fontSize: '0.9rem', lineHeight: 1.5 }}>
                                            • {p}
                                        </p>
                                    ))}
                                </div>
                            ))}
                        </div>
                    )}

                    {isImage && (
                        <div style={{ width: '100%', height: '100%', display: 'flex', alignItems: 'center', justifyContent: 'center', padding: '20px', overflow: 'auto' }}>
                            <img
                                src={activeDoc.url}
                                alt={activeDoc.name}
                                crossOrigin="anonymous"
                                style={{ maxWidth: '100%', maxHeight: '100%', objectFit: 'contain', borderRadius: '6px' }}
                            />
                        </div>
                    )}

                    {!loadingDoc && !docError && (isCsv || isTextLike) && textContent !== null && (
                        <div style={{ width: '100%', height: '100%', overflow: 'auto', background: '#ffffff', padding: '20px' }}>
                            {isCsv ? (
                                <div style={{ overflowX: 'auto', border: '1px solid #cbd5e1', borderRadius: '6px' }}>
                                    <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: '0.82rem', color: '#0f172a' }}>
                                        <tbody>
                                            {parseCsvRows(textContent).map((row, rIdx) => (
                                                <tr
                                                    key={rIdx}
                                                    style={{
                                                        background: rIdx === 0 ? '#073f4e' : rIdx % 2 === 0 ? '#f8fafc' : '#ffffff',
                                                        color: rIdx === 0 ? '#ffffff' : '#0f172a',
                                                        fontWeight: rIdx === 0 ? 700 : 400,
                                                        borderBottom: '1px solid #e2e8f0',
                                                    }}
                                                >
                                                    {row.map((cell, cIdx) => (
                                                        <td key={cIdx} style={{ padding: '8px 12px', borderRight: '1px solid #e2e8f0', whiteSpace: 'nowrap' }}>
                                                            {cell}
                                                        </td>
                                                    ))}
                                                </tr>
                                            ))}
                                        </tbody>
                                    </table>
                                </div>
                            ) : (
                                <pre style={{ margin: 0, fontFamily: 'monospace', fontSize: '0.84rem', lineHeight: 1.55, color: '#0f172a', whiteSpace: 'pre-wrap', wordBreak: 'break-word' }}>
                                    {textContent}
                                </pre>
                            )}
                        </div>
                    )}

                    {!loadingDoc && !docError && !isPdf && !isDocx && !isXlsx && !isPptx && !isImage && !isCsv && !isTextLike && (
                        <div style={{ width: '100%', height: '100%', display: 'flex', flexDirection: 'column', alignItems: 'center', justifyContent: 'center', gap: '14px', color: '#e2e8f0', padding: '24px', textAlign: 'center' }}>
                            <FileText size={44} color="#94c73d" />
                            <strong style={{ fontSize: '1rem' }}>{activeDoc.name}</strong>
                            <p style={{ margin: 0, fontSize: '0.85rem', color: '#94a3b8', maxWidth: '420px' }}>
                                Inline preview is not available for <strong>.{ext || 'archive'}</strong> files. Download the file directly to open it on your device.
                            </p>
                            <a
                                href={activeDoc.url}
                                download={activeDoc.name}
                                style={{
                                    display: 'inline-flex',
                                    alignItems: 'center',
                                    gap: '7px',
                                    padding: '10px 18px',
                                    borderRadius: '6px',
                                    background: '#94c73d',
                                    color: '#052e3a',
                                    fontWeight: 700,
                                    fontSize: '0.85rem',
                                    textDecoration: 'none',
                                }}
                            >
                                <Download size={15} /> Download File
                            </a>
                        </div>
                    )}
                </div>

                {/* ── FOOTER BAR ── */}
                <div
                    style={{
                        display: 'flex',
                        alignItems: 'center',
                        justifyContent: 'space-between',
                        gap: '10px',
                        padding: '8px 16px',
                        background: '#0b1523',
                        borderTop: '1px solid rgba(148, 163, 184, 0.16)',
                        fontSize: '0.74rem',
                        color: '#94a3b8',
                    }}
                >
                    <span>
                        {isProctored
                            ? 'Proctoring Safe Mode: Viewing inline keeps your fullscreen session uninterrupted.'
                            : 'Use Download to save a local copy.'}
                    </span>
                    {hasMultiple && <span>Use ← / → keys to switch documents • Esc to close</span>}
                </div>

            </div>
        </div>,
        targetContainer
    );
};

export default DocumentPreviewModal;
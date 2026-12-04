// src/pages/FacilitatorDashboard/SubmissionReview/SubmissionReview/SecamRubricEvaluator.tsx

import React, { useState, useEffect, useMemo, useRef } from 'react';
import { createPortal } from 'react-dom';
import {
    Sparkles, ChevronDown, ChevronUp, Sliders, Loader2, HelpCircle,
    Maximize2, Move, PanelRight, FolderKanban, CheckCheck
} from 'lucide-react';
import { getFunctions, httpsCallable } from 'firebase/functions';
import { getStorage, ref as fbStorageRef, getBytes } from 'firebase/storage';
import type { CompetencyStatus } from './SubmissionReviewBlocks';
import { DEFAULT_SECAM_CONFIG } from '../../../SettingsPage/SettingsPage';
import { useStore } from '../../../../store/useStore';
import { scoreScope, rollupScopes, detectScopes, type ProjectScope } from './secamScoring';

export type SecamLevel = 1 | 2 | 3 | 4;
export type SecamLayoutMode = 'docked' | 'floating';

export interface SecamCompetencyEvaluation {
    enabled: boolean;
    level: SecamLevel | null;
    subRatings: Record<string, SecamLevel>;
    comment: string;
    aiSuggestedLevel?: SecamLevel | null;
    aiEvidenceSummary?: string;
}

export interface SecamProjectScopeEvaluation {
    presetId?: string;
    evaluations: Record<string, SecamCompetencyEvaluation>;
    defenceNotes: string;
    tailoredDefenceQuestions: string[];
    normalizedPercentage: number;
    activeWeightTotal: number;
    recommendedCompetency: CompetencyStatus;
    aiEvaluatedAt?: string;
    aiSummary?: string;
    /** True when every enabled competency has a rating. */
    isComplete?: boolean;
    ratedCount?: number;
    enabledCount?: number;
}

export interface SecamEvaluationPayload extends SecamProjectScopeEvaluation {
    /** Per-project / per-section evaluations keyed by scopeId */
    evaluationsByScope?: Record<string, SecamProjectScopeEvaluation>;
    activeScopeId?: string;
}

interface SecamRubricEvaluatorProps {
    assessment: any;
    submission: any;
    value?: SecamEvaluationPayload | null;
    readOnly?: boolean;
    inkColor?: 'blue' | 'red' | 'green';
    roleLabel?: string;
    layoutMode?: SecamLayoutMode;
    onLayoutModeChange?: (mode: SecamLayoutMode) => void;
    onChange: (payload: SecamEvaluationPayload) => void;
    onToast?: {
        success: (msg: string) => void;
        error: (msg: string) => void;
        info?: (msg: string) => void;
    };
}

export const LEVEL_META: Record<SecamLevel, { short: string; label: string; badge: CompetencyStatus; bg: string; border: string; text: string }> = {
    1: { short: 'L1', label: 'Not Yet Competent', badge: 'NYC', bg: '#fee2e2', border: '#ef4444', text: '#991b1b' },
    2: { short: 'L2', label: 'Developing', badge: 'DEV', bg: '#fef3c7', border: '#d97706', text: '#b45309' },
    3: { short: 'L3', label: 'Competent', badge: 'C', bg: '#e0f2fe', border: '#0284c7', text: '#0369a1' },
    4: { short: 'L4', label: 'Highly Competent', badge: 'HC', bg: '#dcfce7', border: '#16a34a', text: '#15803d' },
};

// ─── SHARED CONFIG HOOK (merges saved settings over defaults) ───────────────
export const useSecamConfig = (): any => {
    const { settings, fetchSettings } = useStore();

    useEffect(() => {
        if (!settings && fetchSettings) {
            fetchSettings();
        }
    }, [settings, fetchSettings]);

    return useMemo(() => {
        const saved = (settings as any)?.secamConfig;
        if (!saved) return DEFAULT_SECAM_CONFIG;
        return {
            ...DEFAULT_SECAM_CONFIG,
            ...saved,
            levelScoreMap: { ...DEFAULT_SECAM_CONFIG.levelScoreMap, ...(saved.levelScoreMap || {}) },
            competencies: Array.isArray(saved.competencies) && saved.competencies.length > 0
                ? saved.competencies
                : DEFAULT_SECAM_CONFIG.competencies,
            presets: Array.isArray(saved.presets) && saved.presets.length > 0
                ? saved.presets
                : DEFAULT_SECAM_CONFIG.presets,
        };
    }, [settings]);
};

// ─── TEXTAREA THAT COMMITS UPSTREAM ONLY AFTER A SHORT PAUSE / BLUR ─────────
// Keeps typing local so the whole review page doesn't re-render on every keystroke.
type CommitTextareaProps = Omit<React.TextareaHTMLAttributes<HTMLTextAreaElement>, 'value' | 'onChange'> & {
    value: string;
    onCommit: (v: string) => void;
    delay?: number;
};

const CommitTextarea: React.FC<CommitTextareaProps> = ({ value, onCommit, delay = 400, ...rest }) => {
    const [local, setLocal] = useState(value);
    const ref = useRef<HTMLTextAreaElement>(null);
    const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
    const pending = useRef<string | null>(null);
    const commitRef = useRef(onCommit);
    commitRef.current = onCommit;

    // Accept upstream changes (AI run, scope switch, reload) only when the user isn't typing here.
    useEffect(() => {
        if (document.activeElement !== ref.current) setLocal(value);
    }, [value]);

    const flush = () => {
        if (timer.current) {
            clearTimeout(timer.current);
            timer.current = null;
        }
        if (pending.current !== null) {
            const v = pending.current;
            pending.current = null;
            commitRef.current(v);
        }
    };
    const flushRef = useRef(flush);
    flushRef.current = flush;

    // Flush any pending text on unmount (e.g. switching scope).
    useEffect(() => () => flushRef.current(), []);

    return (
        <textarea
            ref={ref}
            {...rest}
            value={local}
            onChange={(e) => {
                setLocal(e.target.value);
                pending.current = e.target.value;
                if (timer.current) clearTimeout(timer.current);
                timer.current = setTimeout(flush, delay);
            }}
            onBlur={flush}
        />
    );
};

export const SecamRubricEvaluator: React.FC<SecamRubricEvaluatorProps> = ({
    assessment,
    submission,
    value,
    readOnly = false,
    inkColor = 'red',
    roleLabel = 'Assessor SECAM Evaluation',
    layoutMode = 'docked',
    onLayoutModeChange,
    onChange,
    onToast,
}) => {
    const secamConfig = useSecamConfig();

    // ─── DETECT DISTINCT PROJECT / SECTION SCOPES IN ASSESSMENT ──────────────
    const detectedScopes: ProjectScope[] = useMemo(() => detectScopes(assessment), [assessment]);

    const isMultiProject = detectedScopes.length > 1;
    const [selectedScopeId, setSelectedScopeId] = useState<string>(
        () => value?.activeScopeId || detectedScopes[0]?.id || 'default_project'
    );

    useEffect(() => {
        if (detectedScopes.length > 0 && !detectedScopes.some((s) => s.id === selectedScopeId)) {
            setSelectedScopeId(detectedScopes[0].id);
        }
    }, [detectedScopes, selectedScopeId]);

    const activeScope = useMemo(
        () => detectedScopes.find((s) => s.id === selectedScopeId) || detectedScopes[0],
        [detectedScopes, selectedScopeId]
    );

    const [expandedCompId, setExpandedCompId] = useState<string | null>(null);
    const [showDefencePanel, setShowDefencePanel] = useState<boolean>(true);
    const [isAiRunning, setIsAiRunning] = useState<boolean>(false);

    // Floating Pop-Out Drag & Resize State (pointer events: mouse, pen and touch)
    const [floatPos, setFloatPos] = useState<{ x: number; y: number }>({ x: 40, y: 76 });
    const [floatSize, setFloatSize] = useState<{ width: number; height: number }>({ width: 520, height: 680 });
    const [isMinimized, setIsMinimized] = useState<boolean>(false);
    const dragOffsetRef = useRef<{ dx: number; dy: number } | null>(null);
    const resizeOriginRef = useRef<{ startX: number; startY: number; startW: number; startH: number } | null>(null);

    useEffect(() => {
        if (layoutMode === 'floating' && typeof window !== 'undefined') {
            setFloatPos((prev) => ({
                x: Math.max(16, Math.min(prev.x, window.innerWidth - Math.min(floatSize.width, window.innerWidth - 32))),
                y: Math.max(64, Math.min(prev.y, window.innerHeight - 160)),
            }));
        }
    }, [layoutMode]);

    useEffect(() => {
        if (layoutMode !== 'floating') return;

        const handlePointerMove = (e: PointerEvent) => {
            if (dragOffsetRef.current) {
                const { dx, dy } = dragOffsetRef.current;
                const maxX = Math.max(8, window.innerWidth - 260);
                const maxY = Math.max(56, window.innerHeight - 64);
                setFloatPos({
                    x: Math.max(8, Math.min(e.clientX - dx, maxX)),
                    y: Math.max(56, Math.min(e.clientY - dy, maxY)),
                });
            } else if (resizeOriginRef.current) {
                const { startX, startY, startW, startH } = resizeOriginRef.current;
                const nextW = Math.max(380, Math.min(startW + (e.clientX - startX), window.innerWidth - 24));
                const nextH = Math.max(340, Math.min(startH + (e.clientY - startY), window.innerHeight - 72));
                setFloatSize({ width: nextW, height: nextH });
            }
        };

        const handlePointerUp = () => {
            dragOffsetRef.current = null;
            resizeOriginRef.current = null;
            document.body.style.userSelect = '';
        };

        window.addEventListener('pointermove', handlePointerMove);
        window.addEventListener('pointerup', handlePointerUp);
        window.addEventListener('pointercancel', handlePointerUp);
        return () => {
            window.removeEventListener('pointermove', handlePointerMove);
            window.removeEventListener('pointerup', handlePointerUp);
            window.removeEventListener('pointercancel', handlePointerUp);
        };
    }, [layoutMode]);

    const startDragging = (e: React.PointerEvent) => {
        if (layoutMode !== 'floating') return;
        dragOffsetRef.current = {
            dx: e.clientX - floatPos.x,
            dy: e.clientY - floatPos.y,
        };
        document.body.style.userSelect = 'none';
    };

    const startResizing = (e: React.PointerEvent) => {
        e.stopPropagation();
        resizeOriginRef.current = {
            startX: e.clientX,
            startY: e.clientY,
            startW: floatSize.width,
            startH: floatSize.height,
        };
        document.body.style.userSelect = 'none';
    };

    const buildBlankScopeEvaluation = (seed?: Partial<SecamProjectScopeEvaluation>): SecamProjectScopeEvaluation => {
        const baseEvals: Record<string, SecamCompetencyEvaluation> = {};
        (secamConfig.competencies || []).forEach((comp: any) => {
            const existing = seed?.evaluations?.[comp.id];
            baseEvals[comp.id] = {
                enabled: existing?.enabled !== undefined ? existing.enabled : (comp.enabled !== false),
                level: existing?.level ?? null,
                subRatings: existing?.subRatings || {},
                comment: existing?.comment || '',
                aiSuggestedLevel: existing?.aiSuggestedLevel ?? null,
                aiEvidenceSummary: existing?.aiEvidenceSummary || '',
            };
        });

        return {
            presetId: seed?.presetId || '',
            evaluations: baseEvals,
            defenceNotes: seed?.defenceNotes || '',
            tailoredDefenceQuestions: seed?.tailoredDefenceQuestions || [],
            normalizedPercentage: seed?.normalizedPercentage ?? 0,
            activeWeightTotal: seed?.activeWeightTotal ?? 100,
            recommendedCompetency: seed?.recommendedCompetency ?? null,
            aiEvaluatedAt: seed?.aiEvaluatedAt,
            aiSummary: seed?.aiSummary,
        };
    };

    // Hydrate per-scope evaluations map (migrating legacy single-scope `value.evaluations` into Scope 1 automatically)
    const evaluationsByScope: Record<string, SecamProjectScopeEvaluation> = useMemo(() => {
        const map: Record<string, SecamProjectScopeEvaluation> = {};
        detectedScopes.forEach((sc, idx) => {
            const savedScope = value?.evaluationsByScope?.[sc.id];
            if (savedScope) {
                map[sc.id] = buildBlankScopeEvaluation(savedScope);
            } else if (idx === 0 && value?.evaluations) {
                map[sc.id] = buildBlankScopeEvaluation(value);
            } else {
                map[sc.id] = buildBlankScopeEvaluation();
            }
        });
        return map;
    }, [detectedScopes, value, secamConfig.competencies]);

    const currentScopeEval: SecamProjectScopeEvaluation = useMemo(
        () => evaluationsByScope[activeScope.id] || buildBlankScopeEvaluation(),
        [evaluationsByScope, activeScope.id]
    );

    // Always-fresh view of the evaluation map. Async work (AI run) and debounced
    // text commits read from here so they never overwrite newer edits or hit the wrong scope.
    const latestRef = useRef({ evaluationsByScope });
    latestRef.current = { evaluationsByScope };

    const getScopeEval = (scopeId: string = activeScope.id): SecamProjectScopeEvaluation =>
        latestRef.current.evaluationsByScope[scopeId] || buildBlankScopeEvaluation();

    const computeNormalizedScore = (evals: any, presetId?: string) => scoreScope(evals, presetId, secamConfig);
    const computeOverallRollup = (map: any) => rollupScopes(detectedScopes, map, secamConfig);

    const emitScopeChange = (nextPartial: Partial<SecamProjectScopeEvaluation>, scopeId: string = activeScope.id) => {
        if (readOnly) return;
        const map = latestRef.current.evaluationsByScope;
        const base = map[scopeId] || buildBlankScopeEvaluation();
        const evals = nextPartial.evaluations || base.evaluations;
        const presetId = nextPartial.presetId !== undefined ? nextPartial.presetId : base.presetId;
        const metrics = scoreScope(evals, presetId, secamConfig);

        const updated: SecamProjectScopeEvaluation = {
            ...base,
            ...nextPartial,
            evaluations: evals,
            presetId,
            ...metrics,
        };
        const nextMap = { ...map, [scopeId]: updated };
        latestRef.current = { evaluationsByScope: nextMap }; // survive rapid back-to-back emits
        const roll = rollupScopes(detectedScopes, nextMap, secamConfig);

        onChange({
            ...updated,
            normalizedPercentage: roll.overallPct,
            recommendedCompetency: roll.overallCompetency,
            isComplete: roll.isComplete,
            evaluationsByScope: nextMap,
            activeScopeId: scopeId,
        });
    };

    // Shared: set a competency to a level and cascade it to every active sub-criterion.
    const withLevel = (comp: any, ev: SecamCompetencyEvaluation, level: SecamLevel): SecamCompetencyEvaluation => {
        const subs: Record<string, SecamLevel> = {};
        (comp?.subCriteria || []).forEach((sc: any) => {
            if (sc.enabled !== false) subs[sc.id] = level;
        });
        return { ...ev, enabled: true, level, subRatings: subs };
    };

    const handleToggleCompetency = (compId: string, enabled: boolean) => {
        const evals = getScopeEval().evaluations;
        emitScopeChange({
            evaluations: { ...evals, [compId]: { ...evals[compId], enabled } },
        });
    };

    const handleSelectCompetencyLevel = (compId: string, level: SecamLevel) => {
        const comp = (secamConfig.competencies || []).find((c: any) => c.id === compId);
        const evals = getScopeEval().evaluations;
        emitScopeChange({
            evaluations: { ...evals, [compId]: withLevel(comp, evals[compId], level) },
        });
    };

    const handleSelectSubCriterionLevel = (compId: string, subId: string, level: SecamLevel) => {
        const comp = (secamConfig.competencies || []).find((c: any) => c.id === compId);
        const evals = getScopeEval().evaluations;
        const existing = evals[compId];
        const nextSubRatings = { ...(existing?.subRatings || {}), [subId]: level };

        // Derive the competency level from the sub-criteria rated so far.
        const activeSubs = (comp?.subCriteria || []).filter((sc: any) => sc.enabled !== false);
        const ratedSubs = activeSubs.filter((sc: any) => nextSubRatings[sc.id]);
        const totalWeight = ratedSubs.reduce((s: number, sc: any) => s + (Number(sc.weight) || 0), 0);
        const weightedLvl = totalWeight > 0
            ? ratedSubs.reduce((s: number, sc: any) => s + nextSubRatings[sc.id] * ((Number(sc.weight) || 0) / totalWeight), 0)
            : ratedSubs.reduce((s: number, sc: any) => s + nextSubRatings[sc.id], 0) / (ratedSubs.length || 1);
        const derivedLevel = (Math.min(4, Math.max(1, Math.round(weightedLvl))) || null) as SecamLevel | null;

        emitScopeChange({
            evaluations: {
                ...evals,
                [compId]: { ...existing, enabled: true, level: derivedLevel, subRatings: nextSubRatings },
            },
        });
    };

    const handleCommentChange = (compId: string, comment: string) => {
        const evals = getScopeEval().evaluations;
        emitScopeChange({
            evaluations: { ...evals, [compId]: { ...evals[compId], comment } },
        });
    };

    const handleApplyPreset = (presetId: string) => {
        const preset = (secamConfig.presets || []).find((p: any) => p.id === presetId);
        if (!preset) {
            emitScopeChange({ presetId: '' });
            return;
        }
        const enabledSet = new Set(preset.enabledCompetencyIds || []);
        const nextEvals: Record<string, SecamCompetencyEvaluation> = {};
        Object.entries(getScopeEval().evaluations).forEach(([compId, ev]) => {
            nextEvals[compId] = { ...ev, enabled: enabledSet.has(compId) };
        });
        emitScopeChange({ presetId, evaluations: nextEvals });
    };

    // Accept every outstanding AI suggestion on competencies the assessor hasn't rated yet.
    const handleAcceptAllAi = () => {
        const evals = { ...getScopeEval().evaluations };
        (secamConfig.competencies || []).forEach((c: any) => {
            const ev = evals[c.id];
            if (ev?.enabled && !ev.level && ev.aiSuggestedLevel) {
                evals[c.id] = withLevel(c, ev, ev.aiSuggestedLevel);
            }
        });
        emitScopeChange({ evaluations: evals });
    };

    // Collect ONLY artifacts belonging to the target project scope (preventing file overwrites)
    const collectScopedArtifacts = async (targetScope: ProjectScope) => {
        const answers = submission?.answers || {};
        const allowedBlockIds = new Set(targetScope.blockIds);
        const filesMap: Record<string, string> = {};
        const links: any[] = [];
        const textResponses: string[] = [];

        const storage = getStorage();

        const safeParse = (raw: any) => {
            if (typeof raw !== 'string') return raw || {};
            try {
                return JSON.parse(raw);
            } catch (e) {
                console.warn('Skipping unreadable code snapshot during AI audit:', e);
                return {};
            }
        };
        const mergeFiles = (parsed: any) => {
            Object.entries(parsed || {}).forEach(([fPath, fVal]: [string, any]) => {
                filesMap[fPath] = typeof fVal === 'string' ? fVal : (fVal?.code || '');
            });
        };

        for (const [blockId, ans] of Object.entries(answers)) {
            if (!ans) continue;
            // Match exact blockId or sub-keys like `${blockId}_ev_0`
            const belongsToScope = allowedBlockIds.has(blockId) ||
                Array.from(allowedBlockIds).some((id) => blockId.startsWith(`${id}_`));
            if (!belongsToScope) continue;

            if (typeof ans === 'string') {
                textResponses.push(`[${blockId}]: ${ans.replace(/<[^>]*>/g, ' ').trim()}`);
                continue;
            }
            if (typeof ans === 'object') {
                const obj = ans as any;
                if (obj.text) textResponses.push(`[${blockId}]: ${String(obj.text).replace(/<[^>]*>/g, ' ').trim()}`);
                if (obj.url) links.push({ label: blockId, url: obj.url });
                if (Array.isArray(obj.resourceLinks)) links.push(...obj.resourceLinks);
                if (Array.isArray(obj.codeData?.resourceLinks)) links.push(...obj.codeData.resourceLinks);

                const codePayload = obj.codeData || (obj.snapshot || obj.storagePath ? obj : null);
                if (codePayload?.snapshot) {
                    mergeFiles(safeParse(codePayload.snapshot));
                } else if (codePayload?.storagePath) {
                    try {
                        const bytes = await getBytes(fbStorageRef(storage, codePayload.storagePath));
                        mergeFiles(JSON.parse(new TextDecoder().decode(bytes)));
                    } catch (e) {
                        console.warn('Could not read storage snapshot for AI audit:', e);
                    }
                }
            }
        }

        return { filesMap, links, textResponses };
    };

    const handleRunAiPreAssessment = async () => {
        if (readOnly || isAiRunning) return;
        const targetScope = activeScope; // capture BEFORE any await so a scope switch mid-run can't redirect the result
        setIsAiRunning(true);
        try {
            const { filesMap, links, textResponses } = await collectScopedArtifacts(targetScope);
            const startEvals = getScopeEval(targetScope.id).evaluations;
            const activeCompetencies = (secamConfig.competencies || []).filter(
                (c: any) => startEvals[c.id]?.enabled !== false
            );

            let aiResult: any = null;

            try {
                const functions = getFunctions();
                const evaluateFn = httpsCallable(functions, 'evaluateSecamSubmission');
                const response = await evaluateFn({
                    submissionId: submission?.id,
                    assessmentId: assessment?.id,
                    assessmentTitle: `${assessment?.title || 'Project'} — ${targetScope.title}`,
                    competencies: activeCompetencies,
                    files: filesMap,
                    resourceLinks: links,
                    textResponses,
                });
                aiResult = response.data;
            } catch (cfErr) {
                console.warn('Cloud function evaluateSecamSubmission unavailable, using local static evidence audit:', cfErr);
            }

            // Re-read AFTER the awaits so edits made while the AI ran are preserved.
            const nextEvals = { ...getScopeEval(targetScope.id).evaluations };
            const fileNames = Object.keys(filesMap);
            const allCode = Object.values(filesMap).join('\n');
            const hasReadme = fileNames.some(f => f.toLowerCase().includes('readme'));
            const hasGitignore = fileNames.some(f => f.toLowerCase().includes('gitignore'));
            const hasTests = fileNames.some(f => /\.(test|spec)\.(ts|tsx|js|jsx)$/i.test(f));
            const hasExposedSecret = /(sk-[a-zA-Z0-9]{20,}|AIza[0-9A-Za-z\-_]{35}|AKIA[0-9A-Z]{16})/.test(allCode);
            const hasInputValidation = /(zod|yup|joi|required|pattern=|trim\(|validate)/i.test(allCode);
            const hasResponsiveCss = /(@media|grid-template-columns|flex-wrap|sm:|md:|lg:)/i.test(allCode);
            const hasGithubLink = links.some(l => String(l.url || '').toLowerCase().includes('github.com'));
            const hasLiveLink = links.some(l => l.category === 'live' || /^https?:\/\//i.test(String(l.url || '')));

            const generatedQuestions: string[] = [];

            activeCompetencies.forEach((comp: any) => {
                const existing = nextEvals[comp.id];
                if (!existing) return;
                const remoteComp = aiResult?.evaluations?.[comp.id];
                const remoteLevel = Number(remoteComp?.level);

                if (remoteComp && remoteLevel >= 1) {
                    const lvl = Math.min(4, Math.max(1, remoteLevel)) as SecamLevel;
                    // SUGGESTION ONLY: never write level or comment. The assessor accepts explicitly.
                    nextEvals[comp.id] = {
                        ...existing,
                        aiSuggestedLevel: lvl,
                        aiEvidenceSummary: remoteComp.evidenceSummary || '',
                    };
                } else {
                    let suggested: SecamLevel = fileNames.length > 0 || textResponses.length > 0 ? 3 : 1;
                    let note = '';

                    if (comp.id === 'git_docs') {
                        if (hasReadme && (hasGitignore || hasGithubLink)) {
                            suggested = 4;
                            note = `[${targetScope.title}] README and repository artefacts verified (${fileNames.length} files inspected).`;
                        } else if (hasReadme || hasGithubLink) {
                            suggested = 3;
                            note = `[${targetScope.title}] Repository link/files found; expand README setup documentation for Level 4.`;
                        } else {
                            suggested = 2;
                            note = `[${targetScope.title}] Missing README.md or GitHub repository link in this section's artefacts.`;
                        }
                    } else if (comp.id === 'security') {
                        if (hasExposedSecret) {
                            suggested = 1;
                            note = `[${targetScope.title}] WARNING: Potential hardcoded API key/secret detected in source files.`;
                        } else if (hasInputValidation) {
                            suggested = 3;
                            note = `[${targetScope.title}] No hardcoded secrets found and input validation patterns detected.`;
                        } else {
                            suggested = 2;
                            note = `[${targetScope.title}] No secrets exposed, but explicit input validation is minimal.`;
                        }
                    } else if (comp.id === 'testing_debugging') {
                        suggested = hasTests ? 4 : (fileNames.length > 0 ? 3 : 1);
                        note = hasTests
                            ? `[${targetScope.title}] Automated test suite detected alongside implementation files.`
                            : `[${targetScope.title}] No automated test files (*.test.* / *.spec.*) detected; verify manual testing during walkthrough.`;
                    } else if (comp.id === 'ui_ux') {
                        suggested = hasResponsiveCss ? 3 : (fileNames.length > 0 ? 2 : 1);
                        note = hasResponsiveCss
                            ? `[${targetScope.title}] Responsive layout rules detected (${hasLiveLink ? 'live preview link attached' : 'verify viewport scaling'}).`
                            : `[${targetScope.title}] Limited responsive breakpoint styling detected in stylesheet/components.`;
                    } else if (comp.id === 'technical_defence') {
                        note = `[${targetScope.title}] Conduct 15-minute live code walkthrough using the Appendix A questions below.`;
                    } else {
                        suggested = fileNames.length >= 3 ? 3 : (fileNames.length > 0 || textResponses.length > 0 ? 2 : 1);
                        note = `[${targetScope.title}] Inspected ${fileNames.length} source file(s), ${links.length} link(s), and ${textResponses.length} written response(s).`;
                    }

                    nextEvals[comp.id] = {
                        ...existing,
                        // Technical defence must be observed live, so it never gets an AI level.
                        aiSuggestedLevel: comp.id === 'technical_defence' ? null : suggested,
                        aiEvidenceSummary: note,
                    };
                }

                if (Array.isArray(comp.defenceQuestions) && comp.defenceQuestions.length > 0) {
                    generatedQuestions.push(`[${comp.code}] ${comp.defenceQuestions[0]}`);
                }
            });

            const finalQuestions = Array.isArray(aiResult?.tailoredDefenceQuestions) && aiResult.tailoredDefenceQuestions.length > 0
                ? aiResult.tailoredDefenceQuestions
                : generatedQuestions.slice(0, 6);

            emitScopeChange({
                evaluations: nextEvals,
                tailoredDefenceQuestions: finalQuestions,
                aiEvaluatedAt: new Date().toISOString(),
                aiSummary: aiResult?.summary
                    || `${aiResult ? '' : 'Static evidence scan (AI service unavailable): '}Audited "${targetScope.title}": ${fileNames.length} code file(s) & ${links.length} link(s) across ${activeCompetencies.length} active SECAM competencies. Suggestions only; accept or override each rating.`,
            }, targetScope.id);

            onToast?.success(`AI Pre-Assessment completed for "${targetScope.title}". Review and accept the suggestions.`);
        } catch (err: any) {
            console.error('SECAM AI Pre-Assessment error:', err);
            onToast?.error(err?.message || 'Failed to run SECAM AI Pre-Assessment.');
        } finally {
            setIsAiRunning(false);
        }
    };

    const borderAccent = inkColor === 'green' ? '#16a34a' : inkColor === 'blue' ? '#2563eb' : '#dc2626';
    const currentScopeMetrics = computeNormalizedScore(currentScopeEval.evaluations, currentScopeEval.presetId);
    const overallRollup = computeOverallRollup(evaluationsByScope);
    const isFloating = layoutMode === 'floating';

    const hasPendingAi = (secamConfig.competencies || []).some((c: any) => {
        const ev = currentScopeEval.evaluations[c.id];
        return ev?.enabled && !ev.level && ev.aiSuggestedLevel;
    });

    const activeDefenceQuestions = useMemo(() => {
        if (currentScopeEval.tailoredDefenceQuestions && currentScopeEval.tailoredDefenceQuestions.length > 0) {
            return currentScopeEval.tailoredDefenceQuestions;
        }
        const qs: string[] = [];
        (secamConfig.competencies || []).forEach((c: any) => {
            if (currentScopeEval.evaluations[c.id]?.enabled !== false && Array.isArray(c.defenceQuestions)) {
                c.defenceQuestions.forEach((q: string) => qs.push(`[${c.code}] ${q}`));
            }
        });
        return qs.slice(0, 8);
    }, [currentScopeEval.tailoredDefenceQuestions, currentScopeEval.evaluations, secamConfig.competencies]);

    const cardContent = (
        <div
            className="sr-q-card"
            style={{
                borderTop: `4px solid ${borderAccent}`,
                marginBottom: isFloating ? 0 : '1.5rem',
                background: 'white',
                borderRadius: '8px',
                border: isFloating ? '1px solid #cbd5e1' : undefined,
                boxShadow: isFloating
                    ? '0 20px 45px -10px rgba(7, 63, 78, 0.35), 0 0 0 1px rgba(7, 63, 78, 0.12)'
                    : '0 4px 12px rgba(7, 63, 78, 0.06)',
                display: 'flex',
                flexDirection: 'column',
                height: isFloating ? (isMinimized ? 'auto' : '100%') : 'auto',
                overflow: 'hidden',
                position: 'relative',
            }}
        >
            {/* HEADER BAR (DRAGGABLE WHEN FLOATING) */}
            <div
                onPointerDown={isFloating ? startDragging : undefined}
                style={{
                    padding: '0.9rem 1.1rem',
                    background: 'linear-gradient(135deg, #073f4e 0%, #052e3a 100%)',
                    color: 'white',
                    display: 'flex',
                    justifyContent: 'space-between',
                    alignItems: 'center',
                    flexWrap: 'wrap',
                    gap: '8px',
                    cursor: isFloating ? 'move' : 'default',
                    touchAction: isFloating ? 'none' : undefined,
                    flexShrink: 0,
                }}
            >
                <div style={{ minWidth: 0 }}>
                    <div style={{ display: 'flex', alignItems: 'center', gap: '6px', flexWrap: 'wrap' }}>
                        {isFloating && <Move size={13} color="#94c73d" />}
                        <span
                            style={{
                                background: '#94c73d',
                                color: '#073f4e',
                                fontSize: '0.66rem',
                                fontWeight: 800,
                                padding: '2px 7px',
                                borderRadius: '4px',
                                letterSpacing: '0.07em',
                                textTransform: 'uppercase',
                            }}
                        >
                            SECAM v1.0
                        </span>
                        <h3 style={{ margin: 0, fontSize: '0.9rem', fontFamily: 'var(--font-heading)', letterSpacing: '0.04em', textTransform: 'uppercase' }}>
                            {roleLabel}
                        </h3>
                    </div>
                    <p style={{ margin: '3px 0 0 0', fontSize: '0.73rem', color: 'rgba(255,255,255,0.78)' }}>
                        {isMultiProject
                            ? `Overall Rollup: ${overallRollup.overallPct}% (${overallRollup.overallCompetency || 'Incomplete'}) · Evaluating: ${activeScope.title} · ${currentScopeMetrics.ratedCount}/${currentScopeMetrics.enabledCount} rated`
                            : `${currentScopeMetrics.ratedCount}/${currentScopeMetrics.enabledCount} rated · Active Weight: ${currentScopeMetrics.activeWeightTotal}% (Normalized 100%)`}
                    </p>
                </div>

                {/* SCORE + AI PRE-ASSESS + DOCK/POP-OUT CONTROLS */}
                <div style={{ display: 'flex', alignItems: 'center', gap: '8px', flexWrap: 'wrap' }}>
                    <div style={{ textAlign: 'right', marginRight: '2px' }}>
                        <div style={{ fontSize: '1.15rem', fontWeight: 800, color: '#94c73d', lineHeight: 1 }}>
                            {currentScopeMetrics.normalizedPercentage}%
                        </div>
                        <div style={{ fontSize: '0.66rem', color: 'rgba(255,255,255,0.75)', marginTop: '2px' }}>
                            {currentScopeMetrics.recommendedCompetency
                                ? `Scope: ${currentScopeMetrics.recommendedCompetency}`
                                : 'Incomplete'}
                        </div>
                    </div>

                    {!readOnly && (
                        <>
                            <button
                                type="button"
                                onPointerDown={(e) => e.stopPropagation()}
                                onClick={handleRunAiPreAssessment}
                                disabled={isAiRunning}
                                style={{
                                    display: 'inline-flex',
                                    alignItems: 'center',
                                    gap: '5px',
                                    background: '#94c73d',
                                    color: '#073f4e',
                                    border: 'none',
                                    borderRadius: '5px',
                                    padding: '6px 10px',
                                    fontWeight: 800,
                                    fontSize: '0.74rem',
                                    cursor: isAiRunning ? 'wait' : 'pointer',
                                    boxShadow: '0 2px 5px rgba(0,0,0,0.2)',
                                }}
                            >
                                {isAiRunning ? <Loader2 size={13} className="animate-spin" /> : <Sparkles size={13} />}
                                {isAiRunning ? 'Auditing...' : 'AI Pre-Assess'}
                            </button>

                            {hasPendingAi && (
                                <button
                                    type="button"
                                    onPointerDown={(e) => e.stopPropagation()}
                                    onClick={handleAcceptAllAi}
                                    title="Apply every outstanding AI suggestion to competencies you haven't rated yet"
                                    style={{
                                        display: 'inline-flex',
                                        alignItems: 'center',
                                        gap: '5px',
                                        background: 'rgba(255,255,255,0.14)',
                                        color: 'white',
                                        border: '1px solid rgba(255,255,255,0.3)',
                                        borderRadius: '5px',
                                        padding: '6px 10px',
                                        fontWeight: 700,
                                        fontSize: '0.72rem',
                                        cursor: 'pointer',
                                    }}
                                >
                                    <CheckCheck size={13} /> Accept all AI
                                </button>
                            )}
                        </>
                    )}

                    {onLayoutModeChange && (
                        <div style={{ display: 'flex', alignItems: 'center', gap: '4px' }} onPointerDown={(e) => e.stopPropagation()}>
                            {isFloating && (
                                <button
                                    type="button"
                                    onClick={() => setIsMinimized(!isMinimized)}
                                    title={isMinimized ? 'Expand Floating Rubric' : 'Collapse Floating Rubric'}
                                    style={{
                                        background: 'rgba(255,255,255,0.12)',
                                        color: 'white',
                                        border: '1px solid rgba(255,255,255,0.22)',
                                        borderRadius: '5px',
                                        padding: '5px 7px',
                                        cursor: 'pointer',
                                        display: 'inline-flex',
                                        alignItems: 'center',
                                    }}
                                >
                                    {isMinimized ? <ChevronUp size={13} /> : <ChevronDown size={13} />}
                                </button>
                            )}
                            <button
                                type="button"
                                onClick={() => {
                                    setIsMinimized(false);
                                    onLayoutModeChange(isFloating ? 'docked' : 'floating');
                                }}
                                title={isFloating ? 'Dock rubric back to side-by-side split pane' : 'Pop out as draggable, resizable floating rubric'}
                                style={{
                                    background: 'rgba(255,255,255,0.12)',
                                    color: 'white',
                                    border: '1px solid rgba(255,255,255,0.22)',
                                    borderRadius: '5px',
                                    padding: '5px 8px',
                                    fontSize: '0.72rem',
                                    fontWeight: 700,
                                    cursor: 'pointer',
                                    display: 'inline-flex',
                                    alignItems: 'center',
                                    gap: '4px',
                                }}
                            >
                                {isFloating ? <><PanelRight size={13} /> Dock</> : <><Maximize2 size={13} /> Pop Out</>}
                            </button>
                        </div>
                    )}
                </div>
            </div>

            {!isMinimized && (
                <div
                    style={{
                        flex: 1,
                        overflowY: isFloating ? 'auto' : 'visible',
                        display: 'flex',
                        flexDirection: 'column',
                    }}
                >
                    {/* MULTI-PROJECT / SECTION SCOPE SWITCHER BAR */}
                    {isMultiProject && (
                        <div
                            className="no-print"
                            style={{
                                padding: '0.65rem 1rem',
                                background: '#eef2f6',
                                borderBottom: '1px solid #cbd5e1',
                                display: 'flex',
                                flexDirection: 'column',
                                gap: '6px',
                            }}
                        >
                            <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', fontSize: '0.72rem', fontWeight: 700, color: '#073f4e', textTransform: 'uppercase', letterSpacing: '0.04em' }}>
                                <span style={{ display: 'flex', alignItems: 'center', gap: '5px' }}>
                                    <FolderKanban size={13} /> Project / Section Scope ({detectedScopes.length} Detected)
                                </span>
                                <span style={{ color: '#15803d' }}>
                                    Combined Rollup: {overallRollup.overallPct}% ({overallRollup.overallCompetency || 'Pending'})
                                </span>
                            </div>

                            <div style={{ display: 'flex', gap: '6px', flexWrap: 'wrap' }}>
                                {detectedScopes.map((sc, idx) => {
                                    const isSelected = sc.id === activeScope.id;
                                    const scEval = evaluationsByScope[sc.id];
                                    const scMetrics = scEval
                                        ? computeNormalizedScore(scEval.evaluations, scEval.presetId)
                                        : { normalizedPercentage: 0, isComplete: false };
                                    return (
                                        <button
                                            key={sc.id}
                                            type="button"
                                            onClick={() => setSelectedScopeId(sc.id)}
                                            style={{
                                                flex: '1 1 auto',
                                                padding: '6px 10px',
                                                borderRadius: '6px',
                                                border: isSelected ? '2px solid #073f4e' : '1px solid #cbd5e1',
                                                background: isSelected ? '#073f4e' : 'white',
                                                color: isSelected ? 'white' : '#334155',
                                                fontSize: '0.75rem',
                                                fontWeight: 700,
                                                cursor: 'pointer',
                                                display: 'flex',
                                                alignItems: 'center',
                                                justifyContent: 'space-between',
                                                gap: '8px',
                                                textAlign: 'left',
                                            }}
                                        >
                                            <span style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                                                {idx + 1}. {sc.title}
                                            </span>
                                            <span
                                                style={{
                                                    padding: '1px 6px',
                                                    borderRadius: '10px',
                                                    fontSize: '0.68rem',
                                                    fontWeight: 800,
                                                    background: isSelected ? '#94c73d' : '#f1f5f9',
                                                    color: isSelected ? '#073f4e' : '#475569',
                                                    flexShrink: 0,
                                                }}
                                            >
                                                {scMetrics.normalizedPercentage}%{scMetrics.isComplete ? ' ✓' : ''}
                                            </span>
                                        </button>
                                    );
                                })}
                            </div>
                        </div>
                    )}

                    {/* PRESET & SCOPE BAR */}
                    {!readOnly && (
                        <div
                            className="no-print"
                            style={{
                                padding: '0.7rem 1rem',
                                background: '#f8fafc',
                                borderBottom: '1px solid #e2e8f0',
                                display: 'flex',
                                alignItems: 'center',
                                justifyContent: 'space-between',
                                flexWrap: 'wrap',
                                gap: '8px',
                            }}
                        >
                            <div style={{ display: 'flex', alignItems: 'center', gap: '6px', flexWrap: 'wrap' }}>
                                <Sliders size={14} color="#073f4e" />
                                <span style={{ fontSize: '0.75rem', fontWeight: 700, color: '#334155' }}>Preset:</span>
                                <select
                                    value={currentScopeEval.presetId || ''}
                                    onChange={(e) => handleApplyPreset(e.target.value)}
                                    style={{
                                        padding: '4px 8px',
                                        borderRadius: '5px',
                                        border: '1px solid #cbd5e1',
                                        fontSize: '0.76rem',
                                        background: 'white',
                                        color: '#0f172a',
                                        fontWeight: 600,
                                    }}
                                >
                                    <option value="">Global Settings Default</option>
                                    {(secamConfig.presets || []).map((p: any) => (
                                        <option key={p.id} value={p.id}>
                                            {p.name}
                                        </option>
                                    ))}
                                </select>
                            </div>

                            <span style={{ fontSize: '0.7rem', color: '#64748b' }}>
                                Uncheck criteria to mark N/A
                            </span>
                        </div>
                    )}

                    {/* AI SUMMARY BANNER */}
                    {currentScopeEval.aiSummary && (
                        <div
                            style={{
                                margin: '0.75rem 1rem 0',
                                padding: '8px 11px',
                                background: '#f0fdf4',
                                border: '1px solid #bbf7d0',
                                borderRadius: '6px',
                                display: 'flex',
                                alignItems: 'flex-start',
                                gap: '7px',
                                fontSize: '0.77rem',
                                color: '#166534',
                            }}
                        >
                            <Sparkles size={14} style={{ flexShrink: 0, marginTop: '2px' }} />
                            <div>
                                <strong>AI Co-Assessor Draft:</strong> {currentScopeEval.aiSummary}
                            </div>
                        </div>
                    )}

                    {/* COMPETENCY ROWS */}
                    <div style={{ padding: '0.85rem 1rem', display: 'flex', flexDirection: 'column', gap: '10px' }}>
                        {(secamConfig.competencies || []).map((comp: any) => {
                            const ev = currentScopeEval.evaluations[comp.id] || {
                                enabled: true,
                                level: null,
                                subRatings: {},
                                comment: '',
                            };
                            const isCompEnabled = ev.enabled !== false;
                            const isExpanded = expandedCompId === comp.id;
                            const preset = (secamConfig.presets || []).find((p: any) => p.id === currentScopeEval.presetId);
                            const effectiveWeight = Number(preset?.weightOverrides?.[comp.id] ?? comp.defaultWeight ?? 0);
                            const normalizedShare = currentScopeMetrics.activeWeightTotal > 0 && isCompEnabled
                                ? Math.round((effectiveWeight / currentScopeMetrics.activeWeightTotal) * 1000) / 10
                                : 0;

                            return (
                                <div
                                    key={comp.id}
                                    style={{
                                        border: isCompEnabled ? '1px solid #cbd5e1' : '1px dashed #cbd5e1',
                                        borderRadius: '7px',
                                        background: isCompEnabled ? 'white' : '#f8fafc',
                                        opacity: isCompEnabled ? 1 : 0.65,
                                        overflow: 'hidden',
                                    }}
                                >
                                    {/* TOP ROW */}
                                    <div
                                        style={{
                                            padding: '0.65rem 0.85rem',
                                            display: 'flex',
                                            alignItems: 'center',
                                            justifyContent: 'space-between',
                                            flexWrap: 'wrap',
                                            gap: '8px',
                                        }}
                                    >
                                        <div style={{ display: 'flex', alignItems: 'center', gap: '8px', flex: '1 1 190px', minWidth: 0 }}>
                                            {!readOnly && (
                                                <input
                                                    type="checkbox"
                                                    checked={isCompEnabled}
                                                    onChange={(e) => handleToggleCompetency(comp.id, e.target.checked)}
                                                    title="Enable or mark N/A for this project"
                                                    style={{ width: '15px', height: '15px', accentColor: '#073f4e', cursor: 'pointer', flexShrink: 0 }}
                                                />
                                            )}
                                            <div style={{ minWidth: 0 }}>
                                                <div style={{ display: 'flex', alignItems: 'center', gap: '5px', flexWrap: 'wrap' }}>
                                                    <span
                                                        style={{
                                                            fontSize: '0.66rem',
                                                            fontWeight: 800,
                                                            background: '#073f4e',
                                                            color: '#94c73d',
                                                            padding: '1px 5px',
                                                            borderRadius: '3px',
                                                        }}
                                                    >
                                                        {comp.code}
                                                    </span>
                                                    <strong style={{ fontSize: '0.84rem', color: '#0f172a' }}>{comp.title}</strong>
                                                    <span style={{ fontSize: '0.69rem', color: '#64748b', fontWeight: 600 }}>
                                                        ({isCompEnabled ? `${normalizedShare}%` : 'N/A'})
                                                    </span>
                                                </div>
                                                {isCompEnabled && ev.aiSuggestedLevel && (
                                                    <div style={{ fontSize: '0.69rem', color: '#15803d', marginTop: '2px', display: 'flex', alignItems: 'center', gap: '6px', flexWrap: 'wrap' }}>
                                                        <Sparkles size={10} /> AI suggests <strong>L{ev.aiSuggestedLevel} ({LEVEL_META[ev.aiSuggestedLevel].badge})</strong>
                                                        {!readOnly && ev.level !== ev.aiSuggestedLevel && (
                                                            <button
                                                                type="button"
                                                                onClick={() => handleSelectCompetencyLevel(comp.id, ev.aiSuggestedLevel as SecamLevel)}
                                                                style={{ border: '1px solid #16a34a', background: 'white', color: '#15803d', borderRadius: '4px', fontSize: '0.66rem', padding: '1px 6px', cursor: 'pointer' }}
                                                            >
                                                                Accept
                                                            </button>
                                                        )}
                                                    </div>
                                                )}
                                                {isCompEnabled && ev.aiEvidenceSummary && (
                                                    <div style={{ fontSize: '0.68rem', color: '#64748b', marginTop: '2px' }}>
                                                        {ev.aiEvidenceSummary}
                                                    </div>
                                                )}
                                            </div>
                                        </div>

                                        {/* 4-LEVEL RATING BUTTONS */}
                                        {isCompEnabled && (
                                            <div style={{ display: 'flex', alignItems: 'center', gap: '4px', flexWrap: 'wrap' }}>
                                                {([1, 2, 3, 4] as SecamLevel[]).map((lvl) => {
                                                    const meta = LEVEL_META[lvl];
                                                    const isSelected = ev.level === lvl;
                                                    return (
                                                        <button
                                                            key={lvl}
                                                            type="button"
                                                            disabled={readOnly}
                                                            onClick={() => handleSelectCompetencyLevel(comp.id, lvl)}
                                                            title={`Level ${lvl}: ${meta.label}`}
                                                            style={{
                                                                padding: '4px 7px',
                                                                borderRadius: '4px',
                                                                border: isSelected ? `2px solid ${meta.border}` : '1px solid #cbd5e1',
                                                                background: isSelected ? meta.bg : '#f8fafc',
                                                                color: isSelected ? meta.text : '#475569',
                                                                fontWeight: isSelected ? 800 : 600,
                                                                fontSize: '0.7rem',
                                                                cursor: readOnly ? 'default' : 'pointer',
                                                                transition: 'all 0.15s ease',
                                                            }}
                                                        >
                                                            {meta.short}: {meta.badge}
                                                        </button>
                                                    );
                                                })}

                                                <button
                                                    type="button"
                                                    onClick={() => setExpandedCompId(isExpanded ? null : comp.id)}
                                                    title="Toggle sub-criteria descriptors"
                                                    style={{
                                                        padding: '4px 6px',
                                                        borderRadius: '4px',
                                                        border: '1px solid #cbd5e1',
                                                        background: 'white',
                                                        color: '#334155',
                                                        fontSize: '0.7rem',
                                                        fontWeight: 600,
                                                        cursor: 'pointer',
                                                        display: 'inline-flex',
                                                        alignItems: 'center',
                                                        gap: '2px',
                                                    }}
                                                >
                                                    {isExpanded ? <ChevronUp size={12} /> : <ChevronDown size={12} />}
                                                </button>
                                            </div>
                                        )}
                                    </div>

                                    {/* COMMENT & SUB-CRITERIA DRAWER */}
                                    {isCompEnabled && (
                                        <div style={{ padding: '0 0.85rem 0.7rem', borderTop: '1px solid #f1f5f9', background: '#fcfcfd' }}>
                                            {isExpanded && (
                                                <div style={{ padding: '0.6rem 0', borderBottom: '1px dashed #cbd5e1', marginBottom: '0.6rem' }}>
                                                    <div style={{ fontSize: '0.68rem', fontWeight: 700, color: '#073f4e', textTransform: 'uppercase', marginBottom: '5px' }}>
                                                        Sub-Criteria Breakdown (L1–L4)
                                                    </div>
                                                    <div style={{ display: 'flex', flexDirection: 'column', gap: '5px' }}>
                                                        {(comp.subCriteria || [])
                                                            .filter((sc: any) => sc.enabled !== false)
                                                            .map((sc: any) => {
                                                                const subLvl = ev.subRatings?.[sc.id] || ev.level || null;
                                                                return (
                                                                    <div
                                                                        key={sc.id}
                                                                        style={{
                                                                            display: 'flex',
                                                                            alignItems: 'center',
                                                                            justifyContent: 'space-between',
                                                                            gap: '6px',
                                                                            flexWrap: 'wrap',
                                                                            background: 'white',
                                                                            padding: '5px 8px',
                                                                            borderRadius: '4px',
                                                                            border: '1px solid #e2e8f0',
                                                                        }}
                                                                    >
                                                                        <div style={{ flex: '1 1 160px', minWidth: 0 }}>
                                                                            <div style={{ fontSize: '0.76rem', fontWeight: 600, color: '#1e293b' }}>
                                                                                {sc.label} <span style={{ color: '#64748b', fontWeight: 400 }}>({sc.weight}%)</span>
                                                                            </div>
                                                                            {sc.excellentDescriptor && (
                                                                                <div style={{ fontSize: '0.68rem', color: '#64748b' }}>
                                                                                    L4: {sc.excellentDescriptor}
                                                                                </div>
                                                                            )}
                                                                        </div>
                                                                        <div style={{ display: 'flex', gap: '3px' }}>
                                                                            {([1, 2, 3, 4] as SecamLevel[]).map((lvl) => {
                                                                                const meta = LEVEL_META[lvl];
                                                                                const active = subLvl === lvl;
                                                                                return (
                                                                                    <button
                                                                                        key={lvl}
                                                                                        type="button"
                                                                                        disabled={readOnly}
                                                                                        onClick={() => handleSelectSubCriterionLevel(comp.id, sc.id, lvl)}
                                                                                        style={{
                                                                                            padding: '2px 6px',
                                                                                            borderRadius: '3px',
                                                                                            border: active ? `1.5px solid ${meta.border}` : '1px solid #cbd5e1',
                                                                                            background: active ? meta.bg : 'white',
                                                                                            color: active ? meta.text : '#64748b',
                                                                                            fontWeight: 700,
                                                                                            fontSize: '0.68rem',
                                                                                            cursor: readOnly ? 'default' : 'pointer',
                                                                                        }}
                                                                                    >
                                                                                        L{lvl}
                                                                                    </button>
                                                                                );
                                                                            })}
                                                                        </div>
                                                                    </div>
                                                                );
                                                            })}
                                                    </div>
                                                </div>
                                            )}

                                            <div style={{ marginTop: '0.5rem' }}>
                                                {readOnly ? (
                                                    <div style={{ fontSize: '0.78rem', color: '#334155', fontStyle: 'italic' }}>
                                                        {ev.comment || 'No competency feedback recorded.'}
                                                    </div>
                                                ) : (
                                                    <CommitTextarea
                                                        key={`${activeScope.id}-${comp.id}`}
                                                        rows={1}
                                                        value={ev.comment}
                                                        onCommit={(v) => handleCommentChange(comp.id, v)}
                                                        placeholder={`Evidence notes for ${comp.code} ${comp.title} (${activeScope.title})...`}
                                                        style={{
                                                            width: '100%',
                                                            padding: '5px 8px',
                                                            borderRadius: '4px',
                                                            border: '1px solid #cbd5e1',
                                                            fontSize: '0.78rem',
                                                            resize: 'vertical',
                                                            background: 'transparent',
                                                            color: borderAccent,
                                                        }}
                                                    />
                                                )}
                                            </div>
                                        </div>
                                    )}
                                </div>
                            );
                        })}
                    </div>

                    {/* APPENDIX A: TECHNICAL DEFENCE WALKTHROUGH PANEL */}
                    <div style={{ padding: '0 1rem 1rem' }}>
                        <div style={{ border: '1px solid #cbd5e1', borderRadius: '7px', background: '#f8fafc', overflow: 'hidden' }}>
                            <button
                                type="button"
                                onClick={() => setShowDefencePanel(!showDefencePanel)}
                                style={{
                                    width: '100%',
                                    padding: '0.7rem 0.85rem',
                                    background: '#eff6ff',
                                    border: 'none',
                                    borderBottom: showDefencePanel ? '1px solid #bfdbfe' : 'none',
                                    display: 'flex',
                                    alignItems: 'center',
                                    justifyContent: 'space-between',
                                    cursor: 'pointer',
                                    color: '#1e3a8a',
                                    fontWeight: 700,
                                    fontSize: '0.78rem',
                                }}
                            >
                                <span style={{ display: 'flex', alignItems: 'center', gap: '6px' }}>
                                    <HelpCircle size={14} /> Technical Defence Walkthrough & Notes ({activeScope.title})
                                </span>
                                {showDefencePanel ? <ChevronUp size={14} /> : <ChevronDown size={14} />}
                            </button>

                            {showDefencePanel && (
                                <div style={{ padding: '0.85rem' }}>
                                    {activeDefenceQuestions.length > 0 && (
                                        <div style={{ marginBottom: '0.75rem' }}>
                                            <div style={{ fontSize: '0.69rem', fontWeight: 700, color: '#1e40af', textTransform: 'uppercase', marginBottom: '4px' }}>
                                                Walkthrough Questions (Appendix A):
                                            </div>
                                            <ul style={{ margin: 0, paddingLeft: '1.1rem', fontSize: '0.77rem', color: '#334155', lineHeight: 1.5 }}>
                                                {activeDefenceQuestions.map((q, idx) => (
                                                    <li key={idx}>{q}</li>
                                                ))}
                                            </ul>
                                        </div>
                                    )}

                                    <label style={{ display: 'block', fontSize: '0.7rem', fontWeight: 700, color: '#334155', marginBottom: '4px', textTransform: 'uppercase' }}>
                                        Code Ownership & Walkthrough Observation Notes
                                    </label>
                                    {readOnly ? (
                                        <div style={{ background: 'white', padding: '8px', borderRadius: '5px', border: '1px solid #e2e8f0', fontSize: '0.78rem', color: '#334155', whiteSpace: 'pre-wrap' }}>
                                            {currentScopeEval.defenceNotes || 'No Technical Defence notes recorded.'}
                                        </div>
                                    ) : (
                                        <CommitTextarea
                                            key={`${activeScope.id}-defence`}
                                            rows={2}
                                            value={currentScopeEval.defenceNotes}
                                            onCommit={(v) => emitScopeChange({ defenceNotes: v })}
                                            placeholder={`Record walkthrough observations for ${activeScope.title}...`}
                                            style={{
                                                width: '100%',
                                                padding: '6px 8px',
                                                borderRadius: '5px',
                                                border: '1px solid #cbd5e1',
                                                background: 'white',
                                                fontSize: '0.78rem',
                                                resize: 'vertical',
                                            }}
                                        />
                                    )}
                                </div>
                            )}
                        </div>
                    </div>
                </div>
            )}

            {/* BOTTOM-RIGHT RESIZE HANDLE WHEN FLOATING */}
            {isFloating && !isMinimized && (
                <div
                    onPointerDown={startResizing}
                    title="Drag corner to resize"
                    style={{
                        position: 'absolute',
                        right: 0,
                        bottom: 0,
                        width: '18px',
                        height: '18px',
                        cursor: 'nwse-resize',
                        touchAction: 'none',
                        background: 'linear-gradient(135deg, transparent 50%, #94a3b8 50%)',
                        borderBottomRightRadius: '7px',
                    }}
                />
            )}
        </div>
    );

    if (isFloating && typeof document !== 'undefined') {
        return createPortal(
            <div
                className="no-print"
                style={{
                    position: 'fixed',
                    left: `${floatPos.x}px`,
                    top: `${floatPos.y}px`,
                    width: `${floatSize.width}px`,
                    height: isMinimized ? 'auto' : `${floatSize.height}px`,
                    zIndex: 99990,
                }}
            >
                {cardContent}
            </div>,
            document.body
        );
    }

    return cardContent;
};

// ─── PRINT-ONLY SUMMARY OF THE RUBRIC FOR THE AUDIT PACK ────────────────────
export const SecamPrintSummary: React.FC<{ assessment: any; value?: SecamEvaluationPayload | null }> = ({ assessment, value }) => {
    const cfg = useSecamConfig();
    const scopes = useMemo(() => detectScopes(assessment), [assessment]);
    if (!value) return null;
    const perScope: Record<string, SecamProjectScopeEvaluation> = value.evaluationsByScope || { [scopes[0].id]: value };

    return (
        <div className="print-page" style={{ marginTop: 20 }}>
            <h3 style={{ borderBottom: '2px solid black', paddingBottom: 8 }}>SECAM Competency Evaluation</h3>
            <p>
                <strong>Overall:</strong> {value.normalizedPercentage}% — {value.recommendedCompetency || 'Incomplete'}
            </p>
            {scopes.map((sc) => {
                const ev = perScope[sc.id];
                if (!ev) return null;
                return (
                    <div key={sc.id} style={{ marginBottom: 16 }}>
                        <h4 style={{ margin: '8px 0' }}>{sc.title} — {ev.normalizedPercentage}%</h4>
                        <table className="print-table" style={{ width: '100%' }}>
                            <thead>
                                <tr>
                                    <th>Competency</th>
                                    <th style={{ width: 70 }}>Level</th>
                                    <th>Evidence / Comment</th>
                                </tr>
                            </thead>
                            <tbody>
                                {(cfg.competencies || []).map((c: any) => {
                                    const e = ev.evaluations?.[c.id];
                                    if (!e) return null;
                                    return (
                                        <tr key={c.id}>
                                            <td><strong>{c.code}</strong> {c.title}</td>
                                            <td>
                                                {e.enabled === false
                                                    ? 'N/A'
                                                    : e.level
                                                        ? `L${e.level} (${LEVEL_META[e.level].badge})`
                                                        : '—'}
                                            </td>
                                            <td style={{ wordBreak: 'break-word' }}>{e.comment || ''}</td>
                                        </tr>
                                    );
                                })}
                            </tbody>
                        </table>
                        {ev.defenceNotes && (
                            <p style={{ whiteSpace: 'pre-wrap' }}>
                                <strong>Technical defence notes:</strong> {ev.defenceNotes}
                            </p>
                        )}
                    </div>
                );
            })}
        </div>
    );
};

export default SecamRubricEvaluator;
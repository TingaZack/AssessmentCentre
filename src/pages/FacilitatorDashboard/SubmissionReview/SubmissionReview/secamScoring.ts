// src/pages/FacilitatorDashboard/SubmissionReview/SubmissionReview/secamScoring.ts

import type { CompetencyStatus } from "./SubmissionReviewBlocks";

export interface ScoreEval {
  enabled: boolean;
  level: number | null;
  subRatings?: Record<string, number>;
}

export interface ProjectScope {
  id: string;
  title: string;
  blockIds: string[];
  totalMarks: number;
}

const DEFAULT_LEVEL_MAP: Record<number, number> = {
  1: 25,
  2: 50,
  3: 75,
  4: 100,
};

export const toCompetency = (pct: number, cfg: any): CompetencyStatus => {
  const pass = Number(cfg?.competencyPassThreshold ?? 80);
  const dist = Number(cfg?.distinctionThreshold ?? 90);
  const dev = Number(cfg?.developingThreshold ?? 50);
  if (pct >= dist) return "HC";
  if (pct >= pass) return "C";
  if (pct >= dev) return "DEV";
  return "NYC";
};

export function scoreScope(
  evals: Record<string, ScoreEval>,
  presetId: string | undefined,
  cfg: any,
) {
  const levelMap = cfg?.levelScoreMap || DEFAULT_LEVEL_MAP;
  const preset = (cfg?.presets || []).find((p: any) => p.id === presetId);

  let activeWeightTotal = 0;
  let earned = 0;
  let enabledCount = 0;
  let ratedCount = 0;

  for (const comp of cfg?.competencies || []) {
    const ev = evals[comp.id];
    if (!ev?.enabled) continue;

    const w = Number(
      preset?.weightOverrides?.[comp.id] ?? comp.defaultWeight ?? 0,
    );
    if (w <= 0) continue;

    activeWeightTotal += w;
    enabledCount++;

    const subs = (comp.subCriteria || []).filter(
      (s: any) => s.enabled !== false,
    );
    const rated = subs.filter((s: any) => ev.subRatings?.[s.id]);

    let pct = 0;
    if (rated.length > 0) {
      const sum =
        subs.reduce((a: number, s: any) => a + (Number(s.weight) || 0), 0) ||
        100;
      pct = subs.reduce((a: number, s: any) => {
        const l = ev.subRatings?.[s.id];
        return (
          a +
          (l ? (levelMap[l] ?? l * 25) : 0) * ((Number(s.weight) || 0) / sum)
        );
      }, 0);
    } else if (ev.level) {
      pct = levelMap[ev.level] ?? ev.level * 25;
    }

    const isRated =
      (subs.length > 0 && rated.length === subs.length) ||
      (rated.length === 0 && !!ev.level);
    if (isRated) ratedCount++;

    earned += pct * w;
  }

  const normalizedPercentage =
    activeWeightTotal > 0
      ? Math.round((earned / activeWeightTotal) * 10) / 10
      : 0;
  const isComplete = ratedCount === enabledCount;

  return {
    normalizedPercentage,
    activeWeightTotal,
    enabledCount,
    ratedCount,
    isComplete,
    recommendedCompetency: (isComplete && enabledCount > 0
      ? toCompetency(normalizedPercentage, cfg)
      : null) as CompetencyStatus,
  };
}

export function rollupScopes(
  scopes: ProjectScope[],
  map: Record<string, any>,
  cfg: any,
) {
  const totalMarks = scopes.reduce((s, sc) => s + (sc.totalMarks || 0), 0);
  let sum = 0;
  let den = 0;
  let counted = 0;
  let complete = true;

  for (const sc of scopes) {
    const m = map[sc.id];
    if (!m) {
      complete = false;
      continue;
    }
    const r = scoreScope(m.evaluations, m.presetId, cfg);
    if (r.enabledCount === 0) continue; // Fully N/A scope excluded from rollup
    const w = totalMarks > 0 ? sc.totalMarks || 1 : 1;
    den += w;
    sum += r.normalizedPercentage * w;
    counted++;
    if (!r.isComplete) complete = false;
  }

  const overallPct = den > 0 ? Math.round((sum / den) * 10) / 10 : 0;
  const isComplete = complete && counted > 0;

  return {
    overallPct,
    isComplete,
    overallCompetency: (isComplete
      ? toCompetency(overallPct, cfg)
      : null) as CompetencyStatus,
  };
}

export function detectScopes(assessment: any): ProjectScope[] {
  const blocks = Array.isArray(assessment?.blocks) ? assessment.blocks : [];
  const scopes: ProjectScope[] = [];
  let cur: ProjectScope | null = null;
  const gradable = [
    "code_sandbox",
    "task",
    "text",
    "mcq",
    "checklist",
    "qcto_workplace",
    "logbook",
    "mathpad",
    "graph",
  ];

  for (const b of blocks) {
    if (b.type === "section") {
      if (cur && cur.blockIds.length) scopes.push(cur);
      cur = {
        id: b.id,
        title: b.title || `Section ${scopes.length + 1}`,
        blockIds: [],
        totalMarks: 0,
      };
    } else if (gradable.includes(b.type)) {
      if (!cur) {
        cur = {
          id: "project_1_default",
          title: assessment?.title
            ? `${assessment.title} (Part 1)`
            : "Project 1",
          blockIds: [],
          totalMarks: 0,
        };
      }
      cur.blockIds.push(b.id);
      cur.totalMarks += Number(b.marks) || 0;
    }
  }

  if (cur && (cur as ProjectScope).blockIds.length) scopes.push(cur);

  return scopes.length
    ? scopes
    : [
        {
          id: "default_project",
          title: assessment?.title || "Project Evaluation",
          blockIds: blocks.map((b: any) => b.id),
          totalMarks: assessment?.totalMarks || 100,
        },
      ];
}

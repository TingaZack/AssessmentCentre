// functions/src/evaluateSecamSubmission.ts

import { onCall, HttpsError } from "firebase-functions/v2/https";
import * as admin from "firebase-admin";
import { generateCompletion } from "../utils/aiClient";

if (!admin.apps.length) {
  admin.initializeApp();
}

interface SubCriterionInput {
  id: string;
  label: string;
  weight: number;
  enabled?: boolean;
  excellentDescriptor?: string;
}

interface CompetencyInput {
  id: string;
  code: string;
  title: string;
  defaultWeight: number;
  subCriteria?: SubCriterionInput[];
  defenceQuestions?: string[];
}

interface EvaluateSecamRequest {
  submissionId?: string;
  assessmentId?: string;
  assessmentTitle?: string;
  scopeId?: string;
  scopeTitle?: string;
  competencies: CompetencyInput[];
  files?: Record<string, string>;
  resourceLinks?: Array<{ label?: string; url?: string; category?: string }>;
  textResponses?: string[];
}

const ALLOWED_STAFF_ROLES = new Set([
  "admin",
  "assistant_admin",
  "super_admin",
  "superadmin",
  "facilitator",
  "assistant_facilitator",
  "support_facilitator",
  "assessor",
  "moderator",
  "mentor",
]);

const IGNORED_PATH_REGEX =
  /(node_modules\/|package-lock\.json$|yarn\.lock$|pnpm-lock\.yaml$|\.git\/|^dist\/|^build\/|\.min\.(js|css)$|\.(png|jpe?g|gif|svg|ico|webp|woff2?|ttf|eot|mp4|mp3|pdf|zip)$)/i;

// 24,000 chars (~6k tokens) ensures smooth failover to HuggingFace 8B/7B models if OpenRouter blips
function buildCodeContext(
  files: Record<string, string> = {},
  maxTotalChars = 24_000,
): {
  renderedFiles: string;
  fileCount: number;
  includedCount: number;
  truncatedCount: number;
} {
  const entries = Object.entries(files).filter(
    ([path, content]) =>
      typeof content === "string" &&
      content.trim().length > 0 &&
      !IGNORED_PATH_REGEX.test(path),
  );

  const priorityScore = (filePath: string): number => {
    const lower = filePath.toLowerCase();
    if (lower.includes("readme")) return 1;
    if (lower.endsWith("package.json") || lower.includes(".env")) return 2;
    if (lower.includes("gitignore") || lower.includes("tsconfig")) return 3;
    if (
      lower.includes("auth") ||
      lower.includes("security") ||
      lower.includes("api") ||
      lower.includes("service")
    ) {
      return 4;
    }
    if (lower.includes("test") || lower.includes("spec")) return 5;
    if (lower.startsWith("src/")) return 6;
    return 7;
  };

  entries.sort(([a], [b]) => priorityScore(a) - priorityScore(b));

  let usedChars = 0;
  let includedCount = 0;
  let truncatedCount = 0;
  const chunks: string[] = [];

  for (const [filePath, rawContent] of entries) {
    if (usedChars >= maxTotalChars) {
      truncatedCount++;
      continue;
    }
    const remaining = maxTotalChars - usedChars;
    const perFileCap = Math.min(5_000, remaining);
    const snippet =
      rawContent.length > perFileCap
        ? `${rawContent.slice(0, perFileCap)}\n// ... [truncated ${rawContent.length - perFileCap} chars]`
        : rawContent;

    const block = `--- FILE: ${filePath} ---\n${snippet}\n`;
    chunks.push(block);
    usedChars += block.length;
    includedCount++;
  }

  return {
    renderedFiles:
      chunks.length > 0
        ? chunks.join("\n")
        : "(No inline code files submitted in this project scope; inspect external resource links and written responses.)",
    fileCount: entries.length,
    includedCount,
    truncatedCount,
  };
}

function parseJsonSafely(rawText: string): any {
  const cleaned = rawText
    .replace(/^```(?:json)?\s*/i, "")
    .replace(/\s*```$/i, "")
    .trim();

  try {
    return JSON.parse(cleaned);
  } catch {
    const firstBrace = cleaned.indexOf("{");
    const lastBrace = cleaned.lastIndexOf("}");
    if (firstBrace !== -1 && lastBrace > firstBrace) {
      return JSON.parse(cleaned.slice(firstBrace, lastBrace + 1));
    }
    throw new Error("Model response did not contain valid JSON.");
  }
}

export const evaluateSecamSubmission = onCall<EvaluateSecamRequest>(
  {
    timeoutSeconds: 120,
    memory: "512MiB",
    cors: true,
    // If you store OPENROUTER_API_KEY / HF_TOKEN in Secret Manager instead of functions/.env,
    // uncomment the line below:
    // secrets: ["OPENROUTER_API_KEY", "HF_TOKEN"],
  },
  async (request) => {
    if (!request.auth?.uid) {
      throw new HttpsError(
        "unauthenticated",
        "Authentication is required to run SECAM AI Pre-Assessment.",
      );
    }

    const callerUid = request.auth.uid;
    const db = admin.firestore();
    const userSnap = await db.collection("users").doc(callerUid).get();
    const userData = userSnap.exists ? userSnap.data() : null;

    const role = String(userData?.role || "").toLowerCase();
    const secondaryRoles: string[] = Array.isArray(userData?.secondaryRoles)
      ? userData!.secondaryRoles.map((r: string) => String(r).toLowerCase())
      : [];
    const isAuthorizedStaff =
      userData?.isSuperAdmin === true ||
      userData?.canMarkAssessments === true ||
      userData?.canFacilitateCohorts === true ||
      ALLOWED_STAFF_ROLES.has(role) ||
      secondaryRoles.some((r) => ALLOWED_STAFF_ROLES.has(r));

    if (!isAuthorizedStaff) {
      throw new HttpsError(
        "permission-denied",
        "Only authorized staff assessors and facilitators may run SECAM AI evaluations.",
      );
    }

    const {
      submissionId,
      assessmentId,
      assessmentTitle,
      scopeId,
      scopeTitle,
      competencies = [],
      files = {},
      resourceLinks = [],
      textResponses = [],
    } = request.data || {};

    if (!Array.isArray(competencies) || competencies.length === 0) {
      throw new HttpsError(
        "invalid-argument",
        "At least one active SECAM competency must be provided.",
      );
    }

    const effectiveTitle = scopeTitle
      ? `${assessmentTitle || "Project"} — ${scopeTitle}`
      : assessmentTitle || assessmentId || "SECAM Technical Project";

    const { renderedFiles, fileCount, includedCount, truncatedCount } =
      buildCodeContext(files);

    const hasLinks = Array.isArray(resourceLinks) && resourceLinks.length > 0;
    const nonEmptyTexts = (textResponses || []).filter(
      (t) => typeof t === "string" && t.trim().length > 0,
    );

    if (fileCount === 0 && !hasLinks && nonEmptyTexts.length === 0) {
      return {
        summary: `No source files, external links, or written responses were found for "${effectiveTitle}".`,
        evaluations: {},
        tailoredDefenceQuestions: [
          `[${effectiveTitle}] Walk us through your local project repository and explain why no code artifacts or links were attached to this section.`,
        ],
      };
    }

    const formattedLinks = hasLinks
      ? resourceLinks
          .map(
            (l, i) =>
              `${i + 1}. [${l.category || "link"}] ${l.label || "Resource"}: ${l.url || ""}`,
          )
          .join("\n")
      : "None provided.";

    const formattedTexts =
      nonEmptyTexts.length > 0
        ? nonEmptyTexts.slice(0, 25).join("\n\n")
        : "None provided.";

    const rubricSpec = competencies
      .map((comp) => {
        const activeSubs = (comp.subCriteria || []).filter(
          (sc) => sc.enabled !== false,
        );
        const subLines = activeSubs
          .map(
            (sc) =>
              `   - ${sc.label} (${sc.weight ?? 0}%): ${sc.excellentDescriptor || "Meets industry standard"}`,
          )
          .join("\n");
        return `Competency ID: "${comp.id}" | Code: ${comp.code} | Title: ${comp.title} (Weight: ${comp.defaultWeight ?? 0}%)${subLines ? `\n${subLines}` : ""}`;
      })
      .join("\n\n");

    const systemPrompt = `You are a senior software engineering co-assessor evaluating a learner's scoped project section under the CodeTribe Academy Software Engineering Competency Assessment Manual (SECAM v1.0).

STRICT SECAM EVALUATION RULES:
1. Advisory Suggestion Scale (integer 1 to 4, or null for live-only defence):
  - 1 (Not Yet Competent / NYC): Does not demonstrate minimum competency; major missing features, broken logic, or exposed secrets/API keys.
  - 2 (Developing / DEV): Partial competence; works only under ideal conditions, lacks validation/error handling, or has significant maintainability gaps.
  - 3 (Competent / C): Meets entry-level software engineering standard; reliable, structured, clean code with only minor improvements needed.
  - 4 (Highly Competent / HC): Consistently exceeds expectations; clean modular architecture, edge-case resilience, thorough validation, clear documentation, and sound engineering judgement.
2. Live Technical Defence Rule: If a Competency ID is "technical_defence", ALWAYS set "level": null because Technical Defence must be observed live by the human assessor during the walkthrough. Provide walkthrough focus points in "evidenceSummary".
3. Evidence-Based Only: Base every suggestion strictly on observable evidence in THIS project scope's submitted source code, links, and written responses. Cite concrete filenames, components, functions, or missing files. Never invent files not present.
4. AI-Era Policy (SECAM Ch. 12.12): Responsible AI usage is encouraged. Do NOT penalize learners merely for using AI; evaluate code quality, security, adaptation, and prepare Technical Defence questions to verify code ownership.
5. Technical Defence (SECAM Appendix A): Generate 5 to 6 targeted, file-specific Technical Defence walkthrough questions referencing actual code/architecture in this project scope.

OUTPUT FORMAT:
Respond with ONLY a raw JSON object (no markdown fences, no commentary) matching this exact structure:
{
  "summary": "2-3 sentence executive summary of strengths, evidence found, and key risks for this project scope.",
  "evaluations": {
    "<competency_id>": {
      "level": 3,
      "evidenceSummary": "Specific files, functions, or links observed (1-2 concise sentences).",
      "comment": "Constructive, evidence-based assessor feedback aligned to SECAM descriptors."
    }
  },
  "tailoredDefenceQuestions": [
    "Question 1 referencing specific code/architecture...",
    "Question 2..."
  ]
}`;

    const userPrompt = `PROJECT / SECTION SCOPE: ${effectiveTitle}
SUBMISSION ID: ${submissionId || "N/A"}

=== ACTIVE SECAM RUBRIC COMPETENCIES TO EVALUATE ===
${rubricSpec}

=== EXTERNAL RESOURCE LINKS (GITHUB / LIVE DEPLOYMENT / FIGMA) ===
${formattedLinks}

=== LEARNER WRITTEN RESPONSES & AI DECLARATION ===
${formattedTexts}

=== SUBMITTED SOURCE CODE SNAPSHOT (${includedCount} of ${fileCount} files included${truncatedCount > 0 ? `, ${truncatedCount} omitted for length` : ""}) ===
${renderedFiles}`;

    const telemetrySessionId = [submissionId || assessmentId, scopeId]
      .filter(Boolean)
      .join(":");

    let completion;
    try {
      completion = await generateCompletion({
        messages: [
          { role: "system", content: systemPrompt },
          { role: "user", content: userPrompt },
        ],
        temperature: 0.2,
        maxTokens: 2500,
        timeoutMs: 60_000,
        feature: "secam_rubric_preassessment",
        userId: callerUid,
        sessionId: telemetrySessionId || undefined,
        recordUsage: true,
        sendAnalytics: true,
      });
    } catch (aiErr: any) {
      console.error("SECAM AI completion failed:", aiErr);
      throw new HttpsError(
        "internal",
        aiErr?.message || "AI evaluation providers failed.",
      );
    }

    let parsed: {
      summary?: string;
      evaluations?: Record<
        string,
        { level?: number | null; evidenceSummary?: string; comment?: string }
      >;
      tailoredDefenceQuestions?: string[];
    };

    try {
      parsed = parseJsonSafely(completion.text);
    } catch (parseErr) {
      console.error("Failed to parse SECAM AI JSON output:", completion.text);
      throw new HttpsError("internal", "AI provider returned malformed JSON.");
    }

    const sanitizedEvaluations: Record<
      string,
      { level: 1 | 2 | 3 | 4 | null; evidenceSummary: string; comment: string }
    > = {};

    for (const comp of competencies) {
      const item = parsed.evaluations?.[comp.id];
      if (!item) continue;

      const isLiveDefence = comp.id === "technical_defence";
      let clampedLevel: 1 | 2 | 3 | 4 | null = null;

      if (!isLiveDefence && item.level !== null && item.level !== undefined) {
        const numeric = Math.round(Number(item.level));
        if (!Number.isNaN(numeric) && numeric >= 1) {
          clampedLevel = Math.min(4, Math.max(1, numeric)) as 1 | 2 | 3 | 4;
        }
      }

      sanitizedEvaluations[comp.id] = {
        level: clampedLevel,
        evidenceSummary: String(item.evidenceSummary || "").trim(),
        comment: String(item.comment || "").trim(),
      };
    }

    if (submissionId) {
      try {
        const auditUpdate: Record<string, any> = {
          lastAiPreAssessmentAt: new Date().toISOString(),
          lastAiPreAssessedBy: callerUid,
          lastAiModelUsed: completion.modelUsed,
        };
        if (scopeId) {
          auditUpdate[`aiScopeAudits.${scopeId}`] = {
            auditedAt: new Date().toISOString(),
            auditedBy: callerUid,
            scopeTitle: scopeTitle || effectiveTitle,
            modelUsed: completion.modelUsed,
          };
        }
        await db
          .collection("learner_submissions")
          .doc(submissionId)
          .set(auditUpdate, { merge: true });
      } catch (auditErr) {
        console.warn("Non-blocking AI audit timestamp write failed:", auditErr);
      }
    }

    return {
      summary: `${parsed.summary || "SECAM AI pre-assessment completed."} (Model: ${completion.modelUsed})`,
      evaluations: sanitizedEvaluations,
      tailoredDefenceQuestions: Array.isArray(parsed.tailoredDefenceQuestions)
        ? parsed.tailoredDefenceQuestions.slice(0, 6)
        : [],
    };
  },
);

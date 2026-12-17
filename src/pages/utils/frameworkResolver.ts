// src/utils/frameworkResolver.ts

export interface FrameworkContext {
  submission?: any;
  assessment?: any;
  cohort?: any;
  programme?: any;
}

export const resolveAutoDetectedSecam = ({
  submission,
  assessment,
  cohort,
  programme,
}: FrameworkContext): boolean => {
  const explicitSecam = Boolean(
    submission?.isBootcamp === true ||
    submission?.framework === "secam" ||
    assessment?.isBootcamp === true ||
    assessment?.framework === "secam" ||
    cohort?.isBootcamp === true ||
    cohort?.framework === "secam" ||
    programme?.isBootcamp === true ||
    programme?.framework === "secam",
  );
  if (explicitSecam) return true;

  const modCode = String(
    submission?.moduleNumber || assessment?.moduleInfo?.moduleNumber || "",
  );
  const explicitQcto = Boolean(
    submission?.framework === "qcto" ||
    assessment?.framework === "qcto" ||
    cohort?.framework === "qcto" ||
    programme?.framework === "qcto" ||
    Boolean(programme?.saqaId || assessment?.moduleInfo?.saqaId) ||
    /-(KM|PM|WM)-/i.test(modCode),
  );
  if (explicitQcto) return false;

  return /bootcamp|secam/i.test(
    `${cohort?.name || ""} ${programme?.name || ""} ${assessment?.moduleInfo?.moduleName || ""}`,
  );
};

export const resolveIsSecam = (ctx: FrameworkContext): boolean => {
  // Explicit staff selection on the submission always wins (true = SECAM, false = Standard QCTO)
  if (typeof ctx.submission?.secamOverride === "boolean") {
    return ctx.submission.secamOverride;
  }
  return resolveAutoDetectedSecam(ctx);
};

// src/pages/LearnerPortal/LearnerContentHub/LearningFlow.tsx
import React, { useRef, useState } from "react";
import "./LearnerContentHub.css";

const ICONS: Record<string, string> = {
    play: "M8 5v14l11-7z",
    quiz: "M9 9a3 3 0 1 1 4.5 2.6c-.9.6-1.5 1.1-1.5 2.4M12 18h.01",
    exam: "M12 3l2.6 5.3 5.9.9-4.3 4.1 1 5.8L12 16.3 6.8 19.1l1-5.8L3.5 9.2l5.9-.9z",
    lock: "M12 15v2m-6 4h12a2 2 0 002-2v-6a2 2 0 00-2-2H6a2 2 0 00-2 2v6a2 2 0 002 2zm10-10V7a4 4 0 00-8 0v4h8z",
    check: "M5 13l4 4L19 7",
    clock: "M12 7v5l3 2M12 21a9 9 0 100-18 9 9 0 000 18z",
    alert: "M12 8v5m0 3h.01",
    calendar: "M8 3v3m8-3v3M4 9h16M5 5h14a1 1 0 011 1v13a1 1 0 01-1 1H5a1 1 0 01-1-1V6a1 1 0 011-1z",
};

export interface Stage {
    key: string;
    label: string;
    hint: string;
    icon: "play" | "quiz" | "exam";
    from: string;
    to: string;
    title: string;
    body: string;
    cta: string;
    isLocked?: boolean;
    dueDateLabel?: string;
    isOverdue?: boolean;
}

export type StageStatus = "todo" | "done" | "failed" | "pending";

export const DEFAULT_STAGES: Stage[] = [
    {
        key: "watch",
        label: "Watch",
        hint: "Video & lesson content",
        icon: "play",
        from: "#0284c7",
        to: "#6366f1",
        title: "Learn the lesson material",
        body: "Watch the lesson and follow the material at your own pace. Rewind, skip ahead, or come back any time.",
        cta: "Resume lesson",
        isLocked: false
    },
    {
        key: "quiz",
        label: "Knowledge check",
        hint: "AI audio check",
        icon: "quiz",
        from: "#4f46e5",
        to: "#ec4899",
        title: "In-lesson verification check",
        body: "Answer the verification prompt. It is a quick check on what you just learned, and you can retry if needed.",
        cta: "Start knowledge check",
        isLocked: true
    },
    {
        key: "exam",
        label: "Assessment",
        hint: "SETA / QCTO exam",
        icon: "exam",
        from: "#7c3aed",
        to: "#f59e0b",
        title: "Formal examination module",
        body: "The accredited examination module. Review the pre-flight overview so you know what to expect before you submit.",
        cta: "Open exam overview",
        isLocked: true
    }
];

const Icon: React.FC<{ name: string; size?: number; fill?: boolean }> = ({ name, size = 18, fill }) => (
    <svg
        viewBox="0 0 24 24"
        width={size}
        height={size}
        fill={(fill ?? (name === "play" || name === "exam")) ? "currentColor" : "none"}
        stroke="currentColor"
        strokeWidth="2"
        strokeLinecap="round"
        strokeLinejoin="round"
        aria-hidden="true"
    >
        <path d={ICONS[name] || ICONS.play} />
    </svg>
);

export interface LearningFlowProps {
    stages?: Stage[];
    statuses?: Record<string, StageStatus>;
    selected?: number;
    onSelect?: (index: number, stage: Stage) => void;
    onAction?: (stage: Stage) => void;
}

export default function LearningFlow({
    stages = DEFAULT_STAGES,
    statuses = {},
    selected,
    onSelect,
    onAction
}: LearningFlowProps) {
    const [inner, setInner] = useState(0);
    const sel = selected ?? inner;
    const prev = useRef(sel);
    const dir = sel >= prev.current ? "fwd" : "back";

    const pick = (i: number) => {
        if (stages[i]?.isLocked) return;
        prev.current = sel;
        setInner(i);
        onSelect?.(i, stages[i]);
    };

    // Arrow keys move between unlocked steps
    const handleKey = (e: React.KeyboardEvent) => {
        if (e.key !== "ArrowRight" && e.key !== "ArrowLeft") return;
        const step = e.key === "ArrowRight" ? 1 : -1;
        let i = sel + step;
        while (i >= 0 && i < stages.length && stages[i]?.isLocked) i += step;
        if (i >= 0 && i < stages.length) {
            e.preventDefault();
            pick(i);
        }
    };

    const cur = stages[sel] || stages[0];
    const n = stages.length;
    const curStatus = statuses[cur.key] || "todo";
    const doneCount = stages.filter((s) => statuses[s.key] === "done").length;
    const curDueClass =
        curStatus === "done" ? "is-done" : cur.isOverdue ? "is-late" : "";

    return (
        <section className="cfl" style={{ "--accent": cur.from } as React.CSSProperties}>
            {/* STEP ROW */}
            <div className="cfl-row" role="tablist" aria-label="Lesson requirements" onKeyDown={handleKey}>
                {stages.map((s, i) => {
                    const st = statuses[s.key] || "todo";
                    const on = i === sel;
                    const locked = Boolean(s.isLocked);
                    const late = Boolean(s.isOverdue && st !== "done");

                    return (
                        <button
                            key={s.key}
                            type="button"
                            role="tab"
                            aria-selected={on}
                            aria-disabled={locked}
                            tabIndex={on ? 0 : -1}
                            className={[
                                "cfl-step",
                                on ? "is-on" : "",
                                `is-${st}`,
                                locked ? "is-locked" : "",
                                i === 0 ? "is-first" : ""
                            ].filter(Boolean).join(" ")}
                            style={{ "--f": s.from, zIndex: on ? n + 1 : n - i } as React.CSSProperties}
                            onClick={() => pick(i)}
                        >
                            <span className="cfl-ico">
                                <Icon name={locked ? "lock" : s.icon} />
                            </span>

                            <span className="cfl-txt">
                                <b>{s.label}</b>
                                <small>{locked && !s.dueDateLabel ? "Complete the previous step" : s.hint}</small>
                                {s.dueDateLabel && (
                                    <span className={`cfl-due ${st === "done" ? "is-done" : late ? "is-late" : ""}`}>
                                        {st === "done" && <Icon name="check" size={10} />}
                                        {s.dueDateLabel}
                                    </span>
                                )}
                            </span>

                            <span className={`cfl-state is-${locked ? "locked" : st}`} aria-label={locked ? "locked" : st}>
                                {locked ? <Icon name="lock" size={12} />
                                    : st === "done" ? <Icon name="check" size={13} />
                                        : st === "failed" ? <Icon name="alert" size={13} />
                                            : st === "pending" ? <Icon name="clock" size={13} />
                                                : i + 1}
                            </span>
                        </button>
                    );
                })}
            </div>

            {/* SEGMENTED TRACK */}
            <div className="cfl-track" aria-hidden="true">
                {stages.map((s, i) => {
                    const st = statuses[s.key] || "todo";
                    return (
                        <i
                            key={s.key}
                            className={`${st === "done" ? "is-done" : ""} ${i === sel ? "is-on" : ""}`}
                            style={{ "--f": s.from } as React.CSSProperties}
                        />
                    );
                })}
            </div>

            {/* DETAIL PANEL */}
            <div key={sel} className={`cfl-panel ${dir}`}>
                <div className="cfl-panel__main">
                    <div className="cfl-panel__meta">
                        <span>{doneCount} of {n} requirements completed</span>
                        {cur.dueDateLabel && (
                            <span className={`cfl-due cfl-due--panel ${curDueClass}`}>
                                <Icon name="calendar" size={11} /> {cur.dueDateLabel}
                            </span>
                        )}
                    </div>
                    <h3>{cur.title}</h3>
                    <p>{cur.body}</p>
                </div>

                <button
                    type="button"
                    className="cfl-cta"
                    onClick={() => onAction?.(cur)}
                    disabled={cur.isLocked}
                >
                    {curStatus === "failed" && !cur.isLocked ? "Retry check" : cur.cta}
                </button>
            </div>
        </section>
    );
}
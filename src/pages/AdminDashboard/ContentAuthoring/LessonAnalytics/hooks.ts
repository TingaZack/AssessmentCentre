// src/pages/AdminDashboard/ContentAuthoring/LessonAnalytics/hooks.ts
import { useEffect, useMemo, useRef, useState } from "react";
import {
  collection,
  onSnapshot,
  query,
  where,
  type FirestoreError,
} from "firebase/firestore";
import { db } from "../../../../lib/firebase";
import { chunk } from "./utils";

/** Firestore `in` operator hard limit. */
const FIRESTORE_IN_LIMIT = 30;

/**
 * Micro-delay before attaching listeners so rapid prop transitions (e.g. clicking Next/Prev
 * across lessons) let Firestore cleanly send REMOVE_TARGET before ADD_TARGET, avoiding the
 * WatchChangeAggregator target-version (-1) assertion in Firebase JS SDK 12.x.
 */
const SUBSCRIBE_DEBOUNCE_MS = 40;

export interface ChunkedQueryOptions {
  /** Set to false to pause subscriptions without unmounting the hook. Defaults to true. */
  enabled?: boolean;
  /** Custom debounce in ms before attaching listeners. Defaults to 40ms. */
  debounceMs?: number;
}

export interface ChunkedQueryResult<T> {
  data: T[];
  loading: boolean;
  error: FirestoreError | null;
}

/**
 * Production-safe, real-time Firestore listener supporting arbitrary-length ID lists.
 *
 * - Normalizes, deduplicates, and sorts `values` so array order or duplicate IDs never trigger re-subscriptions.
 * - Uses `==` for single-value chunks and `in` (max 30) for multi-value chunks.
 * - Debounces listener attachment to prevent Firestore WebChannel watch-stream race conditions.
 * - Guards against stale closures and unmounted state updates.
 */
export function useChunkedQuery<T extends { id?: string }>(
  collectionName: string,
  field: string,
  values: readonly string[],
  options: ChunkedQueryOptions = {},
): ChunkedQueryResult<T> {
  const { enabled = true, debounceMs = SUBSCRIBE_DEBOUNCE_MS } = options;

  const [data, setData] = useState<T[]>([]);
  const [loading, setLoading] = useState<boolean>(false);
  const [error, setError] = useState<FirestoreError | null>(null);

  // Canonicalize keys: strip empty strings, deduplicate, and sort deterministically
  const normalizedValues = useMemo(() => {
    if (!enabled || !values || values.length === 0) return [];
    return Array.from(
      new Set(
        values.filter(
          (v): v is string => typeof v === "string" && v.trim().length > 0,
        ),
      ),
    ).sort();
  }, [enabled, values]);

  const signature = normalizedValues.join("|");
  const valuesRef = useRef<string[]>(normalizedValues);
  valuesRef.current = normalizedValues;

  useEffect(() => {
    const ids = valuesRef.current;

    if (!enabled || !collectionName || !field || ids.length === 0) {
      setData([]);
      setError(null);
      setLoading(false);
      return;
    }

    let isDisposed = false;
    let unsubs: Array<() => void> = [];

    setLoading(true);
    setError(null);

    const timer = window.setTimeout(() => {
      if (isDisposed) return;

      const groups = chunk(ids, FIRESTORE_IN_LIMIT);
      const buckets: T[][] = groups.map(() => []);
      const settled = new Set<number>();

      const markSettled = (index: number) => {
        settled.add(index);
        if (!isDisposed && settled.size === groups.length) {
          setLoading(false);
        }
      };

      unsubs = groups.map((groupIds, idx) => {
        const constraint =
          groupIds.length === 1
            ? where(field, "==", groupIds[0])
            : where(field, "in", groupIds);

        const q = query(collection(db, collectionName), constraint);

        return onSnapshot(
          q,
          (snap) => {
            if (isDisposed) return;
            buckets[idx] = snap.docs.map(
              (d) => ({ id: d.id, ...d.data() }) as unknown as T,
            );
            setData(buckets.flat());
            markSettled(idx);
          },
          (err) => {
            if (isDisposed) return;
            console.warn(
              `[useChunkedQuery] ${collectionName} (${field}) error:`,
              err.code,
              err.message,
            );
            buckets[idx] = [];
            setData(buckets.flat());
            setError(err);
            markSettled(idx);
          },
        );
      });
    }, debounceMs);

    return () => {
      isDisposed = true;
      window.clearTimeout(timer);
      unsubs.forEach((unsub) => {
        try {
          unsub();
        } catch {
          // Swallow SDK teardown errors when stream is already closing
        }
      });
    };
  }, [collectionName, field, signature, enabled, debounceMs]);

  return { data, loading, error };
}

// src/hooks/useStickyDockOffset.ts

import { useEffect, useRef, useState } from "react";

export function useStickyDockOffset() {
  const dockRef = useRef<HTMLDivElement | null>(null);
  const [dockHeight, setDockHeight] = useState<number>(112);

  useEffect(() => {
    const el = dockRef.current;
    if (!el) return;

    const updateHeight = () => {
      setDockHeight(Math.round(el.getBoundingClientRect().height));
    };

    updateHeight();

    const observer = new ResizeObserver(() => updateHeight());
    observer.observe(el);
    window.addEventListener("resize", updateHeight);

    return () => {
      observer.disconnect();
      window.removeEventListener("resize", updateHeight);
    };
  }, []);

  return {
    dockRef,
    panelStyle: {
      ["--do-dock-offset" as any]: `${dockHeight}px`,
    } as React.CSSProperties,
  };
}

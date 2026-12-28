'use client';

import { useEffect, useRef, type ReactNode } from 'react';

/**
 * The bars below the header. The main page is fixed to the window, so it
 * learns their height through `--notices-height` and starts below them.
 */
export function Notices({ children }: Readonly<{ children: ReactNode }>) {
  const bars = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const element = bars.current;
    if (!element) return;
    const root = document.documentElement.style;
    const observer = new ResizeObserver(() => root.setProperty('--notices-height', `${element.offsetHeight}px`));
    observer.observe(element);
    return () => {
      observer.disconnect();
      root.removeProperty('--notices-height');
    };
  }, []);

  return (
    <div ref={bars} className="safe-x w-full">
      {children}
    </div>
  );
}

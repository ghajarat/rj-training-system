// Width of an element in CSS pixels, kept up to date as it resizes.
// Charts draw at their real width (not a scaled viewBox), so text stays the
// same size on a phone and on a desktop.
//
//   const [ref, width] = useElementWidth();
//   <div ref={ref}>…draw with width…</div>
import { useEffect, useRef, useState } from 'react';

export default function useElementWidth(fallback = 600) {
  const ref = useRef(null);
  const [width, setWidth] = useState(fallback);

  useEffect(() => {
    const el = ref.current;
    if (!el || typeof ResizeObserver === 'undefined') return undefined;
    const observer = new ResizeObserver(([entry]) => {
      const next = Math.round(entry.contentRect.width);
      if (next > 0) setWidth(next);
    });
    observer.observe(el);
    return () => observer.disconnect();
  }, []);

  return [ref, width];
}

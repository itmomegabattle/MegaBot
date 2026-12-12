import { useEffect, useRef } from 'react';

// Refresh only visible screens; callers retain their existing request/owner guards.
export function useVisibleRefresh(refresh: () => void) {
  const latest = useRef(refresh); latest.current = refresh;
  useEffect(() => {
    const run = () => { if (!document.hidden && navigator.onLine !== false) latest.current(); };
    const timer = setInterval(run, 10_000);
    window.addEventListener('focus', run);
    window.addEventListener('online', run);
    document.addEventListener('visibilitychange', run);
    return () => {
      clearInterval(timer);
      window.removeEventListener('focus', run);
      window.removeEventListener('online', run);
      document.removeEventListener('visibilitychange', run);
    };
  }, []);
}

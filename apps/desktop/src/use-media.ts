import { useEffect, useState } from 'react';

/** Whether a CSS media query matches right now, and keeps matching as the window changes. */
export function useMedia(query: string): boolean {
  const [matches, setMatches] = useState(() => typeof matchMedia !== 'undefined' && matchMedia(query).matches);
  useEffect(() => {
    if (typeof matchMedia === 'undefined') return;
    const mq = matchMedia(query);
    const on = () => setMatches(mq.matches);
    on();
    mq.addEventListener('change', on);
    return () => mq.removeEventListener('change', on);
  }, [query]);
  return matches;
}

/** The phone layout: five tabs at the bottom and the workspace in a header. */
export const PHONE = '(max-width: 719px)';

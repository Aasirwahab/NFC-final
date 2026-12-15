'use client';

import { createContext, startTransition, useContext, useOptimistic, type ReactNode } from 'react';
import { useRouter } from 'next/navigation';
import { repThemeCookie, type RepTheme } from '@/lib/rep/theme';

const RepThemeContext = createContext<{
  theme: RepTheme;
  selectTheme: (theme: RepTheme) => void;
} | null>(null);

export function RepThemeShell({
  initialTheme,
  className,
  children,
}: {
  initialTheme: RepTheme;
  className: string;
  children: ReactNode;
}) {
  const router = useRouter();
  const [theme, setOptimisticTheme] = useOptimistic(initialTheme);

  function selectTheme(option: RepTheme) {
    if (option === theme) return;
    document.cookie = repThemeCookie(option, window.location.protocol === 'https:');
    startTransition(() => {
      setOptimisticTheme(option);
      router.refresh();
    });
  }

  return (
    <RepThemeContext.Provider value={{ theme, selectTheme }}>
      <div data-rep-shell data-theme={theme} className={className}>
        {children}
      </div>
    </RepThemeContext.Provider>
  );
}

export function useRepTheme() {
  const value = useContext(RepThemeContext);
  if (!value) throw new Error('The theme picker requires a rep theme shell.');
  return value;
}

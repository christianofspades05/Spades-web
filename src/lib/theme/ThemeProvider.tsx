import { createContext, useContext, useEffect, useState } from 'react'

type Theme = 'light' | 'dark'

interface ThemeContextValue {
  theme: Theme
  toggleTheme: () => void
}

const ThemeContext = createContext<ThemeContextValue | null>(null)

const STORAGE_KEY = 'theme'

function applyThemeClass(theme: Theme) {
  const d = document.documentElement
  // While the Christmas season is live the storefront is always dark (see
  // lib/theme/seasonal.ts); the stored choice applies again afterwards.
  d.classList.toggle(
    'dark',
    theme === 'dark' || d.getAttribute('data-season') === 'christmas',
  )
}

/**
 * Storefront-only theme toggle. Defaults to 'light' on both server and first
 * client render (so hydration always matches) — the actual dark/light paint
 * is handled by a blocking inline script in __root.tsx that runs before
 * hydration, so there's no flash even though this state starts as 'light'.
 * The effect below syncs this context's state to match what that script
 * already applied: an explicit stored preference if there is one, otherwise
 * `defaultTheme` (the current brand's out-of-the-box theme — see
 * StorefrontScope.defaultTheme in server/storefront/domain.ts).
 */
export function ThemeProvider({
  children,
  defaultTheme,
}: {
  children: React.ReactNode
  defaultTheme: Theme
}) {
  const [theme, setTheme] = useState<Theme>('light')

  useEffect(() => {
    const stored = localStorage.getItem(STORAGE_KEY)
    const resolved =
      stored === 'dark' || stored === 'light' ? stored : defaultTheme
    setTheme(resolved)
    // Re-apply the class, not just the state: React 19 resets <html>'s
    // attributes to its own props while hydrating, which wipes the `dark`
    // class the inline script in __root.tsx added before hydration.
    applyThemeClass(resolved)
  }, [defaultTheme])

  function toggleTheme() {
    setTheme((prev) => {
      const next = prev === 'dark' ? 'light' : 'dark'
      localStorage.setItem(STORAGE_KEY, next)
      applyThemeClass(next)
      return next
    })
  }

  return (
    <ThemeContext.Provider value={{ theme, toggleTheme }}>
      {children}
    </ThemeContext.Provider>
  )
}

export function useTheme(): ThemeContextValue {
  const ctx = useContext(ThemeContext)
  if (!ctx) throw new Error('useTheme must be used within a ThemeProvider')
  return ctx
}

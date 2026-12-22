// Before painting (a file, not inline, so the CSP allows only 'self'): dark mode, so there is
// no flash. The same key as src/ui/theme.ts.
try {
  const theme = localStorage.getItem('pos-theme')
  if (theme === 'dark' || (theme !== 'light' && matchMedia('(prefers-color-scheme: dark)').matches))
    document.documentElement.classList.add('dark')
} catch {}

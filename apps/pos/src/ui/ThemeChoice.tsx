import { Button } from './Button'
import { Icon, type IconName } from './icons'
import { Group, Option } from './Options'
import { type Theme, useTheme } from './theme'

// Light, dark or «según el equipo» (owner, closing of phase 1): by default the app follows the
// device's light or dark mode (`prefers-color-scheme`); each device can fix one by hand. The
// printed paper does not change.

export const THEMES: { theme: Theme; icon: IconName; text: string }[] = [
  { theme: 'system', icon: 'contrast', text: 'Según el equipo' },
  { theme: 'light', icon: 'sun', text: 'Claro' },
  { theme: 'dark', icon: 'moon', text: 'Oscuro' },
]

const next = (t: Theme): Theme =>
  THEMES[(THEMES.findIndex((x) => x.theme === t) + 1) % THEMES.length]?.theme ?? 'system'

/** The three choices, for the menu and the settings. */
export function ThemeChoice({ className = '' }: { className?: string }) {
  const { theme, select } = useTheme()
  return (
    <Group label="Modo de pantalla" single className={`flex flex-col gap-2 ${className}`}>
      <p className="font-semibold">Modo de pantalla</p>
      <div className="flex flex-wrap gap-2">
        {THEMES.map((t) => (
          <Option key={t.theme} radio selected={theme === t.theme} onChoose={() => select(t.theme)}>
            {t.text}
          </Option>
        ))}
      </div>
    </Group>
  )
}

/**
 * One button in the header that goes through the three: its icon is the current one and its name
 * says it in words (the icon is never alone).
 */
export function ThemeButton({ withText = false }: { withText?: boolean }) {
  const { theme, select } = useTheme()
  const current = THEMES.find((t) => t.theme === theme) ?? THEMES[0]
  const label = `Modo de pantalla: ${current?.text.toLowerCase()}. Toca para cambiar`
  // On a wide screen (register, kitchen tablet) the name shows next to the icon; on a narrow one
  // it is read by the screen reader and shown on hover (UX review).
  return (
    <Button
      variant="ghost"
      title={label}
      onClick={() => select(next(theme))}
      className={withText ? 'justify-start px-3 font-medium whitespace-nowrap' : ''}
    >
      <Icon name={current?.icon ?? 'contrast'} className="size-5 shrink-0" />
      <span className={withText ? '' : 'max-lg:sr-only'}>
        {`Modo: ${current?.text.toLowerCase()}`}
      </span>
    </Button>
  )
}

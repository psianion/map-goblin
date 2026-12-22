import type { ReactElement } from 'react'
import { IconKeyButton, Tooltip, TooltipContent, TooltipTrigger, useTheme } from '@dnd/ui'
import { Moon, Sun } from '@dnd/ui/icons'

/** A floating studio surface, the same as @dnd/ui's FloatBox, for elements that aren't divs. */
export const FLOAT = 'rounded-float border border-line bg-panel text-text shadow-e'
/** Measures: sizes, counts, hex values, times. */
export const MONO = 'font-mono text-[11px] leading-[1.3] text-text-3 tabular-nums'

/** An icon-only control and its name, shown on hover and on keyboard focus. */
export function Tip({ label, children }: { label: string; children: ReactElement }) {
  return (
    <Tooltip>
      <TooltipTrigger render={children} />
      <TooltipContent>{label}</TooltipContent>
    </Tooltip>
  )
}

export function ThemeToggle({ className }: { className?: string }) {
  const [theme, toggle] = useTheme()
  const label = theme === 'dark' ? 'Light mode' : 'Dark mode'
  return <Tip label={label}><IconKeyButton icon={theme === 'dark' ? Sun : Moon} label={label} className={className} onClick={() => toggle()} /></Tip>
}

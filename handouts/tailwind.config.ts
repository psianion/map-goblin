import type { Config } from 'tailwindcss'
import preset from '@dnd/ui/tailwind-preset'

// The studio uses the @dnd/ui preset; the content globs include the package so the
// classes its primitives and components use make it into the build. The card itself is
// styled by src/sheet.css, not by Tailwind.
export default {
  presets: [preset],
  content: ['./index.html', './src/**/*.{ts,tsx}', '../packages/ui/src/**/*.{ts,tsx}'],
} satisfies Config

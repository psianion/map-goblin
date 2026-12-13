import {
  Button,
  DropdownMenu,
  DropdownMenuCheckboxItem,
  DropdownMenuContent,
  DropdownMenuGroup,
  DropdownMenuLabel,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuSeparator,
  DropdownMenuShortcut,
  DropdownMenuTrigger,
  applyTheme,
  readThemeChoice,
  useTheme,
  type ThemeChoice,
} from '@dnd/ui';
import { Eye } from '@dnd/ui/icons';
import { useStore } from '@dnd/core/src/store/store';
import { SoundSettings } from '../../modules/sound/SoundSettings';
import { useTableShell } from '../tableShell';
import { UI_SCALES, applyUiScale, useUiScale, type UiScale } from '../uiScale';
import { applyPictureChoice, usePictureChoice, type PictureChoice } from '../../renderer/pictureQuality';

const THEMES: { value: ThemeChoice; label: string }[] = [
  { value: 'light', label: 'Light' },
  { value: 'dark', label: 'Dark' },
  { value: 'system', label: 'System' },
];

const PICTURES: { value: PictureChoice; label: string }[] = [
  { value: 'auto', label: 'Auto' },
  { value: 'sharp', label: 'Sharp' },
  { value: 'fast', label: 'Fast' },
  { value: 'low', label: 'Low' },
];

/** The View menu, top right: theme (light by default, dark one click away), UI scale, picture, sound, grid, diagnostics. */
/** The keys a slider moves on, which the menu would otherwise take for its own navigation. */
const SLIDER_KEYS = new Set(['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown', 'Home', 'End', 'PageUp', 'PageDown']);

export function ViewMenu() {
  // Subscribes, so the radio follows a change made anywhere.
  useTheme();
  const choice = readThemeChoice();
  const scale = useUiScale();
  const picture = usePictureChoice();
  const grid = useStore((s) => s.grid.visible);
  const diagnostics = useTableShell((s) => s.diagnostics);
  return (
    <DropdownMenu>
      <DropdownMenuTrigger
        render={
          <Button variant="ghost" size="sm" className="h-8 gap-1.5 px-2.5 text-xs" data-testid="view-menu">
            <Eye aria-hidden strokeWidth={1.75} className="size-4" />
            View
          </Button>
        }
      />
      <DropdownMenuContent align="end">
        <DropdownMenuGroup>
          <DropdownMenuLabel>Theme</DropdownMenuLabel>
          <DropdownMenuRadioGroup value={choice} onValueChange={(v) => applyTheme(v as ThemeChoice)}>
            {THEMES.map((t) => (
              <DropdownMenuRadioItem closeOnClick key={t.value} value={t.value} data-testid={`theme-${t.value}`}>
                {t.label}
              </DropdownMenuRadioItem>
            ))}
          </DropdownMenuRadioGroup>
        </DropdownMenuGroup>
        <DropdownMenuSeparator />
        <DropdownMenuGroup>
          <DropdownMenuLabel>UI scale</DropdownMenuLabel>
          <DropdownMenuRadioGroup value={String(scale)} onValueChange={(v) => applyUiScale(Number(v) as UiScale)}>
            {UI_SCALES.map((s) => (
              <DropdownMenuRadioItem closeOnClick key={s} value={String(s)} data-testid={`ui-scale-${s}`}>
                {s}%
              </DropdownMenuRadioItem>
            ))}
          </DropdownMenuRadioGroup>
        </DropdownMenuGroup>
        <DropdownMenuSeparator />
        <DropdownMenuGroup>
          <DropdownMenuLabel>Picture</DropdownMenuLabel>
          <DropdownMenuRadioGroup value={picture} onValueChange={(v) => applyPictureChoice(v as PictureChoice)}>
            {PICTURES.map((p) => (
              <DropdownMenuRadioItem closeOnClick key={p.value} value={p.value} data-testid={`picture-${p.value}`}>
                {p.label}
              </DropdownMenuRadioItem>
            ))}
          </DropdownMenuRadioGroup>
        </DropdownMenuGroup>
        <DropdownMenuSeparator />
        <DropdownMenuGroup>
          <DropdownMenuLabel>Sound</DropdownMenuLabel>
          {/* The menu's own arrow keys would take the sliders' presses; Escape and Tab still reach the menu. */}
          <div className="px-2 pb-1.5" onKeyDown={(e) => SLIDER_KEYS.has(e.key) && e.stopPropagation()}>
            <SoundSettings />
          </div>
        </DropdownMenuGroup>
        <DropdownMenuSeparator />
        <DropdownMenuCheckboxItem
          checked={grid}
          data-testid="view-grid"
          onCheckedChange={(v) => useStore.getState().setGridVisible(v)}
        >
          Grid
        </DropdownMenuCheckboxItem>
        <DropdownMenuCheckboxItem
          checked={diagnostics}
          data-testid="view-diagnostics"
          onCheckedChange={() => useTableShell.getState().toggleDiagnostics()}
        >
          Diagnostics<DropdownMenuShortcut>Shift+D</DropdownMenuShortcut>
        </DropdownMenuCheckboxItem>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

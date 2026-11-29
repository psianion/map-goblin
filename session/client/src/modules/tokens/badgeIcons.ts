// Each badge's Lucide icon, the same family and the same picks the map's glyphs are painted from
// (`tokenGlyphs.ts`), for the DOM surfaces.

import {
  ArrowDownToLine,
  Ban,
  BatteryLow,
  Bed,
  Brain,
  CircleDashed,
  EarOff,
  EyeOff,
  FlaskRound,
  Ghost,
  Grab,
  Heart,
  HeartCrack,
  Lasso,
  Mountain,
  Snowflake,
  Zap,
  type LucideIcon,
} from '@dnd/ui/icons';
import type { BadgeKey } from './tokenMarks';

export const BADGE_ICON: Record<BadgeKey, LucideIcon> = {
  down: HeartCrack,
  unconscious: Bed,
  petrified: Mountain,
  paralyzed: Snowflake,
  stunned: Zap,
  incapacitated: Ban,
  concentrating: Brain,
  restrained: Lasso,
  grappled: Grab,
  prone: ArrowDownToLine,
  blinded: EyeOff,
  frightened: Ghost,
  charmed: Heart,
  poisoned: FlaskRound,
  deafened: EarOff,
  invisible: CircleDashed,
  exhaustion: BatteryLow,
};

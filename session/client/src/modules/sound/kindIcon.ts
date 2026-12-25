import { Flame, Music, Zap, type LucideIcon } from '@dnd/ui/icons';
import type { SoundEntry } from './catalogue';

export const KIND_ICON: Record<SoundEntry['kind'], LucideIcon> = { music: Music, loop: Flame, once: Zap };

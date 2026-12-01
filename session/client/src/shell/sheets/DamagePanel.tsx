// "Apply to…" (DM only): what a rolled line carried, by type, each with its own Half and Double,
// and the token it lands on (the selection to begin with, changeable). Damage and healing go
// through `tokens.damage` and `tokens.heal`; temporary hit points through the token's hit points.

import { useMemo, useState } from 'react';
import { Chip, IconKeyButton, PanelHeader, PrimaryButton, SecondaryButton, Seg, SelectRow } from '@dnd/ui';
import { X } from '@dnd/ui/icons';
import type { TokensState } from '@dnd/mechanics/tokens';
import { applyDamage, applyHealing, changed, damageGroups, healingOf, type Change } from '../../modules/rolls/applyDamage';
import { rollLabel } from '../../modules/rolls/rollKinds';
import { useTokenInteraction } from '../../modules/tokens/drag';
import { sceneTokens } from '../../modules/tokens/play';
import { useModuleState, useSessionStore } from '../../session/store';
import type { Entry } from '../logFeed';

type Mode = 'damage' | 'healing';

export function DamagePanel({ entry, onClose }: { entry: Entry; onClose: () => void }) {
  const roll = entry.sheet;
  const tokens = useModuleState<TokensState>('tokens');
  const sceneId = useSessionStore((s) => s.session?.activeSceneId ?? null);
  const pooled = useMemo(() => sceneTokens(tokens, sceneId).filter((t) => t.hp), [tokens, sceneId]);
  const groups = useMemo(() => damageGroups(roll?.damage ?? []), [roll]);
  const { heal, temp } = useMemo(() => healingOf(roll?.damage ?? []), [roll]);
  const hasHealing = heal > 0 || temp > 0;
  const [mode, setMode] = useState<Mode>(groups.length > 0 ? 'damage' : 'healing');
  const [changes, setChanges] = useState<Record<string, Change | undefined>>({});
  // The selection when the panel opened; the DM can move it to any token with hit points.
  const [chosen, setChosen] = useState<{ ids: string[]; selected: boolean }>(() => {
    const picked = useTokenInteraction.getState().selectedIds.filter((id) => pooled.some((t) => t.id === id));
    return { ids: picked, selected: picked.length > 0 };
  });
  if (!roll) return null;

  const targets = pooled.filter((t) => chosen.ids.includes(t.id));
  const source = `${roll.character ?? roll.player}'s ${rollLabel(roll) ?? entry.title ?? 'roll'}`;
  const amounts = groups.map((g) => ({ ...g, now: changed(g.amount, changes[g.type]) }));
  const total = amounts.reduce((sum, g) => sum + g.now, 0);
  const note = amounts.flatMap((g) => (changes[g.type] ? [`${g.type} ${changes[g.type] === 'half' ? 'halved' : 'doubled'}`] : [])).join(', ');
  const toggle = (type: string, change: Change) => setChanges((c) => ({ ...c, [type]: c[type] === change ? undefined : change }));

  const who = targets.length === 0 ? 'No token chosen' : targets.length === 1 ? targets[0].name : `${targets.length} tokens`;
  const where = targets.length === 1 && targets[0].hp ? `${chosen.selected ? 'Selected on the map' : 'Chosen'}, ${targets[0].hp.current}/${targets[0].hp.max} HP` : chosen.selected ? 'Selected on the map' : 'Pick the token it lands on';
  const heals = heal > 0 && temp > 0 ? `Heal ${heal} and give ${temp} temporary` : heal > 0 ? `Heal ${heal}` : `Give ${temp} temporary hit points`;
  const go = () => {
    if (mode === 'damage') applyDamage(targets, total, { source, note });
    else applyHealing(targets, heal, temp, source);
    onClose();
  };

  return (
    <section className="flex flex-col border-t border-line" aria-label={`Apply ${source}`} data-testid="damage-panel">
      <PanelHeader path={['Apply']} title={source}>
        <IconKeyButton size={26} icon={X} label="Close" onClick={onClose} />
      </PanelHeader>
      <div className="flex flex-col gap-2.5 px-3 py-2.5">
        {groups.length > 0 && hasHealing && (
          <Seg
            aria-label="What to apply"
            value={mode}
            onValueChange={(v) => setMode(v as Mode)}
            options={[
              { value: 'damage', label: 'Damage', testId: 'apply-mode-damage' },
              { value: 'healing', label: 'Healing', testId: 'apply-mode-healing' },
            ]}
          />
        )}
        <div className="flex flex-col gap-0.5" data-testid="apply-target">
          <span className="text-sm font-medium text-text">{who}</span>
          <span className="text-xs text-text-3">{where}</span>
          <SelectRow
            label="Apply to"
            value={chosen.ids.length === 1 ? chosen.ids[0] : ''}
            options={[{ value: '', label: chosen.ids.length > 1 ? `${chosen.ids.length} selected` : 'Choose a token' }, ...pooled.map((t) => ({ value: t.id, label: t.name }))]}
            onValueChange={(id) => id && setChosen({ ids: [id], selected: false })}
          />
        </div>
        {mode === 'damage' ? (
          <div className="flex flex-col gap-1">
            {amounts.map((g) => (
              <div key={g.type} className="flex items-center gap-2 text-xs text-text-2" data-testid="apply-amount">
                <span className="min-w-0 flex-1">
                  <b className="font-mono font-semibold text-text">{g.now}</b> {g.type}
                  {changes[g.type] && <s className="ml-1 font-mono text-text-3">{g.amount}</s>}
                </span>
                <Chip pressed={changes[g.type] === 'half'} data-testid={`apply-half-${g.type}`} onPressedChange={() => toggle(g.type, 'half')}>
                  Half
                </Chip>
                <Chip pressed={changes[g.type] === 'double'} data-testid={`apply-double-${g.type}`} onPressedChange={() => toggle(g.type, 'double')}>
                  Double
                </Chip>
              </div>
            ))}
            <div className="flex items-center justify-between border-t border-line pt-1.5 text-xs text-text-2">
              <span>Total</span>
              <b className="font-mono text-sm text-text" data-testid="apply-total">
                {total}
              </b>
            </div>
          </div>
        ) : (
          <div className="flex flex-col gap-1 text-xs text-text-2">
            {heal > 0 && (
              <div className="flex items-center justify-between">
                <span>Heals</span>
                <b className="font-mono text-sm text-text" data-testid="apply-heal">
                  {heal}
                </b>
              </div>
            )}
            {temp > 0 && (
              <div className="flex items-center justify-between">
                <span>Temporary hit points</span>
                <b className="font-mono text-sm text-text" data-testid="apply-temp">
                  {temp}
                </b>
              </div>
            )}
          </div>
        )}
        <div className="flex justify-end gap-1.5">
          <SecondaryButton onClick={onClose}>Cancel</SecondaryButton>
          <PrimaryButton
            data-testid="apply-go"
            disabled={targets.length === 0 || (mode === 'damage' ? total < 1 : !hasHealing)}
            onClick={go}
          >
            {mode === 'damage' ? `Apply ${total} damage` : heals}
          </PrimaryButton>
        </div>
      </div>
    </section>
  );
}

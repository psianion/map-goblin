import { ActionRow, Caption, FloatBox, IconKeyButton, PanelHeader } from '@dnd/ui';
import { useStore } from '@/store/store';
import type { CardDef, Verb } from '@/editor/registry';
import { liveVerbs } from './model';
import { groupBySection, PANEL_BODY } from './sections';
import { CardField } from './SettingItems';

export function VerbButton({ verb }: { verb: Verb }) {
  const active = useStore((s) => verb.active?.(s) ?? false);
  const disabled = useStore((s) => verb.disabled?.(s) ?? false);
  // Off with a reason: still hovered and focused, so its tip can name it and say why; it does nothing.
  const explained = disabled && !!verb.disabledHint;
  const tip = explained ? `${verb.label}. ${verb.disabledHint}` : verb.label;
  return (
    <IconKeyButton
      size={26}
      icon={verb.icon}
      label={tip}
      shortcut={verb.key}
      danger={verb.danger}
      active={active || undefined}
      disabled={(disabled && !explained) || undefined}
      aria-disabled={explained || undefined}
      className={explained ? 'cursor-default opacity-[0.38] hover:bg-transparent hover:text-text-2' : undefined}
      data-tip={tip}
      data-tip-key={verb.key}
      data-tip-side="bottom"
      onClick={() => {
        if (!explained) verb.run(useStore);
      }}
    />
  );
}

/**
 * What is picked, in the slot: the kind's title with its layer, the verbs, then the
 * kind's fields under their captions. Fields read the object and write through the def.
 */
export function Card({ card, object, ids, layerName }: { card: CardDef; object: unknown; ids: readonly string[]; layerName: string | null }) {
  // Re-render on any store change so `when` and the verbs' state stay current, and on
  // node mode opening or closing, which fields such as a floor's Nodes follow.
  useStore((s) => s.selection);
  useStore((s) => s.tools.shapeNodeEditId);
  const title = (card.title as (o: unknown) => string)(object);
  // A field hidden for this object takes no room, and a section whose every field is hidden
  // takes its caption with it.
  const shown = card.fields.filter((f) => !f.visibleWhen || (f.visibleWhen as (o: unknown) => boolean)(object));
  const sections = groupBySection(shown);
  return (
    <FloatBox className="flex w-[272px] flex-col overflow-hidden p-0" data-testid="shell-card" data-kind={card.kind}>
      <PanelHeader path={['Selection']} title={title}>
        {layerName && (
          <span className="inline-flex h-[22px] items-center rounded-pill border border-line px-2.5 text-[10px] text-text-2">
            {layerName}
          </span>
        )}
      </PanelHeader>
      <ActionRow aria-label={`${title} actions`}>
        {liveVerbs(card.verbs).map((v) => (
          <VerbButton key={v.id} verb={v} />
        ))}
      </ActionRow>
      <div className={PANEL_BODY}>
        {sections.map((sec, i) => (
          <div key={sec.title ?? `s${i}`} className="flex flex-col gap-px" data-section={sec.title ?? ''}>
            {sec.title && <Caption className="mb-1.5">{sec.title}</Caption>}
            {sec.items.map((f) => (
              <CardField key={f.id} field={f} object={object} ids={ids} />
            ))}
          </div>
        ))}
      </div>
    </FloatBox>
  );
}

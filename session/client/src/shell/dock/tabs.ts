// The DM dock's nine tabs, one `registerDockTab` call each. A tab's owner replaces its stub
// by pointing that call at the real Body (and Strip, context, onMap); nothing else in the
// shell changes. Imported once, from GameTable.
import { BookOpen, Clapperboard, CloudFog, CloudSun, Dice5, Map as MapIcon, Swords, Users, Volume2 } from '@dnd/ui/icons';
import { registerDockTab } from './registry';
import { TokensTab } from '../../modules/tokens/TokensTab';
import { tokensContext } from '../../modules/tokens/play';
import { EncounterBody, EncounterStrip } from '../../modules/initiative/EncounterTab';
import { encounterContext, encounterOnMap } from '../../modules/initiative/encounterDock';
import { DiceBody, DiceStrip } from '../../modules/rolls/DiceTab';
import { useDiceContext } from '../../modules/rolls/dice';
import { watchFogBrush } from '../../modules/fog/brush';
import { FogBody } from '../../modules/fog/FogTab';
import { MapBody, MapStrip } from '../../modules/map/MapTab';
import { StoryBody, StoryStrip } from '../../modules/story/StoryTab';
import { WorldBody } from '../../modules/world/WorldTab';
import { ScenesBody, ScenesStrip } from '../../modules/scene/ScenesTab';
import { SoundBody, SoundStrip } from '../../modules/sound/SoundTab';
import { soundOnMap } from '../../modules/sound/soundOnMap';
import { useSessionStore } from '../../session/store';
import { mountFogOverlayWhenReady } from '../../modules/fog/FogOverlay';
import { mountLightsEditor } from '../../modules/lights/LightEditor';
import { mountCrossingInput } from '../../modules/crossings/crossingInput';
import { keepLabelChoice } from '../../modules/map/labelsPref';
import { mountWhenEngineReady } from '../../renderer/overlayLayer';

/** The Fog tab's overlay, and the watch that puts the brush down when its fog goes. */
const fogOnMap = (): (() => void) => {
  const downs = [mountFogOverlayWhenReady(), watchFogBrush()];
  return () => downs.forEach((down) => down());
};

/** The Map tab's overlays: light icons to click, the crossing picker on right-click, and the DM's own choice of map labels. */
const mapOnMap = (): (() => void) => {
  const downs = [mountWhenEngineReady(mountLightsEditor), mountCrossingInput(), keepLabelChoice()];
  return () => downs.forEach((down) => down());
};

/** "on Web Gallery": the live scene the tab is working on. */
const onScene = (): string | null => {
  const session = useSessionStore.getState().session;
  const name = session?.scenes.find((s) => s.id === session.activeSceneId)?.name;
  return name ? `on ${name}` : null;
};

registerDockTab({ id: 'fog', title: 'Fog', icon: CloudFog, key: '1', height: 'sm', layout: 'full', Body: FogBody, context: onScene, onMap: fogOnMap });
registerDockTab({ id: 'map', title: 'Map', icon: MapIcon, key: '2', Body: MapBody, Strip: MapStrip, context: onScene, onMap: mapOnMap });
registerDockTab({ id: 'tokens', title: 'Tokens', icon: Users, key: '3', layout: 'full', Body: TokensTab, context: tokensContext });
registerDockTab({ id: 'encounter', title: 'Encounter', icon: Swords, key: '4', Body: EncounterBody, Strip: EncounterStrip, context: encounterContext, onMap: encounterOnMap });
registerDockTab({ id: 'story', title: 'Story', icon: BookOpen, key: '5', Body: StoryBody, Strip: StoryStrip });
registerDockTab({ id: 'world', title: 'Sky', icon: CloudSun, key: '6', height: 'sm', Body: WorldBody, context: onScene });
registerDockTab({ id: 'scenes', title: 'Scenes', icon: Clapperboard, key: '7', height: 'sm', Body: ScenesBody, Strip: ScenesStrip });
registerDockTab({ id: 'dice', title: 'Dice', icon: Dice5, key: '8', height: 'sm', Body: DiceBody, Strip: DiceStrip, useContext: useDiceContext });
registerDockTab({ id: 'sound', title: 'Sound', icon: Volume2, key: '9', Body: SoundBody, Strip: SoundStrip, context: onScene, onMap: soundOnMap });

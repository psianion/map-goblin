// The DM dock's eight tabs, one `registerDockTab` call each. A tab's owner replaces its stub
// by pointing that call at the real Body (and context, onMap); nothing else in the
// shell changes. Imported once, from GameTable.
import { BookOpen, Clapperboard, CloudFog, Dice5, Map as MapIcon, Swords, Users, Volume2, VolumeX } from '@dnd/ui/icons';
import { registerDockTab } from './registry';
import { TokensTab } from '../../modules/tokens/TokensTab';
import { tokensContext } from '../../modules/tokens/play';
import { EncounterBody } from '../../modules/initiative/EncounterTab';
import { encounterContext, encounterOnMap } from '../../modules/initiative/encounterDock';
import { DiceBody } from '../../modules/rolls/DiceTab';
import { useDiceContext } from '../../modules/rolls/dice';
import { watchFogBrush } from '../../modules/fog/brush';
import { FogBody } from '../../modules/fog/FogTab';
import { MapBody } from '../../modules/map/MapTab';
import { storyContext } from '../../modules/story/audience';
import { StoryBody } from '../../modules/story/StoryTab';
import { ScenesBody } from '../../modules/scene/ScenesTab';
import { SoundBody } from '../../modules/sound/SoundTab';
import { useSoundOffWords } from '../../modules/sound/sceneSounds';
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

/** "5 on the map", or the scene's name while nothing stands on it. */
const tokensHere = (): string | null => tokensContext() ?? onScene();

registerDockTab({ id: 'fog', title: 'Fog', icon: CloudFog, key: '1', Body: FogBody, context: onScene, onMap: fogOnMap });
registerDockTab({ id: 'map', title: 'Map', icon: MapIcon, key: '2', Body: MapBody, context: onScene, onMap: mapOnMap });
registerDockTab({ id: 'tokens', title: 'Tokens', icon: Users, key: '3', Body: TokensTab, context: tokensHere });
registerDockTab({ id: 'encounter', title: 'Encounter', icon: Swords, key: '4', Body: EncounterBody, context: () => encounterContext() ?? tokensHere(), onMap: encounterOnMap });
registerDockTab({ id: 'story', title: 'Story', icon: BookOpen, key: '5', Body: StoryBody, context: storyContext });
registerDockTab({ id: 'scenes', title: 'Scenes', icon: Clapperboard, key: '6', Body: ScenesBody, context: onScene });
registerDockTab({ id: 'dice', title: 'Dice', icon: Dice5, key: '7', Body: DiceBody, useContext: useDiceContext });
registerDockTab({ id: 'sound', title: 'Sound', icon: Volume2, key: '8', Body: SoundBody, context: onScene, mark: { icon: VolumeX, useWords: useSoundOffWords }, onMap: soundOnMap });

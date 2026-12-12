// Table v2: the play sheets in the right column (Token type, Character), registered
// once from the tokens module's entry, which GameTable imports.
import { registerSheet } from '../../shell/sheets/registry';
import { CharacterSheet } from '../rolls/CharacterSheet';

registerSheet({ id: 'character', Component: CharacterSheet, roles: ['player'] });

import { describe, expect, it } from 'vitest'
import { ComponentType, type APILabelComponent } from 'discord.js'
import {
  APPLY_FIELDS,
  campaignInvitationFields,
  campaignSettingsFields,
  campaignSetupFields,
  characterFields,
  FEEDBACK_FIELDS,
  HANDOUT_FIELDS,
  modal,
  RECRUIT_FIELDS,
  type ModalField,
} from './modals'
import { CLASSES } from '../features/character'
import { FEEDBACK_CATEGORIES } from '../features/feedback'
import { EXPERIENCE_LEVELS, RECRUIT_TAGS } from '../features/lfg'
import type { Character } from '../db/stores'

const SETUP = campaignSetupFields([
  { label: 'New campaign', value: 'new', default: true },
  { label: 'Emberhold', value: 'c1' },
])

const json = (fields: readonly ModalField[]) => modal('ns:action:user-1', 'A form', fields).toJSON()
/** Every field is a Label — that is the thing under test, so the cast says it out loud. */
const labels = (fields: readonly ModalField[]) => json(fields).components as APILabelComponent[]

describe('modal', () => {
  it('wraps every field in a Label that carries the description — never a bare input', () => {
    const built = json(SETUP)
    expect(built.custom_id).toBe('ns:action:user-1')
    for (const label of built.components as APILabelComponent[]) {
      expect(label.type).toBe(ComponentType.Label)
      expect(label.label.length).toBeGreaterThan(0)
      expect(label.description?.length).toBeGreaterThan(0)
      expect(label.component.type).not.toBe(ComponentType.ActionRow)
    }
  })

  it('refuses to build past Discord’s five top-level components', () => {
    const six = [...SETUP, { id: 'extra', label: 'One too many', kind: 'short' } as const]
    expect(() => json(six)).toThrowError(/max 5/)
  })

  it('asks /campaign setup for a campaign by name, never an id, and answers with the id', () => {
    const [name, pick, channel, dmChannel, dm] = labels(SETUP)
    expect(name.component).toMatchObject({ type: ComponentType.TextInput, custom_id: 'name' })
    expect(name.component).not.toHaveProperty('value')
    expect(pick.component).toMatchObject({ type: ComponentType.StringSelect, custom_id: 'campaign' })
    expect((pick.component as { options: unknown[] }).options).toEqual([
      { label: 'New campaign', value: 'new', default: true },
      { label: 'Emberhold', value: 'c1', default: false },
    ])
    expect([channel, dmChannel, dm].map((l) => l.component.type)).toEqual([
      ComponentType.ChannelSelect,
      ComponentType.ChannelSelect,
      ComponentType.UserSelect,
    ])
    expect(JSON.stringify(labels(SETUP))).not.toMatch(/uuid|game server/i)
    // Re-run in a campaign's own channel: the name arrives filled in.
    expect(labels(campaignSetupFields([{ label: 'Emberhold', value: 'c1', default: true }], 'Emberhold'))[0].component).toMatchObject({
      value: 'Emberhold',
    })
  })

  it('offers all thirteen classes, and a portrait upload that may be left empty', () => {
    const [, klass, , portrait] = labels(characterFields())
    expect(klass.component).toMatchObject({ type: ComponentType.StringSelect, custom_id: 'class' })
    expect((klass.component as { options: { value: string }[] }).options.map((o) => o.value)).toEqual([...CLASSES])
    expect(portrait.component).toMatchObject({ type: ComponentType.FileUpload, min_values: 0, max_values: 1 })
  })
})

describe('the sets 5–7 forms', () => {
  it('asks for seats with a select and the tags with an optional checkbox group', () => {
    const [blurb, seats, tags] = labels(RECRUIT_FIELDS)
    expect(blurb.component).toMatchObject({ type: ComponentType.TextInput, max_length: 1000 })
    expect((seats.component as { options: { value: string }[] }).options.map((o) => o.value)).toEqual([
      '1', '2', '3', '4', '5', '6',
    ])
    expect(tags.component).toMatchObject({ type: ComponentType.CheckboxGroup, required: false })
    expect((tags.component as { options: { value: string }[] }).options.map((o) => o.value)).toEqual([...RECRUIT_TAGS])
  })

  it('asks experience as a radio group, with the pitch optional and availability not', () => {
    const [pitch, experience, availability] = labels(APPLY_FIELDS)
    expect(pitch.component).toMatchObject({ required: false })
    expect(experience.component).toMatchObject({ type: ComponentType.RadioGroup, required: true })
    expect((experience.component as { options: { value: string }[] }).options.map((o) => o.value)).toEqual([
      ...EXPERIENCE_LEVELS,
    ])
    expect(availability.component).toMatchObject({ required: true, max_length: 100 })
  })

  it('fits the handout into the five it is allowed, with ten uploads and a spoiler checkbox', () => {
    const fields = labels(HANDOUT_FIELDS)
    expect(fields).toHaveLength(5)
    expect(fields[2].component).toMatchObject({ type: ComponentType.FileUpload, min_values: 0, max_values: 10 })
    expect(fields[4].component).toMatchObject({ type: ComponentType.Checkbox, custom_id: 'spoiler' })
  })

  it('puts the feedback category first, as one tap before the typing', () => {
    const [category, text] = labels(FEEDBACK_FIELDS)
    expect((category.component as { options: { value: string }[] }).options.map((o) => o.value)).toEqual([
      ...FEEDBACK_CATEGORIES,
    ])
    expect(text.component).toMatchObject({ type: ComponentType.TextInput, max_length: 1000, required: true })
  })
})

describe('the prefilled update form', () => {
  const character: Character = {
    id: 3,
    discordId: 'user-1',
    campaignId: 'camp-1',
    name: 'Thalor',
    className: 'Ranger',
    level: 6,
    portraitUrl: null,
    lastPlayed: null,
  }

  it('fills the name and level in, and marks the class they already are', () => {
    const [name, klass, level] = labels(characterFields(character))
    expect(name.component).toMatchObject({ value: 'Thalor' })
    expect(level.component).toMatchObject({ value: '6' })
    const options = (klass.component as { options: { value: string; default?: boolean }[] }).options
    expect(options.filter((o) => o.default).map((o) => o.value)).toEqual(['Ranger'])
  })

  it('says the portrait field keeps what is there, which the create form cannot say', () => {
    expect(labels(characterFields(character))[3].description).toMatch(/keeps the one you have/)
    expect(labels(characterFields())[3].description).toMatch(/Optional/)
  })

  it('shows the D&D Beyond link already set rather than a blank that reads as unset', () => {
    const set = labels(campaignSettingsFields('https://www.dndbeyond.com/campaigns/1'))[1]
    expect(set.component).toMatchObject({ value: 'https://www.dndbeyond.com/campaigns/1' })
    expect(labels(campaignSettingsFields(null))[1].component).not.toHaveProperty('value')
  })
})

describe('the transcript switch', () => {
  it('shows what is set now, off to begin with', () => {
    const picked = (transcript?: boolean): string[] => {
      const field = labels(campaignSettingsFields(null, transcript)).find((f) => f.label === 'Transcript')!
      const options = (field.component as { options: { value: string; default?: boolean }[] }).options
      return options.filter((o) => o.default).map((o) => o.value)
    }
    expect(picked()).toEqual(['Off'])
    expect(picked(true)).toEqual(['On'])
  })
})

describe('the campaign cover and invitation forms', () => {
  it('ends settings on one optional cover upload, and stays inside the five', () => {
    const fields = labels(campaignSettingsFields())
    expect(fields.length).toBeLessThanOrEqual(5)
    const cover = fields.at(-1)!
    expect(cover.label).toBe('Cover image')
    expect(cover.description).toMatch(/Blank keeps the current one/)
    expect(cover.component).toMatchObject({ type: ComponentType.FileUpload, custom_id: 'cover', min_values: 0, max_values: 1, required: false })
  })

  it('asks the invitation for an optional message and the D&D Beyond link, prefilled when set', () => {
    const fields = labels(campaignInvitationFields('https://www.dndbeyond.com/campaigns/join/1'))
    expect(fields.length).toBeLessThanOrEqual(5)
    const [message, link] = fields
    expect(message.label).toBe('Message to your players')
    expect(message.component).toMatchObject({ type: ComponentType.TextInput, custom_id: 'message', required: false, max_length: 1000 })
    expect(link.description).toMatch(/Blank keeps the current one/)
    expect(link.component).toMatchObject({
      custom_id: 'dndbeyond',
      required: false,
      placeholder: 'https://www.dndbeyond.com/campaigns/1234567',
      value: 'https://www.dndbeyond.com/campaigns/join/1',
    })
    expect(labels(campaignInvitationFields(null))[1].component).not.toHaveProperty('value')
  })
})

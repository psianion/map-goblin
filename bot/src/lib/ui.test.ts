import { ButtonStyle, ComponentType } from 'discord.js'
import { describe, expect, it } from 'vitest'
import { componentCount, notice, TONE, type ContainerSpec } from './card'
import { container, payloadText } from './ui'

const FULL: ContainerSpec = {
  accent: TONE.live,
  eyebrow: 'Live session',
  header: 'The table is open',
  thumb: 'https://cdn.example/a.png',
  blocks: [
    'plain',
    { rule: 'wide' },
    { text: 'with a portrait', thumb: 'attachment://p.png', alt: 'a portrait' },
    { text: 'with a link', link: { label: 'Join', url: 'https://table.example/join/AB' } },
    { text: 'with a button', button: { label: 'Show card', id: 'mycharacters:show:user-1:7' } },
    { file: 'attachment://notes.pdf' },
  ],
  media: ['attachment://map.png', { url: 'attachment://secret.png', alt: 'a secret', spoiler: true }],
  footer: 'Opened just now',
}

describe('container', () => {
  it('builds every block kind into its own v2 component, in order', () => {
    const json = container(FULL).toJSON()
    expect(json.accent_color).toBe(TONE.live)
    expect(json.components.map((c) => c.type)).toEqual([
      ComponentType.Section, // eyebrow + header beside the thumbnail
      ComponentType.Separator,
      ComponentType.TextDisplay,
      ComponentType.Separator,
      ComponentType.Section,
      ComponentType.Section,
      ComponentType.Section,
      ComponentType.File,
      ComponentType.MediaGallery,
      ComponentType.Separator,
      ComponentType.TextDisplay,
    ])
    expect(payloadText(container(FULL))).toContain('-# LIVE SESSION\n## The table is open')
    expect(payloadText(container(FULL))).toContain('-# Opened just now')
  })

  it('hangs a pressable button off a section — a custom id, and never the link style', () => {
    const section = container(FULL).toJSON().components[6] as { accessory: { style: number; custom_id?: string; url?: string } }
    expect(section.accessory).toMatchObject({ custom_id: 'mycharacters:show:user-1:7', label: 'Show card' })
    expect(section.accessory.style).not.toBe(ButtonStyle.Link)
    expect(section.accessory.url).toBeUndefined()
  })

  it('counts what it builds, nested components included', () => {
    const count = (node: { components?: unknown[]; accessory?: unknown }): number =>
      1 + (node.components ?? []).reduce((sum: number, child) => sum + count(child as never), 0) + (node.accessory ? 1 : 0)
    expect(componentCount(FULL)).toBe(count(container(FULL).toJSON() as never))
  })

  it("puts the card's one main action on its own row at the foot, as a link button", () => {
    const spec: ContainerSpec = { ...FULL, action: { label: 'Join the table', url: 'https://table.example/join/AB' } }
    const json = container(spec).toJSON()
    const row = json.components.at(-1) as { type: number; components: { style: number; url: string; label: string }[] }
    expect(row.type).toBe(ComponentType.ActionRow)
    expect(row.components).toEqual([expect.objectContaining({ style: ButtonStyle.Link, label: 'Join the table', url: 'https://table.example/join/AB' })])
    const count = (node: { components?: unknown[]; accessory?: unknown }): number =>
      1 + (node.components ?? []).reduce((sum: number, child) => sum + count(child as never), 0) + (node.accessory ? 1 : 0)
    expect(componentCount(spec)).toBe(count(json as never))
  })

  it('puts a cover first, above the eyebrow, as one picture — and counts it', () => {
    const spec: ContainerSpec = { ...FULL, cover: { url: 'attachment://campaign-cover.png', alt: 'The cover' } }
    const json = container(spec).toJSON()
    const first = json.components[0] as { type: number; items: { media: { url: string }; description?: string }[] }
    expect(first.type).toBe(ComponentType.MediaGallery)
    expect(first.items).toEqual([expect.objectContaining({ media: { url: 'attachment://campaign-cover.png' }, description: 'The cover' })])
    expect(json.components[1].type).toBe(ComponentType.Section) // the head follows it
    // The card's own media stays where it was, after the blocks.
    expect(json.components.filter((c) => c.type === ComponentType.MediaGallery)).toHaveLength(2)
    const count = (node: { components?: unknown[]; accessory?: unknown }): number =>
      1 + (node.components ?? []).reduce((sum: number, child) => sum + count(child as never), 0) + (node.accessory ? 1 : 0)
    expect(componentCount(spec)).toBe(count(json as never))
    expect(componentCount(spec)).toBe(componentCount(FULL) + 1)
  })

  it('names the card that outgrew one message instead of letting Discord answer 400', () => {
    const tooBig: ContainerSpec = { header: 'Roster', blocks: Array.from({ length: 14 }, () => ({ text: 'x', thumb: 'attachment://x.png' })) }
    expect(() => container(tooBig)).toThrow(/Roster/)
  })

  it('keeps a notice to one line under its eyebrow', () => {
    expect(payloadText(container(notice('Noted.', 'Party journal')))).toBe('-# PARTY JOURNAL\nNoted.')
  })
})

import DOMPurify from 'dompurify'
import { marked } from 'marked'
import { createContext, useContext, useLayoutEffect, useRef, useState, type ReactNode } from 'react'
import type { Card } from './cards.ts'

/** Without `update` the card is a picture: nothing can be focused or changed. */
export type Editing = {
  card: Card
  update?: (card: Card) => void
  /** `sectionId.field` of a field that was just added. It opens ready to type in. */
  adding?: string
  doneAdding?: () => void
  /** The section the toolbar is on. */
  selected?: string
  /** Every picked section, the selected one included. */
  picked?: string[]
  /** The side new sections go to. */
  side?: 0 | 1
  onSelect?: (id: string) => void
}
export const EditingContext = createContext<Editing>(null!)
export const useEditing = () => useContext(EditingContext)

const TAGS = ['p', 'br', 'em', 'strong', 'del', 'ul', 'ol', 'li', 'h1', 'h2', 'h3', 'h4', 'hr', 'blockquote', 'table', 'thead', 'tbody', 'tr', 'th', 'td']
export function Md({ children }: { children: string }) {
  const text = children.replace(/(\dd\d+) ([+−-]) (?=\d)/g, '$1 $2 ') // keep "1d6 + 2" on one line
  // Cards can come from other people's files, so only plain formatting gets through.
  const html = DOMPurify.sanitize(marked.parse(text, { async: false, breaks: true }), { ALLOWED_TAGS: TAGS, ALLOWED_ATTR: [] })
  return <div className="md" dangerouslySetInnerHTML={{ __html: html }} />
}

type EditProps = {
  label: string
  /** Shown while empty, when the label is too long to fit. */
  hint?: string
  /** Keeps only the last character typed. */
  oneLetter?: boolean
  value: string
  onChange?: (value: string) => void
  /** Several lines, with **bold**, *italic* and lists. */
  multi?: boolean
  /** How the value looks while it isn't being edited. */
  render?: (value: string) => ReactNode
  start?: boolean
  onDone?: () => void
}

/** Text on the card that turns into an editor when you click or tab to it. */
export function Edit({ label, hint = label, oneLetter, value, onChange, multi, render, start, onDone }: EditProps) {
  const [editing, setEditing] = useState(!!start)
  const editor = useRef<HTMLElement>(null)
  const click = useRef<{ x: number; y: number } | null>(null)
  const Tag = multi ? 'div' : 'span'

  // Before paint, so typing straight after "add" lands in the new field.
  useLayoutEffect(() => { if (start) setEditing(true) }, [start])
  useLayoutEffect(() => {
    if (!editing) return
    const el = editor.current!
    el.textContent = value // the browser owns the text from here, so typing never fights React
    el.focus({ preventScroll: !start })
    const spot = click.current && document.caretRangeFromPoint?.(click.current.x, click.current.y)
    const selection = getSelection()!
    if (spot && el.contains(spot.startContainer)) selection.collapse(spot.startContainer, spot.startOffset)
    else if (el.textContent) { selection.selectAllChildren(el); if (multi) selection.collapseToEnd() }
    click.current = null
  }, [editing])

  if (editing) return (
    <Tag
      key="editor" ref={editor as never} className="edit editing" role="textbox" aria-label={label} aria-multiline={multi}
      contentEditable="plaintext-only" suppressContentEditableWarning data-label={hint} spellCheck
      onInput={(e) => {
        let text = e.currentTarget.textContent!
        if (oneLetter && text) {
          e.currentTarget.textContent = text = [...text.trim()].at(-1) ?? ''
          getSelection()!.selectAllChildren(e.currentTarget)
        }
        if (!text) e.currentTarget.replaceChildren() // drops a leftover <br> so the label shows again
        onChange!(multi ? text.replace(/\n$/, '') : text.replace(/\s*\n\s*/g, ' '))
      }}
      onKeyDown={(e) => {
        if (e.key === 'Escape' || (e.key === 'Enter' && !multi && !e.nativeEvent.isComposing)) { e.preventDefault(); e.currentTarget.blur() }
        const mark = multi && (e.metaKey || e.ctrlKey) && { b: '**', i: '*' }[e.key]
        if (mark) {
          e.preventDefault()
          // execCommand is old but is the only way to insert text that the browser's undo still knows about
          document.execCommand('insertText', false, mark + getSelection()!.toString() + mark)
        }
      }}
      onBlur={() => { setEditing(false); onDone?.() }}
    />
  )

  const shown = value ? (render ? render(value) : multi ? <Md>{value}</Md> : value) : <span className="ghost">{hint}</span>
  if (!onChange) return <Tag className="edit">{shown}</Tag>
  return (
    <Tag
      key="text" className="edit" role="textbox" aria-label={label} tabIndex={0}
      onPointerDown={(e) => { click.current = { x: e.clientX, y: e.clientY } }}
      onFocus={() => setEditing(true)}
    >{shown}</Tag>
  )
}

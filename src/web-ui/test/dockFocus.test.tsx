// @vitest-environment jsdom
import React, { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, describe, expect, it } from 'vitest'
import { DockClock } from '../src/tools/dock/DockTray'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

function Harness() {
  const [open, setOpen] = React.useState(false)
  return <DockClock open={open} onOpenChange={setOpen} />
}

describe('DockClock Esc focus return', () => {
  let root: Root | null = null
  let host: HTMLDivElement | null = null

  afterEach(() => {
    if (root) act(() => root?.unmount())
    host?.remove()
    root = null
    host = null
  })

  it('closes the calendar on Escape and returns focus to the clock button', async () => {
    host = document.createElement('div')
    document.body.appendChild(host)
    root = createRoot(host)
    await act(async () => { root?.render(<Harness />) })

    const button = host.querySelector('button.ai-dock__clock') as HTMLButtonElement | null
    expect(button).toBeTruthy()
    if (!button) return

    await act(async () => { button.click() })
    expect(host.querySelector('.ai-dock__calendar')).toBeTruthy()

    button.blur()
    expect(document.activeElement).not.toBe(button)

    await act(async () => {
      document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))
    })
    expect(host.querySelector('.ai-dock__calendar')).toBeNull()
    expect(document.activeElement).toBe(button)
  })
})

import { expect, it } from 'vitest'
import { parseLayoutPreference } from '../src/tools/desktopLayout'

const side = { version: 1, layout: 'side', edge: 'right', mode: 'always', monitorId: null }

it.each([null, 'broken', '{}', 'null', JSON.stringify({ ...side, version: 2 }),
  JSON.stringify({ ...side, monitorId: undefined }), JSON.stringify({ ...side, mode: 'other' }),
  JSON.stringify({ ...side, edge: 'bottom' }), JSON.stringify({ ...side, monitorId: ' ' }),
])('keeps legacy layout for %s', raw => {
  expect(parseLayoutPreference(raw)).toEqual({
    version: 1, layout: 'legacy', edge: 'left', mode: 'smart', monitorId: null,
  })
})

it.each([side, { ...side, edge: 'left', mode: 'smart', monitorId: 'DISPLAY2' },
  { ...side, mode: 'edge' }])('loads %o', value => {
  expect(parseLayoutPreference(JSON.stringify(value))).toEqual(value)
})

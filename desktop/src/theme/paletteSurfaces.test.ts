import { describe, expect, it } from 'vitest'

import css from './globals.css?raw'
import { THEME_MODES, isDarkThemeMode } from '../types/settings'

/**
 * Every palette paints its chrome from its own ramp.
 *
 * The shared alias blocks in globals.css used to carry the default palette's
 * surface colours written as literals (`--v6c-wall: #131313` on dark,
 * `#F6F6F6` on light). That is right for `dark` and `white` and wrong for
 * every other palette: on ink-blue the page turned blue-black while the
 * sidebar, composer, tabs and cards stayed neutral grey, and on paper a warm
 * page sat under a neutral grey sidebar and white popovers. No other test
 * resolves a token for a palette other than the defaults, so this file does —
 * it folds the stylesheet the way the cascade does and checks the colours each
 * palette ends up painting with.
 */

type Rgb = [number, number, number]
type Ground = 'dark' | 'light'
type Rule = { selectors: string[]; declarations: [name: string, value: string][] }

const source = css
  .replace(/\r\n/g, '\n')
  .replace(/\/\*[\s\S]*?\*\//g, '')

/** Top-level style rules only; at-rule bodies are skipped whole. */
function topLevelRules(text: string): Rule[] {
  const rules: Rule[] = []
  let depth = 0
  let skip = false
  let pending: { selectors: string[]; open: number } | null = null
  let selectorStart = 0
  for (let index = 0; index < text.length; index += 1) {
    const char = text[index]
    if (char === '{') {
      if (depth === 0) {
        const selector = text.slice(selectorStart, index).trim()
        if (selector.startsWith('@')) skip = true
        else pending = { selectors: selector.split(',').map(part => part.replace(/\s+/g, ' ').trim()), open: index }
      }
      depth += 1
    } else if (char === '}') {
      depth -= 1
      if (depth === 0) {
        if (pending && !skip) {
          const body = text.slice(pending.open + 1, index)
          const declarations: Rule['declarations'] = []
          for (const entry of body.split(';')) {
            const colon = entry.indexOf(':')
            if (colon > 0) declarations.push([entry.slice(0, colon).trim(), entry.slice(colon + 1).trim()])
          }
          rules.push({ selectors: pending.selectors, declarations })
        }
        pending = null
        skip = false
        selectorStart = index + 1
      }
    }
  }
  return rules
}

const rules = topLevelRules(source)

/** A selector that lands on the root element: for one palette, or for all of
    them as `:root`. Anything else in a selector list — a descendant rule, or
    the prose left bare by a comment that closed early — makes the browser
    drop or skip the whole rule, so it is left out here too. */
const ROOT_THEME_SELECTOR = /^(?::root|\[data-theme="[^"]+"\])$/

/** Every declaration that reaches `<html data-theme="…">`, later ones winning. */
function palette(theme: string): Map<string, string> {
  const values = new Map<string, string>()
  for (const rule of rules) {
    if (!rule.selectors.every(selector => ROOT_THEME_SELECTOR.test(selector))) continue
    if (!rule.selectors.some(selector => selector === ':root' || selector === `[data-theme="${theme}"]`)) continue
    for (const [name, value] of rule.declarations) values.set(name, value)
  }
  return values
}

function resolve(values: Map<string, string>, name: string): string {
  let value = values.get(name)
  if (value === undefined) throw new Error(`${name} is not declared`)
  for (let hop = 0; hop < 16; hop += 1) {
    if (!value.includes('var(')) return value
    value = value.replace(/var\((--[\w-]+)(?:,\s*([^()]+))?\)/g, (_match, reference: string, fallback?: string) => {
      const target = values.get(reference)
      if (target !== undefined) return target
      if (fallback !== undefined) return fallback.trim()
      throw new Error(`${name} reads ${reference}, which is not declared`)
    })
  }
  throw new Error(`${name} never settles`)
}

function rgbOf(values: Map<string, string>, name: string): Rgb {
  const value = resolve(values, name).trim()
  const hex = /^#([0-9a-f]{6})$/i.exec(value)
  if (hex) {
    const packed = Number.parseInt(hex[1]!, 16)
    return [(packed >> 16) & 255, (packed >> 8) & 255, packed & 255]
  }
  const match = /^rgba?\(\s*(\d+)\s*,\s*(\d+)\s*,\s*(\d+)\s*(?:,\s*[\d.]+\s*)?\)$/i.exec(value)
  if (match) return [Number(match[1]), Number(match[2]), Number(match[3])]
  throw new Error(`${name} is not a colour: ${value}`)
}

/** Largest channel gap: 0 for a neutral grey, wider for a tinted ground. */
const tint = ([r, g, b]: Rgb) => Math.max(r, g, b) - Math.min(r, g, b)
const level = ([r, g, b]: Rgb) => Math.max(r, g, b)
/** The distance globals.test.ts holds the highlight-to-popover gap to. */
const channelGap = (a: Rgb, b: Rgb) => Math.max(...a.map((channel, index) => Math.abs(channel - b[index]!)))

/**
 * The ramp step each surface is painted from. The two grounds differ: a dark
 * ground raises a control to s1 and seats popovers on the card step, a light
 * one raises it to the paper and seats popovers on the page.
 */
const PAINTED_FROM: Record<Ground, Record<string, string>> = {
  dark: {
    '--v6c-wall': '--cc-s0',
    '--v6c-wall-base': '--cc-s0',
    '--v6c-raised-fill': '--cc-s1',
    '--color-surface-glass': '--cc-s2',
    '--color-surface-dialog-glass': '--cc-s1',
    '--color-sidebar-glass': '--cc-s0',
  },
  light: {
    '--v6c-wall': '--cc-s0',
    '--v6c-wall-base': '--cc-s0',
    '--v6c-raised-fill': '--cc-paper',
    '--v6c-raised-fill-hover': '--cc-s2',
    '--v6c-field-fill': '--cc-s0',
    '--v6c-track-fill': '--cc-s1',
    '--color-surface-glass': '--cc-paper',
    '--color-surface-dialog-glass': '--cc-paper',
    '--color-surface-composer-glass': '--cc-paper',
    '--color-sidebar-glass': '--cc-s0',
  },
}

/**
 * The steps with no ramp token of their own, so each palette states its own:
 * on a dark ground the composer sits between the card and the raised step.
 */
const OWN_STEPS: Record<Ground, readonly string[]> = {
  dark: [
    '--color-surface-composer-glass',
    '--v6c-raised-fill-hover',
    '--v6c-field-fill',
    '--v6c-track-fill',
    '--v6c-row-highlight',
  ],
  light: ['--v6c-row-highlight'],
}

it('closes every comment where it opens', () => {
  // A comment that closes early leaves its prose bare, and the browser reads
  // that prose as the selector of the next rule, dropping the rule with it.
  // That is how the `white` palette once vanished from the stylesheet.
  expect(source).not.toContain('*/')
})

describe.each(THEME_MODES)('palette %s', theme => {
  const ground: Ground = isDarkThemeMode(theme) ? 'dark' : 'light'
  const values = palette(theme)

  it('reads its wall, raised and glass fills off its own ramp', () => {
    expect(values.has('--cc-bg'), `${theme}: its palette block does not reach the root element`).toBe(true)
    for (const [surface, step] of Object.entries(PAINTED_FROM[ground])) {
      expect(rgbOf(values, surface), surface).toEqual(rgbOf(values, step))
    }
    if (ground === 'dark') expect(rgbOf(values, '--color-surface-dialog'), 'dialog').toEqual(rgbOf(values, '--cc-s1'))
  })

  it('keeps the steps it states for itself in its own hue', () => {
    const steps = (['--cc-s0', '--cc-s1', '--cc-s2'] as const).map(step => tint(rgbOf(values, step)))
    for (const token of OWN_STEPS[ground]) {
      const spread = tint(rgbOf(values, token))
      expect(spread, `${token} left the ${theme} hue`).toBeGreaterThanOrEqual(Math.max(0, Math.min(...steps) - 2))
      expect(spread, `${token} left the ${theme} hue`).toBeLessThanOrEqual(Math.max(...steps) + 2)
    }
  })

  it(ground === 'dark'
    ? 'orders its steps from the track up to the highlight'
    : 'sinks its track and highlight under the wall', () => {
    const at = (token: string) => level(rgbOf(values, token))
    if (ground === 'dark') {
      const ladder = [
        '--v6c-track-fill',
        '--v6c-field-fill',
        '--color-surface-composer-glass',
        '--v6c-raised-fill',
        '--v6c-raised-fill-hover',
        '--v6c-row-highlight',
      ].map(at)
      for (let index = 1; index < ladder.length; index += 1) {
        expect(ladder[index], `step ${index} should lift off step ${index - 1}`).toBeGreaterThan(ladder[index - 1]!)
      }
      expect(at('--color-surface-composer-glass'), 'the composer should sit above the card').toBeGreaterThan(at('--cc-s2'))
    } else {
      expect(at('--cc-s0'), 'the track should sit under the wall').toBeGreaterThan(at('--v6c-track-fill'))
      expect(at('--v6c-track-fill'), 'the highlight should sit under the track').toBeGreaterThan(at('--v6c-row-highlight'))
    }
    expect(channelGap(rgbOf(values, '--v6c-row-highlight'), rgbOf(values, '--color-surface-glass'))).toBeGreaterThanOrEqual(15)
  })
})

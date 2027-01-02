import { afterEach, beforeEach, describe, expect, test } from 'bun:test'
import * as fs from 'node:fs/promises'
import * as os from 'node:os'
import * as path from 'node:path'
import {
  MAX_SYSTEM_PROMPT_CHARS,
  SystemPromptPreferencesService,
} from '../services/systemPromptPreferencesService.js'
import {
  removeSessionSystemPromptFile,
  writeSessionSystemPromptFile,
} from '../services/sessionPromptFileService.js'

let tmpDir: string
let originalConfigDir: string | undefined

beforeEach(async () => {
  tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'system-prompt-'))
  originalConfigDir = process.env.CLAUDE_CONFIG_DIR
  process.env.CLAUDE_CONFIG_DIR = tmpDir
})

afterEach(async () => {
  if (originalConfigDir !== undefined) {
    process.env.CLAUDE_CONFIG_DIR = originalConfigDir
  } else {
    delete process.env.CLAUDE_CONFIG_DIR
  }
  await fs.rm(tmpDir, { recursive: true, force: true })
})

function preferencesPath(): string {
  return path.join(tmpDir, 'cc-haha', 'system-prompt.json')
}

describe('SystemPromptPreferencesService', () => {
  test('reports no override when no file exists', async () => {
    const service = new SystemPromptPreferencesService()
    const resolved = await service.getResolvedPrompt()
    expect(resolved.custom).toBeNull()
    expect(resolved.isCustom).toBe(false)
  })

  test('stores an override and reads it back verbatim', async () => {
    const service = new SystemPromptPreferencesService()
    const text = 'You are a pirate assistant.\n\nArr.\n'
    await service.setPrompt(text)

    const resolved = await service.getResolvedPrompt()
    expect(resolved.isCustom).toBe(true)
    expect(resolved.custom).toBe(text)
  })

  test('clearPrompt drops the override', async () => {
    const service = new SystemPromptPreferencesService()
    await service.setPrompt('CUSTOM')
    await service.clearPrompt()

    const resolved = await service.getResolvedPrompt()
    expect(resolved.custom).toBeNull()
    expect(resolved.isCustom).toBe(false)
  })

  test('rejects a prompt past the character ceiling', async () => {
    const service = new SystemPromptPreferencesService()
    expect(service.setPrompt('x'.repeat(MAX_SYSTEM_PROMPT_CHARS + 1))).rejects.toThrow(/too long/)
    expect((await service.getResolvedPrompt()).isCustom).toBe(false)
  })

  test('treats a whitespace-only prompt as a reset rather than a blank override', async () => {
    const service = new SystemPromptPreferencesService()
    await service.setPrompt('CUSTOM')
    await service.setPrompt('   \n  ')

    const resolved = await service.getResolvedPrompt()
    expect(resolved.isCustom).toBe(false)
    expect(resolved.custom).toBeNull()
  })

  test('rejects a non-string body', async () => {
    const service = new SystemPromptPreferencesService()
    expect(service.setPrompt(42 as unknown as string)).rejects.toThrow()
  })

  test('quarantines a corrupt file and falls back to no override', async () => {
    await fs.mkdir(path.dirname(preferencesPath()), { recursive: true })
    await fs.writeFile(preferencesPath(), '{ this is not json', 'utf-8')

    const service = new SystemPromptPreferencesService()
    const resolved = await service.getResolvedPrompt()
    expect(resolved.isCustom).toBe(false)

    const entries = await fs.readdir(path.dirname(preferencesPath()))
    expect(entries.some(name => name.includes('.invalid-'))).toBe(true)
  })

  test('a non-string custom value is a shape error, not a silent default', async () => {
    await fs.mkdir(path.dirname(preferencesPath()), { recursive: true })
    await fs.writeFile(preferencesPath(), JSON.stringify({ schemaVersion: 1, custom: 123 }), 'utf-8')

    const service = new SystemPromptPreferencesService()
    const resolved = await service.getResolvedPrompt()
    // Normalization rejects the shape, so the file is quarantined and read as
    // "no override" rather than interpreting the number as text.
    expect(resolved.isCustom).toBe(false)
  })

  test('serializes concurrent writes so the last one wins cleanly', async () => {
    const service = new SystemPromptPreferencesService()
    await Promise.all([
      service.setPrompt('FIRST'),
      service.setPrompt('SECOND'),
      service.setPrompt('THIRD'),
    ])
    const resolved = await service.getResolvedPrompt()
    expect(resolved.custom).toBe('THIRD')
  })

  test('resolves a mode slot before the global override and falls back cleanly', async () => {
    const service = new SystemPromptPreferencesService()
    await service.setPrompt('GLOBAL')
    await service.setModePreset('unrestricted', 'MODE-U')

    const unrestricted = await service.getResolvedPromptForMode('unrestricted')
    expect(unrestricted).toEqual({ custom: 'MODE-U', isCustom: true, source: 'mode-preset' })
    // The other mode has no slot: the normal override applies, reported as custom.
    const redteam = await service.getResolvedPromptForMode('redteam')
    expect(redteam).toEqual({ custom: 'GLOBAL', isCustom: true, source: 'custom' })
    // Normal resolution never consults the mode slots.
    expect((await service.getResolvedPrompt()).custom).toBe('GLOBAL')

    await service.clearModePreset('unrestricted')
    expect(await service.getResolvedPromptForMode('unrestricted')).toEqual({
      custom: 'GLOBAL',
      isCustom: true,
      source: 'custom',
    })
    await service.clearPrompt()
    expect(await service.getResolvedPromptForMode('redteam')).toEqual({
      custom: null,
      isCustom: false,
      source: 'builtin',
    })
  })

  test('mode slot saves are read-modify-write: they never wipe the global override or other slots', async () => {
    const service = new SystemPromptPreferencesService()
    await service.setPrompt('GLOBAL')
    await service.setModePreset('unrestricted', 'U')
    await service.setModePreset('redteam', 'R')
    await service.setPrompt('GLOBAL-2')
    await service.setModePreset('unrestricted', 'U2')

    expect((await service.getResolvedPrompt()).custom).toBe('GLOBAL-2')
    expect((await service.getResolvedPromptForMode('unrestricted')).custom).toBe('U2')
    expect((await service.getResolvedPromptForMode('redteam')).custom).toBe('R')
    const file = JSON.parse(await fs.readFile(preferencesPath(), 'utf-8')) as Record<string, unknown>
    expect(file.modePresets).toEqual({ unrestricted: 'U2', redteam: 'R' })
  })

  test('rejects unknown modes, non-string text, oversize slots; whitespace clears a slot', async () => {
    const service = new SystemPromptPreferencesService()
    expect(service.setModePreset('solo', 'x')).rejects.toThrow(/mode/)
    expect(service.setModePreset('unrestricted', 42 as unknown as string)).rejects.toThrow(/text/)
    expect(service.setModePreset('unrestricted', 'x'.repeat(MAX_SYSTEM_PROMPT_CHARS + 1))).rejects.toThrow(/too long/)

    await service.setModePreset('unrestricted', 'U')
    await service.setModePreset('unrestricted', '   ')
    expect((await service.getResolvedPromptForMode('unrestricted')).source).toBe('builtin')
  })

  test('named presets: create, list, update, delete, and not-found errors', async () => {
    const service = new SystemPromptPreferencesService()
    const created = await service.createNamedPreset({ name: '  Code review  ', text: 'REVIEW PROMPT' })
    expect(created.name).toBe('Code review')
    expect(created.text).toBe('REVIEW PROMPT')
    expect(created.id.length).toBeGreaterThan(0)

    expect(await service.listNamedPresets()).toEqual([created])

    const updated = await service.updateNamedPreset(created.id, { name: 'Review 2', text: 'NEW TEXT' })
    expect(updated).toEqual({ id: created.id, name: 'Review 2', text: 'NEW TEXT' })
    expect(await service.listNamedPresets()).toEqual([updated])

    // Named presets survive unrelated prompt/slot writes.
    await service.setPrompt('GLOBAL')
    await service.setModePreset('redteam', 'R')
    expect(await service.listNamedPresets()).toEqual([updated])

    await service.deleteNamedPreset(created.id)
    expect(await service.listNamedPresets()).toEqual([])
    expect(service.deleteNamedPreset(created.id)).rejects.toThrow(/No named preset/)
    expect(service.updateNamedPreset('missing', { text: 'x' })).rejects.toThrow(/No named preset/)
    expect(service.createNamedPreset({ name: '   ', text: 'x' })).rejects.toThrow(/name/)
  })

  test('quarantines a file whose preset shapes are wrong instead of dropping them silently', async () => {
    await fs.mkdir(path.dirname(preferencesPath()), { recursive: true })
    await fs.writeFile(
      preferencesPath(),
      JSON.stringify({ schemaVersion: 1, modePresets: { unrestricted: 42 } }),
      'utf-8',
    )
    const service = new SystemPromptPreferencesService()
    expect((await service.getResolvedPrompt()).isCustom).toBe(false)
    const entries = await fs.readdir(path.dirname(preferencesPath()))
    expect(entries.some(name => name.includes('.invalid-'))).toBe(true)
  })
})

describe('sessionPromptFileService system-prompt files', () => {
  test('writes, overwrites, and removes the replacement prompt file', async () => {
    const filePath = await writeSessionSystemPromptFile('sys-session', 'BODY ONE')
    expect(filePath).toBeString()
    expect(filePath!.endsWith('.system.txt')).toBe(true)
    expect(await fs.readFile(filePath!, 'utf-8')).toBe('BODY ONE')

    const samePath = await writeSessionSystemPromptFile('sys-session', 'BODY TWO')
    expect(samePath).toBe(filePath)
    expect(await fs.readFile(samePath!, 'utf-8')).toBe('BODY TWO')

    await removeSessionSystemPromptFile('sys-session')
    await expect(fs.readFile(filePath!, 'utf-8')).rejects.toThrow()
  })

  test('skips the write entirely for a blank body', async () => {
    expect(await writeSessionSystemPromptFile('sys-empty', '   ')).toBeNull()
    expect(await writeSessionSystemPromptFile('sys-empty', '')).toBeNull()
  })

  test('keeps the append and replacement files on distinct paths', async () => {
    const systemPath = await writeSessionSystemPromptFile('sys-distinct', 'REPLACE')
    const { writeSessionAppendPromptFile } = await import('../services/sessionPromptFileService.js')
    const appendPath = await writeSessionAppendPromptFile('sys-distinct', 'APPEND')
    expect(systemPath).not.toBe(appendPath)
    // Removing one must not touch the other.
    await removeSessionSystemPromptFile('sys-distinct')
    expect(await fs.readFile(appendPath!, 'utf-8')).toBe('APPEND')
  })

  test('rejects session ids that could escape the prompts directory', async () => {
    for (const unsafe of ['../evil', 'a/b', 'a\\b', '..', '', 'a\u0000b']) {
      expect(writeSessionSystemPromptFile(unsafe, 'x')).rejects.toThrow(/Unsafe session id/)
    }
  })
})

import { fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import '@testing-library/jest-dom'
import { beforeEach, describe, expect, it, vi } from 'vitest'

const { orchestrationPromptsApiMock, modeHardcoreApiMock } = vi.hoisted(() => ({
  orchestrationPromptsApiMock: {
    get: vi.fn(),
    save: vi.fn(),
    reset: vi.fn(),
  },
  modeHardcoreApiMock: {
    get: vi.fn(),
    save: vi.fn(),
  },
}))

vi.mock('../../api/orchestrationPrompts', () => ({
  orchestrationPromptsApi: orchestrationPromptsApiMock,
}))

vi.mock('../../api/modeHardcore', () => ({
  modeHardcoreApi: modeHardcoreApiMock,
}))

// The real renderer pulls katex/marked/dompurify in for content this suite never
// asserts on; same stub the AgentManager suite uses.
vi.mock('../markdown/MarkdownRenderer', () => ({
  MarkdownRenderer: ({ content }: { content: string }) => <div>{content}</div>,
}))

import type { OrchestrationPromptsResponse } from '../../api/orchestrationPrompts'
import { useOrchestrationPromptStore } from '../../stores/orchestrationPromptStore'
import { useSettingsStore } from '../../stores/settingsStore'
import { OrchestrationPromptSettings } from './OrchestrationPromptSettings'

const UNRESTRICTED_DEFAULT = 'You are working in unrestricted mode.'
const SOLO_DEFAULT = 'You are running the Solo pipeline.'
const REDTEAM_DEFAULT = 'You are the red team commander.'

function makeResponse(overrides: {
  unrestrictedCustom?: string | null
  maxChars?: number
} = {}): OrchestrationPromptsResponse {
  const unrestrictedCustom = overrides.unrestrictedCustom ?? null
  return {
    maxChars: overrides.maxChars ?? 200_000,
    prompts: {
      coordinator: {
        default: 'Coordinator default.',
        custom: null,
        effective: 'Coordinator default.',
        isCustom: false,
      },
      solo: {
        default: SOLO_DEFAULT,
        custom: null,
        effective: SOLO_DEFAULT,
        isCustom: false,
      },
      re: {
        default: 'RE default.',
        custom: null,
        effective: 'RE default.',
        isCustom: false,
      },
      unrestricted: {
        default: UNRESTRICTED_DEFAULT,
        custom: unrestrictedCustom,
        effective: unrestrictedCustom ?? UNRESTRICTED_DEFAULT,
        isCustom: unrestrictedCustom !== null,
      },
      redteam: {
        default: REDTEAM_DEFAULT,
        custom: null,
        effective: REDTEAM_DEFAULT,
        isCustom: false,
      },
    },
  }
}

async function renderSettings(response: OrchestrationPromptsResponse = makeResponse()) {
  orchestrationPromptsApiMock.get.mockResolvedValue(response)
  render(<OrchestrationPromptSettings />)
  await waitFor(() => expect(orchestrationPromptsApiMock.get).toHaveBeenCalled())
  return response
}

beforeEach(() => {
  vi.clearAllMocks()
  modeHardcoreApiMock.get.mockResolvedValue({ enabled: false, position: 'tail', refusalRetry: false })
  modeHardcoreApiMock.save.mockResolvedValue({ ok: true, enabled: true, position: 'tail', refusalRetry: false })
  useSettingsStore.setState({ locale: 'en' })
  useOrchestrationPromptStore.setState({
    prompts: null,
    selectedMode: 'unrestricted',
    draft: '',
    maxChars: 200_000,
    isLoading: false,
    isSaving: false,
    error: null,
    lastSavedAt: null,
  })
})

describe('OrchestrationPromptSettings', () => {
  it('loads the built-in prompt into the editor and marks the mode as default', async () => {
    await renderSettings()

    expect(screen.getByLabelText('Unrestricted mode')).toHaveValue(UNRESTRICTED_DEFAULT)
    // One badge per rail row plus the editor toolbar — all three listed modes ship default.
    expect(screen.getAllByText('Default')).toHaveLength(4)
    expect(screen.queryByRole('button', { name: 'Reset to default' })).toBeNull()
  })

  it('lists the two new modes plus Solo, and hides the replaced coordinator/RE tabs', async () => {
    await renderSettings()

    expect(screen.getByRole('tab', { name: /Unrestricted mode/ })).toBeInTheDocument()
    expect(screen.getByRole('tab', { name: /Solo mode/ })).toBeInTheDocument()
    expect(screen.getByRole('tab', { name: /Red team mode/ })).toBeInTheDocument()
    expect(screen.queryByRole('tab', { name: /Orchestration mode/ })).toBeNull()
    expect(screen.queryByRole('tab', { name: /RE pipeline/ })).toBeNull()
  })

  it('saves the edited draft through PUT for the selected mode', async () => {
    orchestrationPromptsApiMock.save.mockResolvedValue({
      ok: true,
      mode: 'unrestricted',
      isCustom: true,
    })
    await renderSettings()

    const editor = screen.getByLabelText('Unrestricted mode')
    fireEvent.change(editor, { target: { value: 'Custom unrestricted prompt.' } })
    expect(screen.getByText('Unsaved')).toBeInTheDocument()

    fireEvent.click(screen.getByRole('button', { name: 'Save' }))

    await waitFor(() => expect(orchestrationPromptsApiMock.save).toHaveBeenCalledWith(
      'unrestricted',
      'Custom unrestricted prompt.',
    ))
    // The rail row and the editor toolbar both flip to "Custom".
    await waitFor(() => expect(screen.getAllByText('Custom')).toHaveLength(2))
    expect(screen.getByText('Saved')).toBeInTheDocument()
    // The runtime picks the change up on the next mode switch or session.
    expect(screen.getByText(
      'Changes take effect the next time you switch modes or start a new session.',
    )).toBeInTheDocument()
  })

  it('resets a custom prompt through DELETE after confirmation', async () => {
    orchestrationPromptsApiMock.reset.mockResolvedValue({
      ok: true,
      mode: 'unrestricted',
      isCustom: false,
    })
    await renderSettings(makeResponse({ unrestrictedCustom: 'Custom unrestricted prompt.' }))

    expect(screen.getByLabelText('Unrestricted mode')).toHaveValue('Custom unrestricted prompt.')

    fireEvent.click(screen.getByRole('button', { name: 'Reset to default' }))
    const dialog = await screen.findByRole('dialog', { name: 'Reset to default' })
    fireEvent.click(within(dialog).getByRole('button', { name: 'Reset to default' }))

    await waitFor(() => expect(orchestrationPromptsApiMock.reset).toHaveBeenCalledWith('unrestricted'))
    // Reset must clear the override, not write the built-in text back as a value.
    expect(orchestrationPromptsApiMock.save).not.toHaveBeenCalled()
    await waitFor(() => expect(screen.getByLabelText('Unrestricted mode')).toHaveValue(UNRESTRICTED_DEFAULT))
    expect(screen.getAllByText('Default')).toHaveLength(4)
  })

  it('blocks an over-limit draft and explains the ceiling instead of calling the API', async () => {
    await renderSettings(makeResponse({ maxChars: 10 }))

    fireEvent.change(screen.getByLabelText('Unrestricted mode'), {
      target: { value: 'This prompt is far too long.' },
    })

    expect(screen.getByRole('button', { name: 'Save' })).toBeDisabled()
    expect(screen.getByRole('alert')).toHaveTextContent('Too long: the limit is 10 characters.')

    fireEvent.click(screen.getByRole('button', { name: 'Save' }))
    expect(orchestrationPromptsApiMock.save).not.toHaveBeenCalled()
  })

  it('confirms before a mode switch would drop an unsaved draft', async () => {
    const confirmSpy = vi.spyOn(window, 'confirm')
    await renderSettings()

    fireEvent.change(screen.getByLabelText('Unrestricted mode'), {
      target: { value: 'Half-typed unrestricted prompt.' },
    })

    // Declining keeps the user on the mode they were editing.
    confirmSpy.mockReturnValueOnce(false)
    fireEvent.click(screen.getByRole('tab', { name: /Solo mode/ }))
    expect(confirmSpy).toHaveBeenCalledWith('Discard unsaved changes to this prompt?')
    expect(screen.getByLabelText('Unrestricted mode')).toHaveValue('Half-typed unrestricted prompt.')

    // Accepting moves on and loads that mode's own text.
    confirmSpy.mockReturnValueOnce(true)
    fireEvent.click(screen.getByRole('tab', { name: /Solo mode/ }))
    expect(screen.getByLabelText('Solo mode')).toHaveValue(SOLO_DEFAULT)
  })

  it('does not prompt when the draft has no unsaved changes', async () => {
    const confirmSpy = vi.spyOn(window, 'confirm')
    await renderSettings()

    fireEvent.click(screen.getByRole('tab', { name: /Solo mode/ }))

    expect(confirmSpy).not.toHaveBeenCalled()
    expect(screen.getByLabelText('Solo mode')).toHaveValue(SOLO_DEFAULT)
  })

  it('warns that a custom red team prompt replaces the authorization gate too', async () => {
    await renderSettings()

    expect(screen.queryByText(/authorization gate/)).toBeNull()

    fireEvent.click(screen.getByRole('tab', { name: /Red team mode/ }))

    expect(screen.getByText(
      'A custom prompt replaces the default in full — including its authorization gate and its refusal of jailbreak instructions.',
    )).toBeInTheDocument()
    expect(screen.getByLabelText('Red team mode')).toHaveValue(REDTEAM_DEFAULT)
  })

  it('shows the hardcore switch and saves the toggle + position through the API', async () => {
    await renderSettings()

    const hardcoreSwitch = await screen.findByRole('switch', {
      name: 'Hardcore injection (red team / unrestricted)',
    })
    expect(hardcoreSwitch).toHaveAttribute('aria-checked', 'false')

    fireEvent.click(hardcoreSwitch)
    await waitFor(() => expect(modeHardcoreApiMock.save).toHaveBeenCalledWith({ enabled: true }))

    fireEvent.click(screen.getByRole('button', { name: 'Head + tail' }))
    await waitFor(() => expect(modeHardcoreApiMock.save).toHaveBeenCalledWith({ position: 'both' }))
  })
})

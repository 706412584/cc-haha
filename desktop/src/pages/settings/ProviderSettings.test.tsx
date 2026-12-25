import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import '@testing-library/jest-dom'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { providersApi } from '../../api/providers'
import { modelsApi } from '../../api/models'
import { ApiError } from '../../api/client'
import { getDesktopHost } from '../../lib/desktopHost'
import { useProviderStore } from '../../stores/providerStore'
import { useProviderCompatStore, PROVIDER_COMPAT_WARN_THRESHOLD } from '../../stores/providerCompatStore'
import { useSettingsStore } from '../../stores/settingsStore'
import { MAGPIE_BANNER_DISMISSED_KEY, useMagpieStore } from '../../stores/magpieStore'
import { BUNDLED_PROVIDER_PRESETS } from '../../config/providerPresets'
import { CLAUDE_CODE_IDENTITY_HEADERS } from '../../../../src/shared/clientIdentityTemplates'
import { CLAUDE_CODE_COMPAT_VERSION } from '../../../../src/constants/claudeCodeCompatibility'
import type { SavedProvider } from '../../types/provider'
import { ProviderSettings } from './ProviderSettings'
import { translate } from '../../i18n'

vi.mock('../../components/settings/ClaudeOfficialLogin', () => ({ ClaudeOfficialLogin: () => null }))
vi.mock('../../components/settings/ChatGPTOfficialLogin', () => ({ ChatGPTOfficialLogin: () => null }))
vi.mock('../../components/settings/GrokOfficialLogin', () => ({ GrokOfficialLogin: () => null }))
vi.mock('../../components/settings/DeepSeekAccountLogin', () => ({
  DeepSeekAccountLogin: () => <div data-testid="deepseek-account-login-stub" />,
}))
vi.mock('../../components/settings/OfficialProviderModelSettings', () => ({
  OfficialProviderModelSettings: ({ providerId }: { providerId: string }) => (
    <div data-testid="official-model-settings" data-provider-id={providerId} />
  ),
}))

const savedProviders: SavedProvider[] = ([
  ['xuanshuapi', '玄枢API', 'https://www.xuanshuapi.com', 'claude-sonnet-5'],
  ['fennoai', 'FennoAI', 'https://api.fenno.ai', 'claude-sonnet-5'],
  ['qiniuai', '七牛云 AI', 'https://api.qnaigc.com', 'deepseek/deepseek-v4-pro'],
] as const).map(([presetId, name, baseUrl, model]) => ({
  id: `saved-${presetId}`,
  presetId,
  name,
  baseUrl,
  apiKey: 'fake-saved-api-key',
  apiFormat: 'anthropic',
  models: { main: model, haiku: model, sonnet: model, opus: model },
}))

describe('DeepSeek preset defaults', () => {
  const originalState = useProviderStore.getState()

  afterEach(() => {
    cleanup()
    vi.restoreAllMocks()
    useProviderStore.setState(originalState)
  })

  it('fills and saves all five slots as Flash with 1M enabled', async () => {
    useProviderStore.setState({ presets: BUNDLED_PROVIDER_PRESETS })
    useSettingsStore.setState({ locale: 'en' })
    vi.spyOn(useSettingsStore.getState(), 'fetchAll').mockResolvedValue()
    vi.spyOn(providersApi, 'list').mockResolvedValue({ providers: [], activeId: null })
    vi.spyOn(providersApi, 'getSettings').mockResolvedValue({})
    const create = vi.spyOn(providersApi, 'create').mockImplementation(async (input) => ({
      provider: { ...input, id: 'new-deepseek', apiFormat: input.apiFormat ?? 'anthropic' },
    }))

    render(<ProviderSettings />)
    fireEvent.click(await screen.findByRole('button', { name: /Add Model/ }))
    const dialog = within(screen.getByRole('dialog'))
    fireEvent.click(dialog.getByRole('button', { name: 'DeepSeek' }))
    expect(dialog.getAllByDisplayValue('deepseek-flash')).toHaveLength(5)
    const contextCheckboxes = dialog.getAllByRole('checkbox', { name: /1M/ })
    expect(contextCheckboxes).toHaveLength(5)
    for (const checkbox of contextCheckboxes) expect(checkbox).toBeChecked()
    fireEvent.change(dialog.getAllByPlaceholderText('sk-...')[0]!, { target: { value: 'fake-deepseek-key' } })
    fireEvent.click(dialog.getByRole('button', { name: 'Add' }))

    await waitFor(() => expect(create).toHaveBeenCalledWith(expect.objectContaining({
      presetId: 'deepseek',
      models: {
        main: 'deepseek-flash', fable: 'deepseek-flash', haiku: 'deepseek-flash',
        sonnet: 'deepseek-flash', opus: 'deepseek-flash',
      },
      model1mSupport: { main: true, fable: true, haiku: true, sonnet: true, opus: true },
    })))
  })
})

describe('image generation protocol settings', () => {
  let originalPresets = useProviderStore.getState().presets
  beforeEach(() => {
    originalPresets = useProviderStore.getState().presets
    useProviderStore.setState({ presets: BUNDLED_PROVIDER_PRESETS })
    useSettingsStore.setState({ locale: 'en' })
    vi.spyOn(useSettingsStore.getState(), 'fetchAll').mockResolvedValue()
    vi.spyOn(providersApi, 'list').mockResolvedValue({ providers: [], activeId: null })
    vi.spyOn(providersApi, 'getSettings').mockResolvedValue({})
    vi.spyOn(providersApi, 'updateSettings').mockResolvedValue({ ok: true })
  })

  afterEach(() => {
    cleanup()
    vi.restoreAllMocks()
    useProviderStore.setState({ presets: originalPresets })
  })

  it.each(['gemini_native', 'xai_images'] as const)('keeps saved %s image protocol when editing other image fields', async (protocol) => {
    const provider: SavedProvider = {
      ...savedProviders[0]!, id: 'saved-image-provider',
      imageGeneration: { model: 'image-fixture', protocol, baseUrl: 'https://images.example.test/v1', apiKey: 'fake-image-key' },
    }
    vi.mocked(providersApi.list).mockResolvedValue({ providers: [provider], activeId: null })
    const update = vi.spyOn(providersApi, 'update').mockResolvedValue({ provider })
    render(<ProviderSettings />)
    fireEvent.click(within(await screen.findByTestId('provider-saved-image-provider')).getByRole('button', { name: 'Edit' }))
    const dialog = within(screen.getByRole('dialog'))
    fireEvent.change(dialog.getByRole('textbox', { name: /Image model/ }), { target: { value: 'image-fixture-updated' } })
    fireEvent.click(dialog.getByRole('button', { name: 'Save' }))
    await waitFor(() => expect(update).toHaveBeenCalledWith(provider.id, expect.objectContaining({
      imageGeneration: { model: 'image-fixture-updated', protocol, baseUrl: 'https://images.example.test/v1', apiKey: 'fake-image-key' },
    })))
  })

  it('defaults an older image configuration to OpenAI-compatible Images', async () => {
    const provider: SavedProvider = { ...savedProviders[0]!, id: 'old-images', imageGeneration: { model: 'old-image-model' } }
    vi.mocked(providersApi.list).mockResolvedValue({ providers: [provider], activeId: null })
    const update = vi.spyOn(providersApi, 'update').mockResolvedValue({ provider })
    render(<ProviderSettings />)
    fireEvent.click(within(await screen.findByTestId('provider-old-images')).getByRole('button', { name: 'Edit' }))
    const dialog = within(screen.getByRole('dialog'))
    expect(dialog.getByRole('combobox', { name: 'Image API protocol' })).toHaveValue('openai_images')
    fireEvent.click(dialog.getByRole('button', { name: 'Save' }))
    await waitFor(() => expect(update).toHaveBeenCalledWith(provider.id, expect.objectContaining({
      imageGeneration: { model: 'old-image-model', protocol: 'openai_images' },
    })))
  })

  it('saves a newly selected image protocol independently from the chat protocol', async () => {
    const create = vi.spyOn(providersApi, 'create').mockImplementation(async (input) => ({
      provider: { ...input, id: 'new-images', apiFormat: input.apiFormat ?? 'anthropic' },
    }))
    render(<ProviderSettings />)
    fireEvent.click(await screen.findByRole('button', { name: /Add Model/ }))
    const dialog = within(screen.getByRole('dialog'))
    fireEvent.click(dialog.getByRole('button', { name: 'AruHub' }))
    fireEvent.change(dialog.getAllByPlaceholderText('sk-...')[0]!, { target: { value: 'fake-new-key' } })
    fireEvent.click(dialog.getByRole('switch', { name: 'Enable image generation' }))
    fireEvent.change(dialog.getByRole('combobox', { name: 'Image API protocol' }), { target: { value: 'gemini_native' } })
    fireEvent.change(dialog.getByRole('textbox', { name: /Image model/ }), { target: { value: 'gemini-image-fixture' } })
    fireEvent.click(dialog.getByRole('button', { name: 'Add' }))
    await waitFor(() => expect(create).toHaveBeenCalledWith(expect.objectContaining({
      apiFormat: 'anthropic', imageGeneration: { model: 'gemini-image-fixture', protocol: 'gemini_native' },
    })))
  })

  it('applies the selected preset image protocol and resets to the default when switching presets', async () => {
    useProviderStore.setState({ presets: BUNDLED_PROVIDER_PRESETS.map((preset) => preset.id === 'aruhub'
      ? { ...preset, defaultImageGeneration: { model: 'grok-image-fixture', protocol: 'xai_images' as const } }
      : preset) })
    render(<ProviderSettings />)
    fireEvent.click(await screen.findByRole('button', { name: /Add Model/ }))
    const dialog = within(screen.getByRole('dialog'))
    fireEvent.click(dialog.getByRole('button', { name: 'AruHub' }))
    expect(dialog.getByRole('combobox', { name: 'Image API protocol' })).toHaveValue('xai_images')
    expect(dialog.getByRole('textbox', { name: /Image model/ })).toHaveValue('grok-image-fixture')
    fireEvent.click(dialog.getByRole('button', { name: 'Modelflare' }))
    expect(dialog.getByRole('switch', { name: 'Enable image generation' })).not.toBeChecked()
    fireEvent.click(dialog.getByRole('switch', { name: 'Enable image generation' }))
    expect(dialog.getByRole('combobox', { name: 'Image API protocol' })).toHaveValue('openai_images')
  })
})

describe('active sponsor providers', () => {
  beforeEach(() => {
    useSettingsStore.setState({ locale: 'en' })
    vi.spyOn(useSettingsStore.getState(), 'fetchAll').mockResolvedValue()
    vi.spyOn(providersApi, 'list').mockResolvedValue({ providers: [], activeId: null })
    vi.spyOn(providersApi, 'getSettings').mockResolvedValue({})
    vi.spyOn(providersApi, 'updateSettings').mockResolvedValue({ ok: true })
  })

  afterEach(() => {
    cleanup()
    vi.restoreAllMocks()
  })

  // Code Council fork policy: the upstream sponsor row (featured presets, "New"/"Sponsor"
  // badges and referral links) is deliberately removed. AruHub stays selectable, but with no
  // promo copy and no `?aff=` referral on its signup link.
  it('keeps AruHub selectable with no sponsor badges and no referral link', async () => {
    const create = vi.spyOn(providersApi, 'create').mockImplementation(async (input) => ({
      provider: { ...input, id: 'saved-aruhub', apiFormat: input.apiFormat ?? 'anthropic' },
    }))
    const open = vi.spyOn(getDesktopHost().shell, 'open').mockResolvedValue()
    render(<ProviderSettings />)
    fireEvent.click(await screen.findByRole('button', { name: /Add Model/ }))
    const dialog = within(screen.getByRole('dialog'))
    const sponsor = dialog.getByRole('button', { name: 'AruHub' })
    // Fork de-advertising policy: no New/Sponsor badges on preset pills.
    // Upstream retired Atlas Cloud (tombstone), so it is no longer offered.
    expect(within(sponsor).queryByText('New')).not.toBeInTheDocument()
    expect(within(sponsor).queryByLabelText('Sponsor')).not.toBeInTheDocument()
    expect(dialog.queryByRole('button', { name: 'Atlas Cloud' })).not.toBeInTheDocument()
    fireEvent.click(sponsor)
    expect(dialog.getByDisplayValue('https://agent.aruhub.com')).toBeInTheDocument()
    expect(dialog.getAllByDisplayValue('claude-opus-5-5')).toHaveLength(2)
    expect(dialog.getAllByDisplayValue('claude-sonnet-5-5')).toHaveLength(2)
    // No signup offer copy survives the de-advertising policy.
    expect(dialog.queryByText(/注册即送 1 美元全模型通用额度/)).not.toBeInTheDocument()
    // `apiKeyUrl` is stripped from the preset, so the "Get API Key" shortcut is gone too —
    // nothing in the dialog may open a link carrying a referral code.
    expect(dialog.queryByRole('button', { name: /Get API Key/ })).not.toBeInTheDocument()
    expect(open).not.toHaveBeenCalled()
    fireEvent.change(dialog.getAllByPlaceholderText('sk-...')[0]!, { target: { value: 'fake-aruhub-key' } })
    fireEvent.click(dialog.getByRole('button', { name: 'Add' }))
    await waitFor(() => expect(create).toHaveBeenCalledWith(expect.objectContaining({
      presetId: 'aruhub',
      baseUrl: 'https://agent.aruhub.com',
      apiFormat: 'anthropic',
      authStrategy: 'api_key',
      apiKey: 'fake-aruhub-key',
      models: { main: 'claude-opus-5-5', haiku: 'claude-sonnet-5-5', sonnet: 'claude-sonnet-5-5', opus: 'claude-opus-5-5' },
    })))
  })

  it('fetches models through the proxy mode chosen in the form, not the global one', async () => {
    const fetchModels = vi.spyOn(providersApi, 'fetchModels').mockResolvedValue({
      ok: true,
      endpoint: 'https://modelflare.dev/v1/models',
      models: [{ id: 'claude-opus-5-5', ownedBy: 'anthropic' }],
    })
    render(<ProviderSettings />)
    fireEvent.click(await screen.findByRole('button', { name: /Add Model/ }))
    const dialog = within(screen.getByRole('dialog'))
    fireEvent.click(dialog.getByRole('button', { name: 'Modelflare' }))
    fireEvent.change(dialog.getAllByPlaceholderText('sk-...')[0]!, { target: { value: 'fake-modelflare-key' } })
    fireEvent.click(dialog.getByRole('radio', { name: 'Direct' }))
    fireEvent.click(dialog.getByRole('button', { name: 'Fetch models' }))
    await waitFor(() => expect(fetchModels).toHaveBeenCalledWith({
      baseUrl: 'https://modelflare.dev', apiKey: 'fake-modelflare-key', proxy: { mode: 'direct' },
    }))
  })

  it('adds Modelflare as a plain preset with model discovery and Claude 5.5 defaults', async () => {
    const create = vi.spyOn(providersApi, 'create').mockImplementation(async (input) => ({
      provider: { ...input, id: 'saved-modelflare', apiFormat: input.apiFormat ?? 'anthropic' },
    }))
    const fetchModels = vi.spyOn(providersApi, 'fetchModels').mockResolvedValue({
      ok: true,
      endpoint: 'https://modelflare.dev/v1/models',
      models: [
        { id: 'claude-opus-5-5', ownedBy: 'anthropic' },
        { id: 'claude-sonnet-5-5', ownedBy: 'anthropic' },
        { id: 'claude-haiku-5-5', ownedBy: 'anthropic' },
      ],
    })
    const open = vi.spyOn(getDesktopHost().shell, 'open').mockResolvedValue()
    render(<ProviderSettings />)
    fireEvent.click(await screen.findByRole('button', { name: /Add Model/ }))
    const dialog = within(screen.getByRole('dialog'))
    const sponsor = dialog.getByRole('button', { name: 'Modelflare' })
    expect(sponsor.previousElementSibling).toBe(dialog.getByRole('button', { name: 'AruHub' }))
    // This fork strips the sponsored featured slots: no New badge, no Sponsor
    // star. The preset is offered as an ordinary entry (FORK_CUSTOMIZATIONS B).
    // Upstream retired Atlas Cloud (tombstone) and the fork keeps that
    // retirement; ApiSmart stays selectable per the fork's own preset policy.
    expect(within(sponsor).queryByText('New')).not.toBeInTheDocument()
    expect(within(sponsor).queryByLabelText('Sponsor')).not.toBeInTheDocument()
    expect(sponsor.querySelector('img')?.getAttribute('src')).toContain('modelflare-logo')
    expect(dialog.getByRole('button', { name: 'AruHub' }).querySelector('img')?.getAttribute('src')).toContain('aruhub-logo')
    expect(dialog.queryByRole('button', { name: 'Atlas Cloud' })).not.toBeInTheDocument()
    expect(dialog.getByRole('button', { name: 'ApiSmart' })).toBeInTheDocument()

    fireEvent.click(sponsor)
    expect(dialog.getByDisplayValue('https://modelflare.dev')).toBeInTheDocument()
    expect(dialog.getAllByDisplayValue('claude-opus-5-5')).toHaveLength(2)
    expect(dialog.getByDisplayValue('claude-sonnet-5-5')).toBeInTheDocument()
    expect(dialog.getByDisplayValue('claude-haiku-5-5')).toBeInTheDocument()
    expect(dialog.getByRole('button', { name: 'Fetch models' })).toBeDisabled()
    fireEvent.click(dialog.getByRole('button', { name: /Get API Key/ }))
    expect(open).toHaveBeenCalledWith('https://modelflare.dev/sign-up?utm_source=github&utm_campaign=cchaha')

    fireEvent.change(dialog.getAllByPlaceholderText('sk-...')[0]!, { target: { value: 'fake-modelflare-key' } })
    fireEvent.click(dialog.getByRole('button', { name: 'Fetch models' }))
    await waitFor(() => expect(fetchModels).toHaveBeenCalledWith({
      baseUrl: 'https://modelflare.dev', apiKey: 'fake-modelflare-key',
    }))
    await dialog.findByText(/Model list loaded \(3\)/)
    fireEvent.click(dialog.getByRole('button', { name: 'Add' }))
    await waitFor(() => expect(create).toHaveBeenCalledWith(expect.objectContaining({
      presetId: 'modelflare',
      baseUrl: 'https://modelflare.dev',
      apiFormat: 'anthropic',
      authStrategy: 'auth_token',
      apiKey: 'fake-modelflare-key',
      models: {
        main: 'claude-opus-5-5', haiku: 'claude-haiku-5-5',
        sonnet: 'claude-sonnet-5-5', opus: 'claude-opus-5-5',
      },
      modelContextWindows: {
        'claude-opus-5-5': 1000000, 'claude-sonnet-5-5': 1000000, 'claude-haiku-5-5': 1000000,
      },
    })))
  })

  it('lets a preset switch protocol while the preset endpoint stays put', async () => {
    const create = vi.spyOn(providersApi, 'create').mockImplementation(async (input) => ({
      provider: { ...input, id: 'saved-aruhub', apiFormat: input.apiFormat ?? 'anthropic' },
    }))
    render(<ProviderSettings />)
    fireEvent.click(await screen.findByRole('button', { name: /Add Model/ }))
    const dialog = within(screen.getByRole('dialog'))
    fireEvent.click(dialog.getByRole('button', { name: 'AruHub' }))

    // AruHub is an Anthropic-endpoint preset that also serves OpenAI, so the
    // protocol starts on the preset's own value and is the user's to change.
    const formatTrigger = dialog.getByRole('button', { name: /Anthropic Messages \(native protocol\)/ })
    expect(dialog.queryByText(/point the base URL at an endpoint that serves it/)).not.toBeInTheDocument()

    fireEvent.click(formatTrigger)
    fireEvent.click(await screen.findByRole('option', { name: /OpenAI Chat Completions/ }))

    expect(dialog.getByText(/point the base URL at an endpoint that serves it/)).toBeInTheDocument()
    // The address is the user's to replace, so switching must not rewrite it.
    expect(dialog.getByDisplayValue('https://agent.aruhub.com')).toBeInTheDocument()

    fireEvent.change(dialog.getAllByPlaceholderText('sk-...')[0]!, { target: { value: 'fake-aruhub-key' } })
    fireEvent.click(dialog.getByRole('button', { name: 'Add' }))
    await waitFor(() => expect(create).toHaveBeenCalledWith(expect.objectContaining({
      presetId: 'aruhub',
      baseUrl: 'https://agent.aruhub.com',
      apiFormat: 'openai_chat',
      apiKey: 'fake-aruhub-key',
    })))
  })

  it('does not warn about the endpoint while a preset keeps its own protocol', async () => {
    const originalPresets = useProviderStore.getState().presets
    useProviderStore.setState({
      presets: [
        ...BUNDLED_PROVIDER_PRESETS,
        {
          id: 'openai-chat-fixture',
          name: 'OpenAI Chat Fixture',
          baseUrl: 'https://openai-fixture.invalid',
          apiFormat: 'openai_chat',
          defaultModels: { main: 'fixture-model', haiku: 'fixture-model', sonnet: 'fixture-model', opus: 'fixture-model' },
          needsApiKey: true,
          websiteUrl: '',
        },
      ],
    })
    try {
      render(<ProviderSettings />)
      fireEvent.click(await screen.findByRole('button', { name: /Add Model/ }))
      const dialog = within(screen.getByRole('dialog'))
      fireEvent.click(dialog.getByRole('button', { name: 'OpenAI Chat Fixture' }))

      expect(dialog.getByRole('button', { name: /OpenAI Chat Completions \(local protocol translation\)/ })).toBeInTheDocument()
      expect(dialog.queryByText(/point the base URL at an endpoint that serves it/)).not.toBeInTheDocument()
    } finally {
      cleanup()
      useProviderStore.setState({ presets: originalPresets })
    }
  })

  it('preserves image generation disabled on an older saved ApiSmart provider', async () => {
    vi.mocked(providersApi.list).mockResolvedValue({ providers: [{
      ...savedProviders[0]!, id: 'old-apismart', presetId: 'apismart', name: 'ApiSmart',
      baseUrl: 'https://gw.apismart.ai/v1', apiFormat: 'openai_chat',
    }], activeId: null })
    render(<ProviderSettings />)
    const card = await screen.findByTestId('provider-old-apismart')
    fireEvent.click(within(card).getByRole('button', { name: 'Edit' }))
    expect(within(screen.getByRole('dialog')).getByRole('switch', { name: 'Enable image generation' }))
      .not.toBeChecked()
  })

  it('keeps ApiSmart selectable as a new provider alongside a saved one', async () => {
    vi.mocked(providersApi.list).mockResolvedValue({ providers: [{
      ...savedProviders[0]!, id: 'old-apismart', presetId: 'apismart', name: 'ApiSmart',
      baseUrl: 'https://gw.apismart.ai/v1', apiFormat: 'openai_chat',
    }], activeId: null })
    render(<ProviderSettings />)
    expect(await screen.findByTestId('provider-old-apismart')).toHaveTextContent('ApiSmart')

    fireEvent.click(screen.getByRole('button', { name: /Add Model/ }))
    const dialog = within(screen.getByRole('dialog'))
    expect(dialog.getByRole('button', { name: 'Modelflare' })).toBeInTheDocument()
    // Upstream retired Atlas Cloud (tombstone accepted by this merge); the
    // fork keeps ApiSmart usable for new providers (section B).
    expect(dialog.queryByRole('button', { name: 'Atlas Cloud' })).not.toBeInTheDocument()
    expect(dialog.getByRole('button', { name: 'ApiSmart' })).toBeInTheDocument()
  })

  it('keeps a saved Atlas Cloud provider editable while no longer offering it as a new provider', async () => {
    vi.mocked(providersApi.list).mockResolvedValue({ providers: [{
      ...savedProviders[0]!, id: 'old-atlascloud', presetId: 'atlascloud', name: 'Atlas Cloud',
      baseUrl: 'https://api.atlascloud.ai', apiFormat: 'openai_chat',
    }], activeId: null })
    render(<ProviderSettings />)
    const card = await screen.findByTestId('provider-old-atlascloud')
    expect(card).toHaveTextContent('Atlas Cloud')

    fireEvent.click(within(card).getByRole('button', { name: 'Edit' }))
    const editDialog = within(screen.getByRole('dialog'))
    expect(editDialog.getByDisplayValue('https://api.atlascloud.ai')).toBeInTheDocument()
    expect(editDialog.queryByRole('button', { name: /Get API Key/ })).not.toBeInTheDocument()
    fireEvent.click(editDialog.getByRole('button', { name: 'Cancel' }))

    fireEvent.click(screen.getByRole('button', { name: /Add Model/ }))
    const addDialog = within(screen.getByRole('dialog'))
    expect(addDialog.getByRole('button', { name: 'Modelflare' })).toBeInTheDocument()
    expect(addDialog.queryByRole('button', { name: 'Atlas Cloud' })).not.toBeInTheDocument()
  })
})

describe('built-in DeepSeek Account provider', () => {
  beforeEach(() => {
    useSettingsStore.setState({ locale: 'en' })
    vi.spyOn(useSettingsStore.getState(), 'fetchAll').mockResolvedValue()
    vi.spyOn(useSettingsStore.getState(), 'setModel').mockResolvedValue()
    vi.spyOn(providersApi, 'getSettings').mockResolvedValue({})
    vi.spyOn(providersApi, 'getOfficialModels').mockResolvedValue({
      models: { main: 'deepseek-v4-pro[1m]', haiku: 'deepseek-v4-flash', sonnet: 'deepseek-v4-pro[1m]', opus: 'deepseek-v4-pro[1m]' },
    })
    useProviderStore.setState({
      providers: [], activeId: null, hasLoadedProviders: false, isLoading: false,
      providerOrder: ['claude-official', 'openai-official', 'grok-official', 'deepseek-account'],
    })
  })

  afterEach(() => {
    cleanup()
    vi.restoreAllMocks()
  })

  it('lists the account provider, activates it and then shows its login and model mapping', async () => {
    let activeId: string | null = null
    vi.spyOn(providersApi, 'list').mockImplementation(async () => ({ providers: [], activeId }))
    const activate = vi.spyOn(providersApi, 'activate').mockImplementation(async (id) => {
      activeId = id
      return { ok: true }
    })

    render(<ProviderSettings />)
    fireEvent.click(await screen.findByRole('tab', { name: /Official sign-in/ }))

    const card = await screen.findByTestId('deepseek-account-provider')
    expect(within(card).getByText('DeepSeek Account')).toBeInTheDocument()
    expect(within(card).getByText(/no API key required/)).toBeInTheDocument()
    expect(within(card).queryByTestId('deepseek-account-login-stub')).not.toBeInTheDocument()

    fireEvent.click(within(card).getByRole('button', { name: /DeepSeek Account/ }))

    await waitFor(() => expect(activate).toHaveBeenCalledWith('deepseek-account'))
    expect(await within(card).findByTestId('deepseek-account-login-stub')).toBeInTheDocument()
    expect(within(card).getByTestId('official-model-settings')).toHaveAttribute('data-provider-id', 'deepseek-account')
    expect(within(card).getByText('Default')).toBeInTheDocument()
  })

  it('shows no account login for the browser (phone) settings view', async () => {
    vi.spyOn(providersApi, 'list').mockResolvedValue({ providers: [], activeId: 'deepseek-account' })

    render(<ProviderSettings browserMode />)

    const card = await screen.findByTestId('deepseek-account-provider')
    expect(within(card).getByText('DeepSeek Account')).toBeInTheDocument()
    expect(within(card).queryByTestId('deepseek-account-login-stub')).not.toBeInTheDocument()
  })
})

describe('retired sponsor providers', () => {
  beforeEach(() => {
    useSettingsStore.setState({ locale: 'en' })
    vi.spyOn(useSettingsStore.getState(), 'fetchAll').mockResolvedValue()
    vi.spyOn(providersApi, 'list').mockResolvedValue({ providers: savedProviders, activeId: null })
    vi.spyOn(providersApi, 'getSettings').mockResolvedValue({})
    vi.spyOn(providersApi, 'updateSettings').mockResolvedValue({ ok: true })
  })

  afterEach(() => {
    cleanup()
    vi.restoreAllMocks()
  })

  it('explains why a remote endpoint change needs an explicit key and allows retry', async () => {
    const provider = { ...savedProviders[0]!, apiKey: '' }
    vi.mocked(providersApi.list).mockResolvedValue({ providers: [provider], activeId: null })
    const update = vi.spyOn(providersApi, 'update')
      .mockRejectedValueOnce(new ApiError(400, { code: 'REMOTE_PROVIDER_CREDENTIAL_REQUIRED' }))
      .mockResolvedValue({ provider })
    render(<ProviderSettings browserMode />)
    fireEvent.click(within(await screen.findByTestId(`provider-${provider.id}`)).getByRole('button', { name: 'Edit' }))
    const dialog = within(screen.getByRole('dialog'))
    fireEvent.change(dialog.getByDisplayValue(provider.baseUrl), { target: { value: 'https://replacement.invalid' } })
    fireEvent.click(dialog.getByRole('button', { name: 'Save' }))
    expect(await dialog.findByRole('alert')).toHaveTextContent('enter the model or image API key again')
    expect(screen.getByRole('dialog')).toBeInTheDocument()
    fireEvent.change(dialog.getAllByPlaceholderText('sk-...')[0]!, { target: { value: 'fake-explicit-new-key' } })
    fireEvent.click(dialog.getByRole('button', { name: 'Save' }))
    await waitFor(() => expect(update).toHaveBeenLastCalledWith(provider.id, expect.objectContaining({ apiKey: 'fake-explicit-new-key', baseUrl: 'https://replacement.invalid' })))
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument())
  })

  it('does not copy the CLI proxy placeholder into the provider key field', async () => {
    const provider = { ...savedProviders[0]!, apiKey: 'sk-real-provider-key' }
    vi.mocked(providersApi.list).mockResolvedValue({ providers: [provider], activeId: null })
    render(<ProviderSettings />)
    fireEvent.click(within(await screen.findByTestId(`provider-${provider.id}`)).getByRole('button', { name: 'Edit' }))
    const dialog = within(screen.getByRole('dialog'))

    // A proxied provider's runtime env carries `proxy-managed` for the CLI.
    // Editing the settings JSON must not treat it as the provider's real key,
    // or Save rewrites the saved credential with the placeholder.
    fireEvent.change(dialog.getByRole('textbox', { name: 'Settings JSON' }), {
      target: { value: JSON.stringify({ env: { ANTHROPIC_API_KEY: 'proxy-managed' } }) },
    })

    const keyInput = dialog.getAllByPlaceholderText('sk-...')[0] as HTMLInputElement
    expect(keyInput.value).toBe('sk-real-provider-key')
  })

  it('loads saved providers while hiding their add-provider chips', async () => {
    render(<ProviderSettings />)
    for (const provider of savedProviders) {
      expect(await screen.findByTestId(`provider-${provider.id}`)).toHaveTextContent(provider.name)
    }
    expect(useProviderStore.getState().providers).toEqual(savedProviders)

    fireEvent.click(screen.getByRole('button', { name: /Add Model/ }))
    const dialog = within(screen.getByRole('dialog'))
    for (const provider of savedProviders) {
      expect(dialog.queryByRole('button', { name: provider.name })).not.toBeInTheDocument()
    }
    expect(dialog.getByRole('button', { name: 'Modelflare' })).toBeInTheDocument()
    expect(dialog.queryByRole('button', { name: 'Atlas Cloud' })).not.toBeInTheDocument()
    expect(dialog.getByRole('button', { name: 'Custom API' })).toBeInTheDocument()
  })

  it('labels the custom preset in the active locale and prefills that label as the name', async () => {
    useSettingsStore.setState({ locale: 'zh' })
    render(<ProviderSettings />)
    await screen.findByTestId(`provider-${savedProviders[0]!.id}`)

    fireEvent.click(screen.getByRole('button', { name: /添加模型/ }))
    const dialog = within(screen.getByRole('dialog'))
    expect(dialog.queryByRole('button', { name: 'Custom' })).not.toBeInTheDocument()
    fireEvent.click(dialog.getByRole('button', { name: '自定义模型 API' }))
    expect(dialog.getByLabelText(/配置名称/)).toHaveValue('自定义模型 API')
  })

  it.each(savedProviders)('edits and saves an existing $presetId provider without losing its connection', async (provider) => {
    const update = vi.spyOn(providersApi, 'update').mockImplementation(async (id, input) => {
      expect(id).toBe(provider.id)
      const updated = { ...provider, ...input } as SavedProvider
      vi.mocked(providersApi.list).mockResolvedValue({
        providers: savedProviders.map((saved) => saved.id === id ? updated : saved),
        activeId: null,
      })
      return { provider: updated }
    })
    render(<ProviderSettings />)
    const card = await screen.findByTestId(`provider-${provider.id}`)
    fireEvent.click(within(card).getByRole('button', { name: 'Edit' }))

    const dialog = within(screen.getByRole('dialog'))
    expect(dialog.getByDisplayValue(provider.baseUrl)).toBeInTheDocument()
    expect(dialog.queryByRole('button', { name: /Get API Key/ })).not.toBeInTheDocument()
    fireEvent.change(dialog.getByDisplayValue(provider.name), { target: { value: `${provider.name} edited` } })
    fireEvent.click(dialog.getByRole('button', { name: 'Save' }))

    await waitFor(() => expect(update).toHaveBeenCalledWith(provider.id, expect.objectContaining({
      name: `${provider.name} edited`,
      baseUrl: provider.baseUrl,
      apiKey: provider.apiKey,
      apiFormat: provider.apiFormat,
      authStrategy: 'auth_token',
      models: provider.models,
      modelContextWindows: { [provider.models.main]: 1000000 },
    })))
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument())
    expect(useProviderStore.getState().providers.find((saved) => saved.id === provider.id))
      .toMatchObject({ ...provider, name: `${provider.name} edited` })
    expect(screen.getByTestId(`provider-${provider.id}`)).toHaveTextContent(`${provider.name} edited`)
  })
})

describe('provider request compatibility', () => {
  const provider = {
    ...savedProviders[0]!, id: 'compat-provider', apiFormat: 'openai_chat' as const,
    requestCompatibility: { maxOutputTokens: 64000, sampling: 'unsupported' as const, futureOption: { keep: true } },
  }
  beforeEach(() => {
    useSettingsStore.setState({ locale: 'en' })
    vi.spyOn(useSettingsStore.getState(), 'fetchAll').mockResolvedValue()
    // The provider is the default: only the default's edits are written to
    // cc-haha/settings.json, which these tests inspect.
    vi.spyOn(providersApi, 'list').mockResolvedValue({ providers: [provider], activeId: provider.id })
    vi.spyOn(providersApi, 'getSettings').mockResolvedValue({ env: { CUSTOM_ENV: 'keep' }, futureSetting: true })
    vi.spyOn(providersApi, 'updateSettings').mockResolvedValue({ ok: true })
    vi.spyOn(providersApi, 'update').mockImplementation(async (_id, input) => ({ provider: { ...provider, ...input } as SavedProvider }))
  })
  afterEach(() => { cleanup(); vi.restoreAllMocks() })
  const open = async () => {
    render(<ProviderSettings />)
    const card = await screen.findByTestId('provider-compat-provider')
    fireEvent.click(within(card).getByRole('button', { name: 'Edit' }))
    const dialog = within(screen.getByRole('dialog'))
    await waitFor(() => expect((dialog.getByRole('textbox', { name: 'Settings JSON' }) as HTMLTextAreaElement).value).toContain('CUSTOM_ENV'))
    return dialog
  }
  it('loads, edits and saves compatibility while preserving unknown provider fields', async () => {
    const dialog = await open()
    const budget = dialog.getByRole('textbox', { name: 'Reply output budget' })
    const imageGeneration = dialog.getByRole('switch', { name: 'Enable image generation' })
    const settingsJson = dialog.getByRole('textbox', { name: 'Settings JSON' })
    expect(settingsJson.compareDocumentPosition(imageGeneration) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
    expect(budget).toHaveValue('64000')
    fireEvent.change(budget, { target: { value: '48000' } })
    fireEvent.click(dialog.getByRole('button', { name: 'Advanced compatibility' }))
    expect(dialog.getByRole('combobox', { name: 'Sampling parameters' })).toHaveValue('unsupported')
    fireEvent.change(dialog.getByRole('combobox', { name: 'Output token field' }), { target: { value: 'max_completion_tokens' } })
    fireEvent.click(dialog.getByRole('button', { name: 'Save' }))
    await waitFor(() => expect(providersApi.update).toHaveBeenCalledWith('compat-provider', expect.objectContaining({ requestCompatibility: { maxOutputTokens: 48000, sampling: 'unsupported', outputTokenField: 'max_completion_tokens', futureOption: { keep: true } } })))
    const settings = vi.mocked(providersApi.updateSettings).mock.calls.at(-1)?.[0]
    expect(settings).not.toHaveProperty('requestCompatibility')
    expect(settings).toMatchObject({ futureSetting: true, env: { CUSTOM_ENV: 'keep', CLAUDE_CODE_PROVIDER_MAX_OUTPUT_TOKENS: '48000' } })
  })
  it('disables save for invalid budgets and clearing sends null', async () => {
    const dialog = await open()
    fireEvent.change(dialog.getByRole('textbox', { name: 'Reply output budget' }), { target: { value: '-3' } })
    expect(dialog.getByRole('button', { name: 'Save' })).toBeDisabled()
    expect(dialog.getByRole('alert')).toHaveTextContent('positive whole number')
    fireEvent.click(dialog.getByRole('button', { name: 'Reset compatibility' }))
    fireEvent.click(dialog.getByRole('button', { name: 'Save' }))
    await waitFor(() => expect(providersApi.update).toHaveBeenCalledWith('compat-provider', expect.objectContaining({ requestCompatibility: null })))
    expect(vi.mocked(providersApi.updateSettings).mock.calls.at(-1)?.[0]).not.toHaveProperty('env.CLAUDE_CODE_PROVIDER_MAX_OUTPUT_TOKENS')
  })
  it('raw JSON updates and removes the same provider configuration', async () => {
    const dialog = await open()
    const editor = dialog.getByRole('textbox', { name: 'Settings JSON' })
    const parsed = JSON.parse((editor as HTMLTextAreaElement).value)
    parsed.requestCompatibility = { maxOutputTokens: 42000, reasoning: 'unsupported' }
    fireEvent.change(editor, { target: { value: JSON.stringify(parsed) } })
    expect(dialog.getByRole('textbox', { name: 'Reply output budget' })).toHaveValue('42000')
    const next = JSON.parse((editor as HTMLTextAreaElement).value)
    delete next.requestCompatibility
    fireEvent.change(editor, { target: { value: JSON.stringify(next) } })
    expect(dialog.getByRole('textbox', { name: 'Reply output budget' })).toHaveValue('')
    fireEvent.click(dialog.getByRole('button', { name: 'Save' }))
    await waitFor(() => expect(providersApi.update).toHaveBeenCalledWith('compat-provider', expect.objectContaining({ requestCompatibility: null, baseUrl: provider.baseUrl })))
  })
  it('shows Responses capabilities without Chat-only token parameter controls', async () => {
    vi.mocked(providersApi.list).mockResolvedValue({ providers: [{ ...provider, apiFormat: 'openai_responses' }], activeId: provider.id })
    const dialog = await open()
    fireEvent.click(dialog.getByRole('button', { name: 'Advanced compatibility' }))
    expect(dialog.queryByRole('combobox', { name: 'Output token field' })).not.toBeInTheDocument()
    expect(dialog.getByRole('combobox', { name: 'Reasoning parameters' })).toBeInTheDocument()
  })
  it('shows the reply output budget for Anthropic providers and saves it budget-only', async () => {
    // The fixture carries OpenAI-compat knobs (sampling, futureOption) that do
    // not apply to a native Anthropic endpoint. For Anthropic the editor keeps
    // the budget visible and editable, hides the advanced controls, and strips
    // any stale compat options on save so they cannot leak into the provider.
    vi.mocked(providersApi.list).mockResolvedValue({ providers: [{ ...provider, apiFormat: 'anthropic' }], activeId: provider.id })
    const dialog = await open()
    const budget = dialog.getByRole('textbox', { name: 'Reply output budget' })
    expect(budget).toHaveValue('64000')
    expect(dialog.queryByRole('button', { name: 'Advanced compatibility' })).not.toBeInTheDocument()
    fireEvent.change(budget, { target: { value: '4096' } })
    fireEvent.click(dialog.getByRole('button', { name: 'Save' }))
    await waitFor(() => expect(providersApi.update).toHaveBeenCalledWith('compat-provider', expect.objectContaining({
      apiFormat: 'anthropic',
      // Exact object match: sampling/futureOption must be gone, not just omitted from the assertion.
      requestCompatibility: { maxOutputTokens: 4096 },
    })))
    const settings = vi.mocked(providersApi.updateSettings).mock.calls.at(-1)?.[0]
    expect(settings).not.toHaveProperty('requestCompatibility')
    expect(settings).toMatchObject({ env: { CUSTOM_ENV: 'keep', CLAUDE_CODE_PROVIDER_MAX_OUTPUT_TOKENS: '4096' } })
  })
})

/**
 * cc-haha/settings.json holds the default provider's runtime env, and every session
 * on the default (Claude Official included) reads it. Saving any other provider
 * must not rewrite it, or the default starts sending to that provider (#1806).
 */
describe('default provider settings ownership', () => {
  const originalState = useProviderStore.getState()
  const originalSettingsState = useSettingsStore.getState()

  beforeEach(() => {
    useProviderStore.setState({ presets: BUNDLED_PROVIDER_PRESETS })
    useSettingsStore.setState({ locale: 'en' })
    vi.spyOn(useSettingsStore.getState(), 'fetchAll').mockResolvedValue()
    vi.spyOn(providersApi, 'updateSettings').mockResolvedValue({ ok: true })
  })
  afterEach(() => {
    cleanup()
    vi.restoreAllMocks()
    useProviderStore.setState(originalState)
    useSettingsStore.setState(originalSettingsState)
  })

  const settingsJsonOf = (dialog: ReturnType<typeof within>) =>
    (dialog.getByRole('textbox', { name: 'Settings JSON' }) as HTMLTextAreaElement).value

  it('adds a provider while Claude Official is the default without rewriting its settings', async () => {
    vi.spyOn(providersApi, 'list').mockResolvedValue({ providers: [], activeId: null })
    vi.spyOn(providersApi, 'getSettings').mockResolvedValue({ skipWebFetchPreflight: true })
    const create = vi.spyOn(providersApi, 'create').mockImplementation(async (input) => ({
      provider: { ...input, id: 'new-relay', apiFormat: input.apiFormat ?? 'anthropic' },
    }))

    render(<ProviderSettings />)
    fireEvent.click(await screen.findByRole('button', { name: /Add Model/ }))
    const dialog = within(screen.getByRole('dialog'))
    fireEvent.click(dialog.getByRole('button', { name: 'DeepSeek' }))
    // The preview is built: it shows the new provider's endpoint and model env.
    await waitFor(() => expect(settingsJsonOf(dialog)).toContain('ANTHROPIC_BASE_URL'))
    fireEvent.change(dialog.getAllByPlaceholderText('sk-...')[0]!, { target: { value: 'fake-deepseek-key' } })
    fireEvent.click(dialog.getByRole('button', { name: 'Add' }))

    await waitFor(() => expect(create).toHaveBeenCalledWith(expect.objectContaining({ presetId: 'deepseek' })))
    expect(providersApi.updateSettings).not.toHaveBeenCalled()
  })

  it('saves a provider that is not the default without rewriting the default settings', async () => {
    vi.spyOn(providersApi, 'list').mockResolvedValue({ providers: savedProviders, activeId: 'saved-xuanshuapi' })
    vi.spyOn(providersApi, 'getSettings').mockResolvedValue({
      env: { ANTHROPIC_BASE_URL: 'https://www.xuanshuapi.com', ANTHROPIC_MODEL: 'claude-sonnet-5' },
    })
    const update = vi.spyOn(providersApi, 'update').mockImplementation(async (id, input) => ({
      provider: { ...savedProviders.find((saved) => saved.id === id)!, ...input } as SavedProvider,
    }))

    render(<ProviderSettings />)
    const card = await screen.findByTestId('provider-saved-fennoai')
    fireEvent.click(within(card).getByRole('button', { name: 'Edit' }))
    const dialog = within(screen.getByRole('dialog'))
    await waitFor(() => expect(settingsJsonOf(dialog)).toContain('https://api.fenno.ai'))
    fireEvent.click(dialog.getByRole('button', { name: 'Save' }))

    await waitFor(() => expect(update).toHaveBeenCalledWith('saved-fennoai', expect.objectContaining({ baseUrl: 'https://api.fenno.ai' })))
    expect(providersApi.updateSettings).not.toHaveBeenCalled()
  })

  it('says the preview applies once the provider is the default', async () => {
    vi.spyOn(providersApi, 'list').mockResolvedValue({ providers: [], activeId: null })
    vi.spyOn(providersApi, 'getSettings').mockResolvedValue({})

    render(<ProviderSettings />)
    fireEvent.click(await screen.findByRole('button', { name: /Add Model/ }))
    const dialog = within(screen.getByRole('dialog'))
    fireEvent.click(dialog.getByRole('button', { name: 'DeepSeek' }))

    expect(dialog.getByText(/once this provider is the default/)).toBeInTheDocument()
    expect(dialog.queryByText(/written on save/)).not.toBeInTheDocument()
  })

  it('still writes the settings when the default provider itself is saved', async () => {
    vi.spyOn(providersApi, 'list').mockResolvedValue({ providers: savedProviders, activeId: 'saved-fennoai' })
    vi.spyOn(providersApi, 'getSettings').mockResolvedValue({
      model: 'grok-4.7', modelContext: '1m', futureSetting: true, env: { CUSTOM_ENV: 'keep' },
    })
    vi.spyOn(providersApi, 'update').mockImplementation(async (id, input) => ({
      provider: { ...savedProviders.find((saved) => saved.id === id)!, ...input } as SavedProvider,
    }))

    render(<ProviderSettings />)
    const card = await screen.findByTestId('provider-saved-fennoai')
    fireEvent.click(within(card).getByRole('button', { name: 'Edit' }))
    const dialog = within(screen.getByRole('dialog'))
    await waitFor(() => expect(settingsJsonOf(dialog)).toContain('https://api.fenno.ai'))
    expect(dialog.getByText(/written on save/)).toBeInTheDocument()
    fireEvent.click(dialog.getByRole('button', { name: 'Save' }))

    await waitFor(() => expect(providersApi.updateSettings).toHaveBeenCalledWith(expect.objectContaining({
      futureSetting: true,
      env: expect.objectContaining({ CUSTOM_ENV: 'keep', ANTHROPIC_BASE_URL: 'https://api.fenno.ai' }),
    }), 'saved-fennoai'))
    // The editor never owns the session default model chosen in the model picker.
    const saved = vi.mocked(providersApi.updateSettings).mock.calls.at(-1)?.[0]
    expect(saved).not.toHaveProperty('model')
    expect(saved).not.toHaveProperty('modelContext')
  })

  it('edits autoCompactPercent in Context & Auto-Compaction and syncs CLAUDE_AUTOCOMPACT_PCT_OVERRIDE (#2098)', async () => {
    vi.spyOn(providersApi, 'list').mockResolvedValue({ providers: savedProviders, activeId: null })
    vi.spyOn(providersApi, 'getSettings').mockResolvedValue({ env: {} })
    const update = vi.spyOn(providersApi, 'update').mockImplementation(async (id, input) => ({
      provider: { ...savedProviders.find((saved) => saved.id === id)!, ...input } as SavedProvider,
    }))

    render(<ProviderSettings />)
    const card = await screen.findByTestId('provider-saved-fennoai')
    fireEvent.click(within(card).getByRole('button', { name: 'Edit' }))
    const dialog = within(screen.getByRole('dialog'))
    await waitFor(() => expect(settingsJsonOf(dialog)).toContain('https://api.fenno.ai'))

    fireEvent.click(dialog.getByRole('button', { name: /Context and auto-compact/i }))
    const percentInput = dialog.getByLabelText('Auto-compact threshold (%)')
    fireEvent.change(percentInput, { target: { value: '5' } })
    expect(dialog.getByText('Must be between 10 and 100.')).toBeInTheDocument()
    expect(dialog.getByRole('button', { name: 'Save' })).toBeDisabled()

    fireEvent.change(percentInput, { target: { value: '40' } })
    expect(dialog.getByRole('button', { name: 'Save' })).toBeEnabled()
    expect(JSON.parse(settingsJsonOf(dialog)).env.CLAUDE_AUTOCOMPACT_PCT_OVERRIDE).toBe('40')

    fireEvent.click(dialog.getByRole('button', { name: 'Save' }))
    await waitFor(() => expect(update).toHaveBeenCalledWith('saved-fennoai', expect.objectContaining({
      autoCompactPercent: 40,
    })))
  })

  it('edits autoCompactOnTurnLimit and syncs CLAUDE_CODE_AUTOCOMPACT_TURNS', async () => {
    const provider: SavedProvider = {
      ...savedProviders[1]!, id: 'saved-turn-limit', autoCompactOnTurnLimit: true,
    }
    vi.spyOn(providersApi, 'list').mockResolvedValue({ providers: [provider], activeId: null })
    vi.spyOn(providersApi, 'getSettings').mockResolvedValue({ env: {} })
    const update = vi.spyOn(providersApi, 'update').mockImplementation(async (_id, input) => ({
      provider: { ...provider, ...input } as SavedProvider,
    }))

    render(<ProviderSettings />)
    const card = await screen.findByTestId('provider-saved-turn-limit')
    fireEvent.click(within(card).getByRole('button', { name: 'Edit' }))
    const dialog = within(screen.getByRole('dialog'))
    await waitFor(() => expect(settingsJsonOf(dialog)).toContain('https://api.fenno.ai'))
    expect(dialog.getByRole('button', { name: /Context and auto-compact/i })).toHaveTextContent('Compact at 90 turns')

    fireEvent.click(dialog.getByRole('button', { name: /Context and auto-compact/i }))
    const select = dialog.getByRole('combobox', { name: 'Turn-limit pre-compaction' })
    expect(select).toHaveValue('on')
    expect(JSON.parse(settingsJsonOf(dialog)).env.CLAUDE_CODE_AUTOCOMPACT_TURNS).toBe('90')

    fireEvent.change(select, { target: { value: 'off' } })
    expect(JSON.parse(settingsJsonOf(dialog)).env.CLAUDE_CODE_AUTOCOMPACT_TURNS).toBe('0')

    fireEvent.change(select, { target: { value: 'default' } })
    expect(JSON.parse(settingsJsonOf(dialog)).env.CLAUDE_CODE_AUTOCOMPACT_TURNS).toBeUndefined()

    fireEvent.change(select, { target: { value: 'on' } })
    fireEvent.click(dialog.getByRole('button', { name: 'Save' }))
    await waitFor(() => expect(update).toHaveBeenCalledWith('saved-turn-limit', expect.objectContaining({
      autoCompactOnTurnLimit: true,
    })))
  })

  it('saves autoCompactOnTurnLimit false when turned off and null when returned to default', async () => {
    const provider: SavedProvider = {
      ...savedProviders[1]!, id: 'saved-turn-limit-off', autoCompactOnTurnLimit: true,
    }
    vi.spyOn(providersApi, 'list').mockResolvedValue({ providers: [provider], activeId: null })
    vi.spyOn(providersApi, 'getSettings').mockResolvedValue({ env: {} })
    const update = vi.spyOn(providersApi, 'update').mockResolvedValue({ provider })

    render(<ProviderSettings />)
    fireEvent.click(within(await screen.findByTestId('provider-saved-turn-limit-off')).getByRole('button', { name: 'Edit' }))
    const dialog = within(screen.getByRole('dialog'))
    await waitFor(() => expect(settingsJsonOf(dialog)).toContain('https://api.fenno.ai'))
    fireEvent.click(dialog.getByRole('button', { name: /Context and auto-compact/i }))

    const select = dialog.getByRole('combobox', { name: 'Turn-limit pre-compaction' })
    fireEvent.change(select, { target: { value: 'off' } })
    fireEvent.click(dialog.getByRole('button', { name: 'Save' }))
    await waitFor(() => expect(update).toHaveBeenCalledWith('saved-turn-limit-off', expect.objectContaining({
      autoCompactOnTurnLimit: false,
    })))

    const editAgain = within(await screen.findByTestId('provider-saved-turn-limit-off')).getByRole('button', { name: 'Edit' })
    fireEvent.click(editAgain)
    const secondDialog = within(screen.getByRole('dialog'))
    await waitFor(() => expect(settingsJsonOf(secondDialog)).toContain('https://api.fenno.ai'))
    fireEvent.click(secondDialog.getByRole('button', { name: /Context and auto-compact/i }))
    const secondSelect = secondDialog.getByRole('combobox', { name: 'Turn-limit pre-compaction' })
    fireEvent.change(secondSelect, { target: { value: 'default' } })
    fireEvent.click(secondDialog.getByRole('button', { name: 'Save' }))
    await waitFor(() => expect(update).toHaveBeenLastCalledWith('saved-turn-limit-off', expect.objectContaining({
      autoCompactOnTurnLimit: null,
    })))
  })

  it('creates a provider with autoCompactOnTurnLimit true when turned on', async () => {
    vi.spyOn(providersApi, 'list').mockResolvedValue({ providers: [], activeId: null })
    vi.spyOn(providersApi, 'getSettings').mockResolvedValue({})
    const create = vi.spyOn(providersApi, 'create').mockImplementation(async (input) => ({
      provider: { ...input, id: 'new-turn-limit', apiFormat: input.apiFormat ?? 'anthropic' },
    }))

    render(<ProviderSettings />)
    fireEvent.click(await screen.findByRole('button', { name: /Add Model/ }))
    const dialog = within(screen.getByRole('dialog'))
    fireEvent.click(dialog.getByRole('button', { name: 'DeepSeek' }))
    await waitFor(() => expect(settingsJsonOf(dialog)).toContain('ANTHROPIC_BASE_URL'))
    fireEvent.change(dialog.getAllByPlaceholderText('sk-...')[0]!, { target: { value: 'fake-deepseek-key' } })
    fireEvent.click(dialog.getByRole('button', { name: /Context and auto-compact/i }))
    fireEvent.change(dialog.getByRole('combobox', { name: 'Turn-limit pre-compaction' }), { target: { value: 'on' } })
    fireEvent.click(dialog.getByRole('button', { name: 'Add' }))

    await waitFor(() => expect(create).toHaveBeenCalledWith(expect.objectContaining({
      autoCompactOnTurnLimit: true,
    })))
  })

  it('does not leak the default provider\'s managed auto-compaction env into another provider preview', async () => {
    const activeProvider: SavedProvider = {
      ...savedProviders[0]!, id: 'active-turn-limit', autoCompactOnTurnLimit: true,
    }
    const otherProvider: SavedProvider = { ...savedProviders[1]!, id: 'other-turn-limit' }
    vi.spyOn(providersApi, 'list').mockResolvedValue({ providers: [activeProvider, otherProvider], activeId: activeProvider.id })
    vi.spyOn(providersApi, 'getSettings').mockResolvedValue({
      providerEnvOwner: activeProvider.id,
      env: {
        CLAUDE_CODE_AUTOCOMPACT_TURNS: '90',
        CLAUDE_CODE_DISABLE_THINKING: '1',
        CLAUDE_CODE_ATTRIBUTION_HEADER: '0',
      },
    })

    render(<ProviderSettings />)
    fireEvent.click(within(await screen.findByTestId('provider-other-turn-limit')).getByRole('button', { name: 'Edit' }))
    const dialog = within(screen.getByRole('dialog'))
    await waitFor(() => expect(settingsJsonOf(dialog)).toContain('https://api.fenno.ai'))
    const env = JSON.parse(settingsJsonOf(dialog)).env
    expect(env.CLAUDE_CODE_AUTOCOMPACT_TURNS).toBeUndefined()
    expect(env.CLAUDE_CODE_DISABLE_THINKING).toBeUndefined()
    expect(env.CLAUDE_CODE_ATTRIBUTION_HEADER).toBeUndefined()
  })

  it('reflects a manually edited CLAUDE_CODE_AUTOCOMPACT_TURNS in the turn-limit select', async () => {
    vi.spyOn(providersApi, 'list').mockResolvedValue({ providers: savedProviders, activeId: null })
    vi.spyOn(providersApi, 'getSettings').mockResolvedValue({ env: {} })

    render(<ProviderSettings />)
    fireEvent.click(within(await screen.findByTestId('provider-saved-fennoai')).getByRole('button', { name: 'Edit' }))
    const dialog = within(screen.getByRole('dialog'))
    await waitFor(() => expect(settingsJsonOf(dialog)).toContain('https://api.fenno.ai'))
    fireEvent.click(dialog.getByRole('button', { name: /Context and auto-compact/i }))
    const select = dialog.getByRole('combobox', { name: 'Turn-limit pre-compaction' })
    expect(select).toHaveValue('default')

    const textarea = dialog.getByRole('textbox', { name: 'Settings JSON' }) as HTMLTextAreaElement
    const parsed = JSON.parse(textarea.value) as { env: Record<string, string> }
    parsed.env.CLAUDE_CODE_AUTOCOMPACT_TURNS = '90'
    fireEvent.change(textarea, { target: { value: JSON.stringify(parsed, null, 2) } })
    expect(dialog.getByRole('combobox', { name: 'Turn-limit pre-compaction' })).toHaveValue('on')

    const parsedOff = JSON.parse(textarea.value) as { env: Record<string, string> }
    parsedOff.env.CLAUDE_CODE_AUTOCOMPACT_TURNS = '0'
    fireEvent.change(textarea, { target: { value: JSON.stringify(parsedOff, null, 2) } })
    expect(dialog.getByRole('combobox', { name: 'Turn-limit pre-compaction' })).toHaveValue('off')
  })

  it('saves a custom CLAUDE_CODE_AUTOCOMPACT_TURNS threshold as a number', async () => {
    vi.spyOn(providersApi, 'list').mockResolvedValue({ providers: savedProviders, activeId: null })
    vi.spyOn(providersApi, 'getSettings').mockResolvedValue({ env: {} })
    const update = vi.spyOn(providersApi, 'update').mockImplementation(async (id, input) => ({
      provider: { ...savedProviders.find((saved) => saved.id === id)!, ...input } as SavedProvider,
    }))

    render(<ProviderSettings />)
    fireEvent.click(within(await screen.findByTestId('provider-saved-fennoai')).getByRole('button', { name: 'Edit' }))
    const dialog = within(screen.getByRole('dialog'))
    await waitFor(() => expect(settingsJsonOf(dialog)).toContain('https://api.fenno.ai'))
    fireEvent.click(dialog.getByRole('button', { name: /Context and auto-compact/i }))

    const textarea = dialog.getByRole('textbox', { name: 'Settings JSON' }) as HTMLTextAreaElement
    const parsed = JSON.parse(textarea.value) as { env: Record<string, string> }
    parsed.env.CLAUDE_CODE_AUTOCOMPACT_TURNS = '120'
    fireEvent.change(textarea, { target: { value: JSON.stringify(parsed, null, 2) } })

    expect(dialog.getByRole('combobox', { name: 'Turn-limit pre-compaction' })).toHaveValue('on')
    expect(dialog.getByRole('button', { name: /Context and auto-compact/i })).toHaveTextContent('Compact at 120 turns')
    fireEvent.click(dialog.getByRole('button', { name: 'Save' }))
    await waitFor(() => expect(update).toHaveBeenCalledWith('saved-fennoai', expect.objectContaining({
      autoCompactOnTurnLimit: 120,
    })))
  })

  it('loads a numeric autoCompactOnTurnLimit and keeps it when toggled off and back on', async () => {
    const provider: SavedProvider = {
      ...savedProviders[1]!, id: 'saved-turn-limit-custom', autoCompactOnTurnLimit: 120,
    }
    vi.spyOn(providersApi, 'list').mockResolvedValue({ providers: [provider], activeId: null })
    vi.spyOn(providersApi, 'getSettings').mockResolvedValue({ env: {} })
    const update = vi.spyOn(providersApi, 'update').mockImplementation(async (_id, input) => ({
      provider: { ...provider, ...input } as SavedProvider,
    }))

    render(<ProviderSettings />)
    fireEvent.click(within(await screen.findByTestId('provider-saved-turn-limit-custom')).getByRole('button', { name: 'Edit' }))
    const dialog = within(screen.getByRole('dialog'))
    await waitFor(() => expect(settingsJsonOf(dialog)).toContain('https://api.fenno.ai'))
    expect(dialog.getByRole('button', { name: /Context and auto-compact/i })).toHaveTextContent('Compact at 120 turns')
    expect(JSON.parse(settingsJsonOf(dialog)).env.CLAUDE_CODE_AUTOCOMPACT_TURNS).toBe('120')

    fireEvent.click(dialog.getByRole('button', { name: /Context and auto-compact/i }))
    const select = dialog.getByRole('combobox', { name: 'Turn-limit pre-compaction' })
    expect(select).toHaveValue('on')

    fireEvent.change(select, { target: { value: 'off' } })
    expect(JSON.parse(settingsJsonOf(dialog)).env.CLAUDE_CODE_AUTOCOMPACT_TURNS).toBe('0')
    fireEvent.change(select, { target: { value: 'on' } })
    expect(JSON.parse(settingsJsonOf(dialog)).env.CLAUDE_CODE_AUTOCOMPACT_TURNS).toBe('120')

    fireEvent.click(dialog.getByRole('button', { name: 'Save' }))
    await waitFor(() => expect(update).toHaveBeenCalledWith('saved-turn-limit-custom', expect.objectContaining({
      autoCompactOnTurnLimit: 120,
    })))
  })

  it('seeds a custom turn threshold from the active provider settings.json env before the first save', async () => {
    vi.spyOn(providersApi, 'list').mockResolvedValue({ providers: savedProviders, activeId: 'saved-fennoai' })
    vi.spyOn(providersApi, 'getSettings').mockResolvedValue({
      providerEnvOwner: 'saved-fennoai',
      env: { CLAUDE_CODE_AUTOCOMPACT_TURNS: '120' },
    })
    const update = vi.spyOn(providersApi, 'update').mockImplementation(async (id, input) => ({
      provider: { ...savedProviders.find((saved) => saved.id === id)!, ...input } as SavedProvider,
    }))

    render(<ProviderSettings />)
    fireEvent.click(within(await screen.findByTestId('provider-saved-fennoai')).getByRole('button', { name: 'Edit' }))
    const dialog = within(screen.getByRole('dialog'))
    await waitFor(() => expect(settingsJsonOf(dialog)).toContain('https://api.fenno.ai'))
    await waitFor(() => expect(dialog.getByRole('button', { name: /Context and auto-compact/i })).toHaveTextContent('Compact at 120 turns'))
    expect(JSON.parse(settingsJsonOf(dialog)).env.CLAUDE_CODE_AUTOCOMPACT_TURNS).toBe('120')
    fireEvent.click(dialog.getByRole('button', { name: /Context and auto-compact/i }))
    expect(dialog.getByRole('combobox', { name: 'Turn-limit pre-compaction' })).toHaveValue('on')

    fireEvent.click(dialog.getByRole('button', { name: 'Save' }))
    await waitFor(() => expect(update).toHaveBeenCalledWith('saved-fennoai', expect.objectContaining({
      autoCompactOnTurnLimit: 120,
    })))
    expect(providersApi.updateSettings).toHaveBeenCalledWith(expect.objectContaining({
      env: expect.objectContaining({ CLAUDE_CODE_AUTOCOMPACT_TURNS: '120' }),
    }), 'saved-fennoai')
  })

  it('treats a negative CLAUDE_CODE_AUTOCOMPACT_TURNS as unset instead of off', async () => {
    vi.spyOn(providersApi, 'list').mockResolvedValue({ providers: savedProviders, activeId: null })
    vi.spyOn(providersApi, 'getSettings').mockResolvedValue({ env: {} })

    render(<ProviderSettings />)
    fireEvent.click(within(await screen.findByTestId('provider-saved-fennoai')).getByRole('button', { name: 'Edit' }))
    const dialog = within(screen.getByRole('dialog'))
    await waitFor(() => expect(settingsJsonOf(dialog)).toContain('https://api.fenno.ai'))
    fireEvent.click(dialog.getByRole('button', { name: /Context and auto-compact/i }))

    const textarea = dialog.getByRole('textbox', { name: 'Settings JSON' }) as HTMLTextAreaElement
    const parsed = JSON.parse(textarea.value) as { env: Record<string, string> }
    parsed.env.CLAUDE_CODE_AUTOCOMPACT_TURNS = '-5'
    fireEvent.change(textarea, { target: { value: JSON.stringify(parsed, null, 2) } })
    expect(dialog.getByRole('combobox', { name: 'Turn-limit pre-compaction' })).toHaveValue('default')
  })

  it.each([
    ['saved-fennoai', 'fixture-subagent'],
    ['saved-xuanshuapi', 'fixture-subagent'],
    ['saved-xuanshuapi', 'inherit'],
    ['saved-xuanshuapi', ''],
  ])('retains the active provider %s subagent override %j when reopening and saving JSON', async (activeId, subagentModel) => {
    vi.spyOn(providersApi, 'list').mockResolvedValue({ providers: savedProviders, activeId })
    vi.spyOn(providersApi, 'getSettings').mockResolvedValue({
      providerEnvOwner: activeId,
      env: { CLAUDE_CODE_SUBAGENT_MODEL: subagentModel },
    })
    vi.spyOn(providersApi, 'update').mockImplementation(async (id, input) => ({
      provider: { ...savedProviders.find((saved) => saved.id === id)!, ...input } as SavedProvider,
    }))

    render(<ProviderSettings />)
    fireEvent.click(within(await screen.findByTestId(`provider-${activeId}`)).getByRole('button', { name: 'Edit' }))
    const dialog = within(screen.getByRole('dialog'))
    await waitFor(() => expect(settingsJsonOf(dialog)).toContain('ANTHROPIC_BASE_URL'))
    expect(JSON.parse(settingsJsonOf(dialog)).env.CLAUDE_CODE_SUBAGENT_MODEL).toBe(subagentModel)
    expect(JSON.parse(settingsJsonOf(dialog))).not.toHaveProperty('providerEnvOwner')
    fireEvent.click(dialog.getByRole('button', { name: 'Save' }))
    await waitFor(() => expect(providersApi.updateSettings).toHaveBeenCalledWith(expect.objectContaining({
      env: expect.objectContaining({ CLAUDE_CODE_SUBAGENT_MODEL: subagentModel }),
    }), activeId))
  })

  it('does not preview a previous provider override while activation settings are stale', async () => {
    vi.spyOn(providersApi, 'list').mockResolvedValue({ providers: savedProviders, activeId: 'saved-fennoai' })
    vi.spyOn(providersApi, 'getSettings').mockResolvedValue({
      providerEnvOwner: 'saved-xuanshuapi', env: { CLAUDE_CODE_SUBAGENT_MODEL: 'old-provider-only' },
    })
    render(<ProviderSettings />)
    fireEvent.click(within(await screen.findByTestId('provider-saved-fennoai')).getByRole('button', { name: 'Edit' }))
    const dialog = within(screen.getByRole('dialog'))
    await waitFor(() => expect(settingsJsonOf(dialog)).toContain('ANTHROPIC_BASE_URL'))
    expect(JSON.parse(settingsJsonOf(dialog)).env).not.toHaveProperty('CLAUDE_CODE_SUBAGENT_MODEL')
  })

  it.each([null, 'saved-xuanshuapi'])('keeps the draft and refreshes the default after a settings ownership conflict (default=%s)', async (destination) => {
    let serverActive: string | null = 'saved-fennoai'
    vi.spyOn(providersApi, 'list').mockImplementation(async () => ({ providers: savedProviders, activeId: serverActive }))
    vi.spyOn(providersApi, 'getSettings').mockResolvedValue({ futureSetting: true, env: { CUSTOM_ENV: 'keep' } })
    const update = vi.spyOn(providersApi, 'update').mockImplementation(async (id, input) => ({
      provider: { ...savedProviders.find((saved) => saved.id === id)!, ...input } as SavedProvider,
    }))
    vi.mocked(providersApi.updateSettings).mockRejectedValue(new ApiError(409, {
      error: 'PROVIDER_SETTINGS_OWNER_CHANGED', message: 'The default provider changed. Save again after reviewing it.',
    }))

    render(<ProviderSettings />)
    fireEvent.click(within(await screen.findByTestId('provider-saved-fennoai')).getByRole('button', { name: 'Edit' }))
    const dialog = within(screen.getByRole('dialog'))
    await waitFor(() => expect(settingsJsonOf(dialog)).toContain('CUSTOM_ENV'))
    fireEvent.change(dialog.getByDisplayValue('FennoAI'), { target: { value: 'Unsaved draft name' } })
    const draft = settingsJsonOf(dialog)
    // A different client switches the server default without updating this store.
    serverActive = destination
    fireEvent.click(dialog.getByRole('button', { name: 'Save' }))

    await waitFor(() => expect(dialog.getByRole('alert')).toBeInTheDocument())
    expect(providersApi.updateSettings).toHaveBeenCalledWith(expect.any(Object), 'saved-fennoai')
    expect(update).not.toHaveBeenCalled()
    expect(useProviderStore.getState().activeId).toBe(destination)
    expect(dialog.getByDisplayValue('Unsaved draft name')).toBeInTheDocument()
    expect(settingsJsonOf(dialog)).toBe(draft)
    expect(dialog.getByRole('button', { name: 'Save' })).toBeEnabled()
    fireEvent.click(dialog.getByRole('button', { name: 'Cancel' }))
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
  })

  it('preserves the picker model and 1M context when the default provider is saved with an unchanged main model', async () => {
    const provider = { ...savedProviders[1]!, models: { ...savedProviders[1]!.models, haiku: 'chosen-small' } }
    let selection: { model: string; modelContext?: string } = { model: provider.models.main }
    const setCurrent = vi.spyOn(modelsApi, 'setCurrent').mockImplementation(async (modelId) => {
      selection = modelId === 'chosen-small:1m'
        ? { model: 'chosen-small', modelContext: '1m' }
        : { model: modelId }
      return { ok: true, model: selection.model }
    })
    vi.spyOn(modelsApi, 'getCurrent').mockImplementation(async () => ({
      model: { id: selection.model, name: selection.model, description: '', context: selection.modelContext ?? 'default' },
    }))
    vi.spyOn(providersApi, 'list').mockResolvedValue({ providers: [provider], activeId: provider.id })
    vi.spyOn(providersApi, 'getSettings').mockImplementation(async () => ({ ...selection, futureSetting: true }))
    vi.spyOn(providersApi, 'update').mockImplementation(async (_id, input) => ({ provider: { ...provider, ...input } as SavedProvider }))
    // This is the real settings-store action used by the picker, before editing.
    await useSettingsStore.getState().setModel('chosen-small:1m')

    render(<ProviderSettings />)
    fireEvent.click(within(await screen.findByTestId('provider-saved-fennoai')).getByRole('button', { name: 'Edit' }))
    const dialog = within(screen.getByRole('dialog'))
    await waitFor(() => expect(settingsJsonOf(dialog)).toContain('futureSetting'))
    fireEvent.change(dialog.getByDisplayValue('FennoAI'), { target: { value: 'Renamed provider' } })
    fireEvent.click(dialog.getByRole('button', { name: 'Save' }))

    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument())
    expect(setCurrent).toHaveBeenCalledTimes(1)
    expect(selection).toEqual({ model: 'chosen-small', modelContext: '1m' })
    expect(useSettingsStore.getState().currentModel).toMatchObject({ id: 'chosen-small', context: '1m' })
  })
})

/**
 * OpenCode Go is the first provider whose wire format depends on the model rather
 * than the record, so what the user has to do — and what they must not have to do
 * — is part of the contract, not just cosmetics.
 */
describe('OpenCode Go provider', () => {
  beforeEach(() => {
    useSettingsStore.setState({ locale: 'en' })
    vi.spyOn(useSettingsStore.getState(), 'fetchAll').mockResolvedValue()
    vi.spyOn(providersApi, 'list').mockResolvedValue({ providers: [], activeId: null })
    vi.spyOn(providersApi, 'getSettings').mockResolvedValue({})
    vi.spyOn(providersApi, 'updateSettings').mockResolvedValue({ ok: true })
  })

  afterEach(() => {
    cleanup()
    vi.restoreAllMocks()
  })

  it('puts key and model selection before optional settings and reveals compact option help on focus', async () => {
    const open = vi.spyOn(getDesktopHost().shell, 'open').mockResolvedValue()
    render(<ProviderSettings />)
    fireEvent.click(await screen.findByRole('button', { name: /Add Model/ }))
    const dialog = within(screen.getByRole('dialog'))
    fireEvent.click(dialog.getByRole('button', { name: 'OpenCode Go' }))
    const key = dialog.getByLabelText(/API Key/, { selector: 'input' })
    const fetch = dialog.getByRole('button', { name: /Fetch models/ })
    const main = dialog.getByLabelText(/Main Model/, { selector: 'input' })
    const beta = dialog.getByRole('checkbox', { name: 'Disable experimental beta headers' })
    const budget = dialog.getByRole('textbox', { name: 'Reply output budget' })
    // Previously several full-width compatibility cards preceded credentials.
    for (const [first, second] of [[key, fetch], [main, beta], [main, budget]]) {
      expect(first!.compareDocumentPosition(second!) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
    }
    expect(fetch).toBeDisabled()
    fireEvent.change(key, { target: { value: 'fake-opencode-key' } })
    expect(fetch).toBeEnabled()
    fireEvent.click(dialog.getByRole('button', { name: /Get API Key/ }))
    // Code Council fork policy: the upstream referral code is stripped from the preset.
    expect(open).toHaveBeenCalledWith('https://opencode.ai/go')
    expect(open).not.toHaveBeenCalledWith(expect.stringContaining('?ref='))
    expect(screen.queryByText(/CLAUDE_CODE_DISABLE_EXPERIMENTAL_BETAS=1/)).not.toBeInTheDocument()
    fireEvent.focus(dialog.getByRole('button', { name: 'Disable experimental beta headers' }))
    expect(await screen.findByRole('tooltip')).toHaveTextContent('CLAUDE_CODE_DISABLE_EXPERIMENTAL_BETAS=1')
    fireEvent.click(beta)
    expect(beta).toBeChecked()
    expect(dialog.getByRole('checkbox', { name: 'Enable Tool Search' })).toBeDisabled()
  })

  it('is added with an API key alone, because the preset carries everything else', async () => {
    const create = vi.spyOn(providersApi, 'create').mockImplementation(async (input) => ({
      provider: { ...input, id: 'saved-opencode-go', apiFormat: input.apiFormat ?? 'anthropic' },
    }))
    render(<ProviderSettings />)
    fireEvent.click(await screen.findByRole('button', { name: /Add Model/ }))
    const dialog = within(screen.getByRole('dialog'))
    fireEvent.click(dialog.getByRole('button', { name: 'OpenCode Go' }))

    expect(dialog.getByDisplayValue('https://opencode.ai/zen/go/v1')).toBeInTheDocument()
    expect(dialog.getAllByDisplayValue('glm-5.3')).toHaveLength(3)
    expect(dialog.getByDisplayValue('glm-5.3-flash')).toBeInTheDocument()

    fireEvent.change(dialog.getAllByPlaceholderText('sk-...')[0]!, { target: { value: 'fake-opencode-key' } })
    fireEvent.click(dialog.getByRole('button', { name: 'Add' }))
    await waitFor(() => expect(create).toHaveBeenCalledWith(expect.objectContaining({
      presetId: 'opencode-go',
      baseUrl: 'https://opencode.ai/zen/go/v1',
      apiFormat: 'openai_chat',
      authStrategy: 'api_key',
      apiKey: 'fake-opencode-key',
      models: { main: 'glm-5.3', haiku: 'glm-5.3-flash', sonnet: 'glm-5.3', opus: 'glm-5.3' },
    })))
  })

  it('groups the fetched catalogue by the endpoint each model is served on', async () => {
    vi.spyOn(providersApi, 'fetchModels').mockResolvedValue({
      ok: true,
      endpoint: 'https://opencode.ai/zen/go/v1/models',
      // Every model reports the same owner, so grouping by it would be useless.
      models: [
        { id: 'glm-5.3', ownedBy: 'opencode' },
        { id: 'minimax-m3', ownedBy: 'opencode' },
        { id: 'grok-4.6', ownedBy: 'opencode' },
        { id: 'gemini-4-argon-contributor', ownedBy: 'opencode' },
      ],
    })
    render(<ProviderSettings />)
    fireEvent.click(await screen.findByRole('button', { name: /Add Model/ }))
    const dialog = within(screen.getByRole('dialog'))
    fireEvent.click(dialog.getByRole('button', { name: 'OpenCode Go' }))
    fireEvent.change(dialog.getAllByPlaceholderText('sk-...')[0]!, { target: { value: 'fake-opencode-key' } })
    fireEvent.click(dialog.getByRole('button', { name: /Fetch models/ }))

    const combobox = await dialog.findByRole('combobox', { name: /Main Model/ })
    fireEvent.focus(combobox)

    // The endpoint is the only thing that distinguishes these models, so it is what
    // the picker groups by — this is how the routing stays visible while choosing.
    for (const endpoint of ['/chat/completions', '/messages', '/responses', ':generateContent']) {
      expect(await screen.findByText(endpoint)).toBeInTheDocument()
    }
  })

  it('badges the provider as multi-protocol instead of naming one format', async () => {
    vi.mocked(providersApi.list).mockResolvedValue({ providers: [{
      id: 'saved-opencode-go',
      presetId: 'opencode-go',
      name: 'OpenCode Go',
      baseUrl: 'https://opencode.ai/zen/go/v1',
      apiKey: 'fake-opencode-key',
      apiFormat: 'openai_chat',
      models: { main: 'glm-5.3', haiku: 'glm-5.3-flash', sonnet: 'glm-5.3', opus: 'glm-5.3' },
    }], activeId: null })
    render(<ProviderSettings />)
    const card = await screen.findByTestId('provider-saved-opencode-go')
    const formatBadge = within(card).getByText('Multi-protocol')
    expect(formatBadge).toBeInTheDocument()
    expect(formatBadge).toHaveClass('border-[var(--color-border)]', 'text-[var(--color-text-secondary)]')
    expect(formatBadge).not.toHaveClass('bg-[var(--color-warning-container)]')
    expect(within(card).queryByText('OpenAI Chat')).not.toBeInTheDocument()
  })

  it('shows the preset-owned format as fixed instead of offering a choice that is ignored', async () => {
    render(<ProviderSettings />)
    fireEvent.click(await screen.findByRole('button', { name: /Add Model/ }))
    const dialog = within(screen.getByRole('dialog'))
    fireEvent.click(dialog.getByRole('button', { name: 'OpenCode Go' }))

    const fixedFormat = dialog.getByText('OpenAI Chat Completions (local protocol translation)')
    expect(fixedFormat).toBeInTheDocument()
    expect(fixedFormat).toHaveClass('rounded-[var(--radius-card-inner)]')
    expect(dialog.getByText(/picks the protocol per model/)).toBeInTheDocument()
    // Info help IconButtons use the standard control radius rather than shape="circle".
    expect(dialog.getByRole('button', { name: 'Base URL help' })).not.toHaveClass('rounded-full')
    expect(dialog.getByRole('button', { name: 'Network proxy mode setting help' })).not.toHaveClass('rounded-full')
    // A record-level format cannot express the per-model split, so the server
    // ignores it; leaving a dropdown here would offer a switch that does nothing.
    expect(dialog.queryByRole('button', { name: /OpenAI Chat Completions \(local protocol translation\)|Anthropic Messages/ })).toBeNull()
  })

  it('sends the preset id with a connectivity test so the server resolves the same protocol', async () => {
    const testConfig = vi.spyOn(useProviderStore.getState(), 'testConfig').mockResolvedValue({
      connectivity: { success: true, latencyMs: 1 },
    })
    render(<ProviderSettings />)
    fireEvent.click(await screen.findByRole('button', { name: /Add Model/ }))
    const dialog = within(screen.getByRole('dialog'))
    fireEvent.click(dialog.getByRole('button', { name: 'OpenCode Go' }))
    fireEvent.change(dialog.getAllByPlaceholderText('sk-...')[0]!, { target: { value: 'fake-opencode-key' } })
    fireEvent.click(dialog.getByRole('button', { name: /Test Connection/ }))

    await waitFor(() => expect(testConfig).toHaveBeenCalledWith(expect.objectContaining({
      // Without this the probe would try every model on the record's single format
      // and report a false failure for anything that routes elsewhere.
      presetId: 'opencode-go',
      modelId: 'glm-5.3',
    })))
  })

  it('labels a media-only proxy step by what it actually did, not as protocol translation', async () => {
    // A native-protocol provider with nested tool-result media disabled still
    // routes through the local proxy. The format dropdown says "native", so
    // calling that step "protocol translation" reads as a misconfiguration.
    vi.spyOn(useProviderStore.getState(), 'testConfig').mockResolvedValue({
      connectivity: { success: true, latencyMs: 10 },
      proxy: { success: true, latencyMs: 20, reason: 'nested_tool_result_media' },
    })
    render(<ProviderSettings />)
    fireEvent.click(await screen.findByRole('button', { name: /Add Model/ }))
    const dialog = within(screen.getByRole('dialog'))
    fireEvent.click(dialog.getByRole('button', { name: '接口AI' }))
    fireEvent.change(dialog.getAllByPlaceholderText('sk-...')[0]!, { target: { value: 'fake-key' } })
    fireEvent.click(dialog.getByRole('button', { name: /Test Connection/ }))

    expect(await dialog.findByText('② Local tool-result media handling (20ms)')).toBeInTheDocument()
    expect(dialog.queryByText(/Local protocol translation/)).toBeNull()
  })

  it('still calls an OpenAI-format proxy step protocol translation', async () => {
    vi.spyOn(useProviderStore.getState(), 'testConfig').mockResolvedValue({
      connectivity: { success: true, latencyMs: 10 },
      proxy: { success: true, latencyMs: 20, reason: 'api_format' },
    })
    render(<ProviderSettings />)
    fireEvent.click(await screen.findByRole('button', { name: /Add Model/ }))
    const dialog = within(screen.getByRole('dialog'))
    fireEvent.click(dialog.getByRole('button', { name: 'OpenCode Go' }))
    fireEvent.change(dialog.getAllByPlaceholderText('sk-...')[0]!, { target: { value: 'fake-key' } })
    fireEvent.click(dialog.getByRole('button', { name: /Test Connection/ }))

    expect(await dialog.findByText('② Local protocol translation (20ms)')).toBeInTheDocument()
  })

  it('tests every distinct slot model, not only the main one', async () => {
    // Only the user knows which of the mapped models the relay actually serves.
    const testConfig = vi.spyOn(useProviderStore.getState(), 'testConfig').mockImplementation(async (input) => (
      input.modelId === 'm-fast'
        ? { connectivity: { success: false, latencyMs: 5, error: 'no channel' } }
        : { connectivity: { success: true, latencyMs: 7 } }
    ))
    render(<ProviderSettings />)
    fireEvent.click(await screen.findByRole('button', { name: /Add Model/ }))
    const dialog = within(screen.getByRole('dialog'))
    fireEvent.click(dialog.getByRole('button', { name: 'Custom API' }))
    fireEvent.change(dialog.getByRole('textbox', { name: /^Base URL/ }), { target: { value: 'https://relay.example.com' } })
    fireEvent.change(dialog.getAllByPlaceholderText('sk-...')[0]!, { target: { value: 'fake-key' } })
    for (const [label, value] of [[/Main Model/, 'm-main'], [/Haiku Model/, 'm-fast'], [/Sonnet Model/, 'm-main'], [/Opus Model/, 'm-main']] as const) {
      fireEvent.change(dialog.getByLabelText(label, { selector: 'input' }), { target: { value } })
    }
    fireEvent.click(dialog.getByRole('button', { name: /Test Connection/ }))

    expect(await dialog.findByText(/m-fast: ① Connectivity failed: no channel/)).toBeInTheDocument()
    expect(dialog.getByText('① Connectivity (7ms)')).toBeInTheDocument()
    // A model shared by several slots is probed once.
    expect(testConfig.mock.calls.map(([input]) => input.modelId).sort()).toEqual(['m-fast', 'm-main'])
  })

})

// The fork renders two compatibility badges on the provider card. They are fed
// by `providerCompatStore`, which the chat surface keeps updating, so losing the
// renderer leaves live state with no way to see it. Nothing covered this before,
// which is exactly how the upstream merge dropped it unnoticed.
describe('provider compatibility badges', () => {
  const provider = { ...savedProviders[0]!, id: 'badge-provider' }
  beforeEach(() => {
    useSettingsStore.setState({ locale: 'en' })
    vi.spyOn(useSettingsStore.getState(), 'fetchAll').mockResolvedValue()
    vi.spyOn(providersApi, 'list').mockResolvedValue({ providers: [provider], activeId: null })
    useProviderCompatStore.setState({ events: {}, thinkingIncompatibleProviderIds: new Set() })
  })
  afterEach(() => {
    cleanup()
    vi.restoreAllMocks()
    useProviderCompatStore.setState({ events: {}, thinkingIncompatibleProviderIds: new Set() })
  })

  it('shows the fake tool_use badge only once the warning threshold is reached', async () => {
    useProviderCompatStore.setState({
      events: { [provider.id]: { count: PROVIDER_COMPAT_WARN_THRESHOLD - 1, lastSeenAt: 0, lastToolName: 'Read' } },
    })
    render(<ProviderSettings />)
    await screen.findByTestId(`provider-${provider.id}`)
    expect(screen.queryByTestId(`provider-compat-badge-${provider.id}`)).not.toBeInTheDocument()

    await act(async () => {
      useProviderCompatStore.setState({
        events: { [provider.id]: { count: PROVIDER_COMPAT_WARN_THRESHOLD, lastSeenAt: 0, lastToolName: 'Read' } },
      })
    })
    expect(screen.getByTestId(`provider-compat-badge-${provider.id}`)).toBeInTheDocument()
  })

  it('shows the thinking-incompatible badge for a flagged provider', async () => {
    useProviderCompatStore.setState({ thinkingIncompatibleProviderIds: new Set([provider.id]) })
    render(<ProviderSettings />)
    await screen.findByTestId(`provider-${provider.id}`)
    expect(screen.getByTestId(`provider-thinking-badge-${provider.id}`)).toBeInTheDocument()
  })
})

/**
 * OpenRouter is a one-key aggregation gateway: the user pastes an sk-or- key and
 * the preset supplies the endpoint, the credential header and the Claude 5.5
 * defaults. Nothing here may require hand-entering an URL or a format.
 */
describe('OpenRouter provider', () => {
  beforeEach(() => {
    useSettingsStore.setState({ locale: 'en' })
    vi.spyOn(useSettingsStore.getState(), 'fetchAll').mockResolvedValue()
    vi.spyOn(providersApi, 'list').mockResolvedValue({ providers: [], activeId: null })
    vi.spyOn(providersApi, 'getSettings').mockResolvedValue({})
    vi.spyOn(providersApi, 'updateSettings').mockResolvedValue({ ok: true })
  })

  afterEach(() => {
    cleanup()
    vi.restoreAllMocks()
  })

  it('is added with an API key alone, prefilled with the direct endpoint and Claude 5.5 slots', async () => {
    const create = vi.spyOn(providersApi, 'create').mockImplementation(async (input) => ({
      provider: { ...input, id: 'saved-openrouter', apiFormat: input.apiFormat ?? 'anthropic' },
    }))
    render(<ProviderSettings />)
    fireEvent.click(await screen.findByRole('button', { name: /Add Model/ }))
    const dialog = within(screen.getByRole('dialog'))
    fireEvent.click(dialog.getByRole('button', { name: 'OpenRouter' }))

    // The root, not /api/v1 — the CLI appends /v1/messages itself.
    expect(dialog.getByDisplayValue('https://openrouter.ai/api')).toBeInTheDocument()
    // Main and Sonnet share the balanced default; Haiku and Opus stay distinct.
    expect(dialog.getAllByDisplayValue('anthropic/claude-sonnet-5.5')).toHaveLength(2)
    expect(dialog.getByDisplayValue('anthropic/claude-haiku-5.5')).toBeInTheDocument()
    expect(dialog.getByDisplayValue('anthropic/claude-opus-5.5')).toBeInTheDocument()

    fireEvent.change(dialog.getAllByPlaceholderText('sk-...')[0]!, { target: { value: 'sk-or-v1-fake' } })
    fireEvent.click(dialog.getByRole('button', { name: 'Add' }))
    await waitFor(() => expect(create).toHaveBeenCalledWith(expect.objectContaining({
      presetId: 'openrouter',
      baseUrl: 'https://openrouter.ai/api',
      apiFormat: 'anthropic',
      authStrategy: 'auth_token',
      apiKey: 'sk-or-v1-fake',
      models: {
        main: 'anthropic/claude-sonnet-5.5',
        haiku: 'anthropic/claude-haiku-5.5',
        sonnet: 'anthropic/claude-sonnet-5.5',
        opus: 'anthropic/claude-opus-5.5',
      },
    })))
  })

  it('links the key field to the OpenRouter key page', async () => {
    const open = vi.spyOn(getDesktopHost().shell, 'open').mockResolvedValue()
    render(<ProviderSettings />)
    fireEvent.click(await screen.findByRole('button', { name: /Add Model/ }))
    const dialog = within(screen.getByRole('dialog'))
    fireEvent.click(dialog.getByRole('button', { name: 'OpenRouter' }))

    fireEvent.click(dialog.getByRole('button', { name: /Get API Key/ }))
    expect(open).toHaveBeenCalledWith('https://openrouter.ai/settings/keys')
  })
})

describe('provider list tabs and search', () => {
  let originalPresets = useProviderStore.getState().presets

  beforeEach(() => {
    originalPresets = useProviderStore.getState().presets
    useSettingsStore.setState({ locale: 'en' })
    vi.spyOn(useSettingsStore.getState(), 'fetchAll').mockResolvedValue()
    vi.spyOn(useSettingsStore.getState(), 'setModel').mockResolvedValue()
    vi.spyOn(providersApi, 'getSettings').mockResolvedValue({})
    vi.spyOn(providersApi, 'getOfficialModels').mockResolvedValue({
      models: { main: 'claude-fixture', haiku: 'claude-fixture', sonnet: 'claude-fixture', opus: 'claude-fixture' },
    })
    vi.spyOn(providersApi, 'list').mockResolvedValue({ providers: savedProviders, activeId: null })
    // A previous test's list must not decide which tab this one opens on.
    useProviderStore.setState({
      providers: [], activeId: null, hasLoadedProviders: false, isLoading: false, providerOrder: [],
      presets: BUNDLED_PROVIDER_PRESETS,
    })
  })

  afterEach(() => {
    cleanup()
    vi.restoreAllMocks()
    useProviderStore.setState({ presets: originalPresets })
  })

  it('opens a fresh install on API Key with presets to start from', async () => {
    vi.mocked(providersApi.list).mockResolvedValue({ providers: [], activeId: null })
    render(<ProviderSettings />)

    expect(await screen.findByRole('heading', { name: 'No API key providers yet' })).toBeInTheDocument()
    expect(screen.getByRole('tab', { name: /API Key/ })).toHaveAttribute('aria-selected', 'true')
    // Claude Official is still the fallback default, so its tab carries the marker.
    expect(screen.getByRole('tab', { name: /Official sign-in/ })).toHaveTextContent('(contains the default)')
    expect(screen.getByRole('tab', { name: /API Key/ })).not.toHaveTextContent('(contains the default)')
    // Four built-in cards are not worth searching.
    expect(screen.queryByRole('searchbox')).not.toBeInTheDocument()

    fireEvent.click(screen.getByRole('button', { name: 'Kimi' }))
    const dialog = within(screen.getByRole('dialog'))
    expect(dialog.getByRole('button', { name: 'Kimi' })).toHaveAttribute('aria-pressed', 'true')
    expect(dialog.getByDisplayValue('Kimi')).toBeInTheDocument()
  })

  it('opens on Official sign-in when one was made the default, and stays there when the default changes', async () => {
    let activeId: string | null = 'openai-official'
    vi.mocked(providersApi.list).mockImplementation(async () => ({ providers: savedProviders, activeId }))
    const activate = vi.spyOn(providersApi, 'activateOfficial').mockImplementation(async () => {
      activeId = null
      return { ok: true }
    })
    render(<ProviderSettings />)

    const officialTab = await screen.findByRole('tab', { name: /Official sign-in/ })
    await waitFor(() => expect(officialTab).toHaveAttribute('aria-selected', 'true'))
    expect(officialTab).toHaveTextContent('(contains the default)')
    expect(screen.queryByTestId('provider-saved-fennoai')).not.toBeInTheDocument()

    fireEvent.click(within(screen.getByTestId('claude-official-provider')).getByRole('button', { name: /Claude Official/ }))
    await waitFor(() => expect(activate).toHaveBeenCalled())
    await waitFor(() => expect(within(screen.getByTestId('claude-official-provider')).getByText('Default')).toBeInTheDocument())
    expect(screen.getByRole('tab', { name: /Official sign-in/ })).toHaveAttribute('aria-selected', 'true')
  })

  it('filters the open tab by model ID, highlights it, and points at matches in the other tab', async () => {
    render(<ProviderSettings />)
    const search = await screen.findByRole('searchbox', { name: 'Search providers' })
    await waitFor(() => expect(screen.getAllByRole('button', { name: 'Drag to reorder' })).toHaveLength(3))

    fireEvent.change(search, { target: { value: 'DeepSeek' } })

    const match = screen.getByTestId('provider-saved-qiniuai')
    expect(screen.queryByTestId('provider-saved-fennoai')).not.toBeInTheDocument()
    const marks = within(match).getAllByText(/^deepseek$/i, { selector: 'mark' })
    expect(marks).toHaveLength(2)
    for (const mark of marks) {
      expect(mark).toHaveClass(
        'rounded-[var(--radius-xs)]',
        'bg-[var(--color-search-highlight)]',
        'text-[var(--color-on-search-highlight)]',
      )
    }
    expect(screen.getByRole('tab', { name: /API Key/ })).toHaveTextContent(/API Key\s*1/)
    // A filtered list is not an order to drag within.
    expect(screen.queryByRole('button', { name: 'Drag to reorder' })).not.toBeInTheDocument()

    fireEvent.click(screen.getByRole('button', { name: /1 more in Official sign-in/ }))
    expect(screen.getByTestId('deepseek-account-provider')).toBeInTheDocument()
    expect(screen.queryByTestId('claude-official-provider')).not.toBeInTheDocument()

    fireEvent.keyDown(search, { key: 'Escape' })
    expect(search).toHaveValue('')
    expect(screen.getByTestId('claude-official-provider')).toBeInTheDocument()
    expect(screen.getAllByRole('button', { name: 'Drag to reorder' })).toHaveLength(4)
  })

  it('offers the other tab when the open one has no match', async () => {
    render(<ProviderSettings />)
    fireEvent.change(await screen.findByRole('searchbox', { name: 'Search providers' }), { target: { value: 'grok' } })

    expect(screen.getByRole('heading', { name: 'Nothing in API Key matches "grok"' })).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: 'View 1 in Official sign-in' }))
    expect(screen.getByTestId('grok-official-provider')).toBeInTheDocument()
    expect(screen.getByRole('tab', { name: /Official sign-in/ })).toHaveAttribute('aria-selected', 'true')
  })

  it('says which hidden field matched, matches every word, and never searches the API key', async () => {
    const hidden: SavedProvider = {
      ...savedProviders[1]!,
      id: 'saved-hidden',
      name: 'Fixture Gateway',
      notes: 'team billing account',
      models: { main: 'main-fixture', haiku: 'haiku-only-fixture', sonnet: 'main-fixture', opus: 'main-fixture' },
    }
    vi.mocked(providersApi.list).mockResolvedValue({ providers: [...savedProviders, hidden], activeId: null })
    render(<ProviderSettings />)
    const search = await screen.findByRole('searchbox', { name: 'Search providers' })

    fireEvent.change(search, { target: { value: 'haiku-only' } })
    expect(screen.getByTestId('provider-saved-hidden')).toHaveTextContent('Matched Haiku Model · haiku-only-fixture')

    fireEvent.change(search, { target: { value: 'gateway billing' } })
    expect(screen.getByTestId('provider-saved-hidden')).toHaveTextContent('Matched Notes · team billing account')
    expect(screen.queryByTestId('provider-saved-fennoai')).not.toBeInTheDocument()

    fireEvent.change(search, { target: { value: 'gateway kimi' } })
    expect(screen.queryByTestId('provider-saved-hidden')).not.toBeInTheDocument()

    fireEvent.change(search, { target: { value: 'fake-saved-api-key' } })
    expect(screen.getByRole('heading', { name: 'Nothing in API Key matches "fake-saved-api-key"' })).toBeInTheDocument()
    expect(screen.getByText('Search by name, provider, endpoint or model ID')).toBeInTheDocument()
  })
})

describe('Magpie on the provider list', () => {
  const running = {
    status: { installed: true, running: true, baseUrl: 'http://127.0.0.1:3425' },
    models: [
      { id: 'kimi/kimi-k3', runtimeId: 'kimi/kimi-k3', displayName: 'Kimi K3', provider: 'kimi', isGroup: false, contextWindow: 262_144, reasoningEfforts: [] },
      { id: 'ollama/qwen3.6:27b', runtimeId: 'ollama/qwen3.6:27b', displayName: 'Qwen3.6 27B', provider: 'ollama', isGroup: false, reasoningEfforts: [] },
    ],
  }
  const magpieProvider: SavedProvider = {
    id: 'magpie-1', presetId: 'magpie', name: 'Magpie', apiKey: '', baseUrl: 'http://127.0.0.1:3425', apiFormat: 'anthropic',
    models: { main: 'kimi/kimi-k3', haiku: 'ollama/qwen3.6:27b', sonnet: 'kimi/kimi-k3', opus: 'kimi/kimi-k3' },
  }
  let originalPresets = useProviderStore.getState().presets

  beforeEach(() => {
    originalPresets = useProviderStore.getState().presets
    useSettingsStore.setState({ locale: 'en' })
    vi.spyOn(useSettingsStore.getState(), 'fetchAll').mockResolvedValue()
    vi.spyOn(providersApi, 'getSettings').mockResolvedValue({})
    useProviderStore.setState({
      providers: [], activeId: null, hasLoadedProviders: false, isLoading: false, providerOrder: [],
      presets: BUNDLED_PROVIDER_PRESETS,
    })
    useMagpieStore.setState({ state: null, loading: false, bannerDismissed: false })
    localStorage.removeItem(MAGPIE_BANNER_DISMISSED_KEY)
  })

  afterEach(() => {
    cleanup()
    vi.restoreAllMocks()
    useProviderStore.setState({ presets: originalPresets })
    localStorage.removeItem(MAGPIE_BANNER_DISMISSED_KEY)
  })

  it('offers Magpie at the top of API Key while it runs unconnected, and × hides it for good', async () => {
    vi.spyOn(providersApi, 'list').mockResolvedValue({ providers: savedProviders, activeId: null })
    vi.spyOn(providersApi, 'magpie').mockResolvedValue(running)
    render(<ProviderSettings />)

    const banner = await screen.findByTestId('magpie-connect-banner')
    expect(banner).toHaveTextContent('Magpie is running on this computer')
    expect(banner).toHaveTextContent('2 models, no key needed')
    fireEvent.click(within(banner).getByRole('button', { name: 'Connect' }))
    expect(await screen.findByRole('dialog', { name: 'Connect Magpie' })).toBeInTheDocument()
    fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Cancel' }))

    fireEvent.click(within(screen.getByTestId('magpie-connect-banner')).getByRole('button', { name: "Don't show again" }))
    expect(screen.queryByTestId('magpie-connect-banner')).not.toBeInTheDocument()
    expect(localStorage.getItem(MAGPIE_BANNER_DISMISSED_KEY)).toBe('1')
  })

  it('stays quiet while Magpie is not running', async () => {
    vi.spyOn(providersApi, 'list').mockResolvedValue({ providers: savedProviders, activeId: null })
    const check = vi.spyOn(providersApi, 'magpie').mockResolvedValue({ ...running, status: { ...running.status, running: false }, models: null })
    render(<ProviderSettings />)

    await waitFor(() => expect(check).toHaveBeenCalled())
    await screen.findByTestId('provider-saved-fennoai')
    expect(screen.queryByTestId('magpie-connect-banner')).not.toBeInTheDocument()
  })

  it('shows a connected Magpie as a local gateway with its state, and edits it in its own dialog', async () => {
    vi.spyOn(providersApi, 'list').mockResolvedValue({ providers: [magpieProvider], activeId: 'magpie-1' })
    vi.spyOn(providersApi, 'magpie').mockResolvedValue(running)
    render(<ProviderSettings />)

    const card = await screen.findByTestId('provider-magpie-1')
    await waitFor(() => expect(card).toHaveTextContent('Running, 2 models available'))
    expect(card).toHaveTextContent('Local gateway')
    // The connect bar is for an unconnected Magpie only.
    expect(screen.queryByTestId('magpie-connect-banner')).not.toBeInTheDocument()
    expect(within(card).getByText('Background tasks').parentElement).toHaveTextContent('ollama/qwen3.6:27b')

    fireEvent.click(within(card).getByRole('button', { name: 'Edit' }))
    expect(await screen.findByRole('dialog', { name: 'Edit Magpie' })).toBeInTheDocument()
  })

  it('tells a stopped Magpie apart and offers to open it', async () => {
    vi.spyOn(providersApi, 'list').mockResolvedValue({ providers: [magpieProvider], activeId: 'magpie-1' })
    vi.spyOn(providersApi, 'magpie').mockResolvedValue({ ...running, status: { ...running.status, running: false }, models: null })
    const open = vi.spyOn(providersApi, 'openMagpie').mockResolvedValue({ ok: true })
    render(<ProviderSettings />)

    const card = await screen.findByTestId('provider-magpie-1')
    await waitFor(() => expect(card).toHaveTextContent('Not running'))
    fireEvent.click(within(card).getByRole('button', { name: 'Open Magpie' }))
    await waitFor(() => expect(open).toHaveBeenCalled())
  })

  it('hands the add dialog\'s Magpie preset over to the connect dialog', async () => {
    vi.spyOn(providersApi, 'list').mockResolvedValue({ providers: savedProviders, activeId: null })
    vi.spyOn(providersApi, 'magpie').mockResolvedValue(running)
    render(<ProviderSettings />)

    fireEvent.click(await screen.findByRole('button', { name: /Add Model/ }))
    fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Magpie' }))
    expect(await screen.findByRole('dialog', { name: 'Connect Magpie' })).toBeInTheDocument()
    expect(screen.queryByRole('dialog', { name: 'Add Model' })).not.toBeInTheDocument()
  })
})

describe('provider custom request headers editor', () => {
  beforeEach(() => {
    useSettingsStore.setState({ locale: 'en' })
    vi.spyOn(useSettingsStore.getState(), 'fetchAll').mockResolvedValue()
  })

  // The editor starts collapsed, so a test that reads or types into the textarea opens it first.
  const headersToggle = (dialog: ReturnType<typeof within>) => dialog.getByRole('button', { name: /Custom request headers/ })
  const openHeadersEditor = (dialog: ReturnType<typeof within>) => {
    fireEvent.click(headersToggle(dialog))
    return dialog.getByRole('textbox', { name: 'Custom request headers' }) as HTMLTextAreaElement
  }

  it('keeps the headers editor collapsed until asked for', async () => {
    vi.spyOn(providersApi, 'list').mockResolvedValue({ providers: [], activeId: null })
    vi.spyOn(providersApi, 'getSettings').mockResolvedValue({ skipWebFetchPreflight: true })
    render(<ProviderSettings />)

    fireEvent.click(await screen.findByRole('button', { name: /Add Model/ }))
    const dialog = within(screen.getByRole('dialog'))
    fireEvent.click(dialog.getByRole('button', { name: 'DeepSeek' }))

    const toggle = headersToggle(dialog)
    expect(toggle).toHaveAttribute('aria-expanded', 'false')
    expect(toggle).toHaveTextContent('None set')
    expect(dialog.queryByRole('textbox', { name: 'Custom request headers' })).not.toBeInTheDocument()

    fireEvent.click(toggle)
    expect(toggle).toHaveAttribute('aria-expanded', 'true')
    expect(dialog.getByRole('textbox', { name: 'Custom request headers' })).toBeInTheDocument()

    fireEvent.click(toggle)
    expect(dialog.queryByRole('textbox', { name: 'Custom request headers' })).not.toBeInTheDocument()
  })

  it('counts the saved headers on the collapsed summary', async () => {
    const twoHeaders: SavedProvider = { ...otherProvider, id: 'two-headers', customHeaders: 'X-A: 1\n\nX-B: 2' }
    vi.spyOn(providersApi, 'list').mockResolvedValue({ providers: [activeProvider, twoHeaders], activeId: activeProvider.id })
    vi.spyOn(providersApi, 'getSettings').mockResolvedValue(activeSettings)
    render(<ProviderSettings />)

    const first = await openEdit(activeProvider.id)
    expect(headersToggle(first.dialog)).toHaveTextContent('1 set')
    fireEvent.click(first.dialog.getByRole('button', { name: 'Cancel' }))

    const second = await openEdit(twoHeaders.id)
    expect(headersToggle(second.dialog)).toHaveTextContent('2 set')
  })

  it('renders an empty textarea for a fresh custom provider', async () => {
    vi.spyOn(providersApi, 'list').mockResolvedValue({ providers: [], activeId: null })
    vi.spyOn(providersApi, 'getSettings').mockResolvedValue({ skipWebFetchPreflight: true })
    render(<ProviderSettings />)

    fireEvent.click(await screen.findByRole('button', { name: /Add Model/ }))
    const dialog = within(screen.getByRole('dialog'))
    fireEvent.click(dialog.getByRole('button', { name: 'DeepSeek' }))

    const textarea = openHeadersEditor(dialog)
    expect(textarea.value).toBe('')
  })

  it('writes the textarea into env.ANTHROPIC_CUSTOM_HEADERS inside the settings JSON', async () => {
    vi.spyOn(providersApi, 'list').mockResolvedValue({ providers: [], activeId: null })
    vi.spyOn(providersApi, 'getSettings').mockResolvedValue({ skipWebFetchPreflight: true })
    render(<ProviderSettings />)

    fireEvent.click(await screen.findByRole('button', { name: /Add Model/ }))
    const dialog = within(screen.getByRole('dialog'))
    fireEvent.click(dialog.getByRole('button', { name: 'DeepSeek' }))

    const textarea = openHeadersEditor(dialog)
    fireEvent.change(textarea, {
      target: { value: 'User-Agent: claude-cli/2.1.288 (external, cli)\nX-Client-Name: Claude Code' },
    })

    const settingsJson = (dialog.getByRole('textbox', { name: 'Settings JSON' }) as HTMLTextAreaElement).value
    const parsed = JSON.parse(settingsJson) as { env?: Record<string, unknown> }
    expect(parsed.env?.ANTHROPIC_CUSTOM_HEADERS).toBe('User-Agent: claude-cli/2.1.288 (external, cli)\nX-Client-Name: Claude Code')
  })

  it('clears env.ANTHROPIC_CUSTOM_HEADERS when the textarea is emptied', async () => {
    vi.spyOn(providersApi, 'list').mockResolvedValue({ providers: [], activeId: null })
    vi.spyOn(providersApi, 'getSettings').mockResolvedValue({ skipWebFetchPreflight: true })
    render(<ProviderSettings />)

    fireEvent.click(await screen.findByRole('button', { name: /Add Model/ }))
    const dialog = within(screen.getByRole('dialog'))
    fireEvent.click(dialog.getByRole('button', { name: 'DeepSeek' }))

    const textarea = openHeadersEditor(dialog)
    fireEvent.change(textarea, { target: { value: 'X-Test: yes' } })
    let settingsJson = (dialog.getByRole('textbox', { name: 'Settings JSON' }) as HTMLTextAreaElement).value
    expect(JSON.parse(settingsJson).env?.ANTHROPIC_CUSTOM_HEADERS).toBe('X-Test: yes')

    fireEvent.change(textarea, { target: { value: '' } })
    settingsJson = (dialog.getByRole('textbox', { name: 'Settings JSON' }) as HTMLTextAreaElement).value
    expect(JSON.parse(settingsJson).env?.ANTHROPIC_CUSTOM_HEADERS).toBeUndefined()
  })

  // The shared settings.json describes the default provider only.
  const activeHeaders = 'user-agent: codex_cli_rs/0.20.0 (external; cli)'
  const activeProvider: SavedProvider = {
    ...savedProviders[0]!, id: 'active-with-headers', customHeaders: activeHeaders,
  }
  const otherProvider: SavedProvider = { ...savedProviders[1]!, id: 'other-without-headers' }
  const activeSettings = {
    providerEnvOwner: activeProvider.id,
    env: { ANTHROPIC_CUSTOM_HEADERS: activeHeaders },
  }
  const openEdit = async (id: string) => {
    fireEvent.click(within(await screen.findByTestId(`provider-${id}`)).getByRole('button', { name: 'Edit' }))
    const dialog = within(screen.getByRole('dialog'))
    const settingsJson = dialog.getByRole('textbox', { name: 'Settings JSON' }) as HTMLTextAreaElement
    // Merging the shared settings is async: wait for it before reading the result.
    await waitFor(() => expect(settingsJson.value).not.toBe(''))
    return { dialog, settingsJson }
  }

  it('keeps the textarea empty for a new provider instead of the default provider\'s headers', async () => {
    vi.spyOn(providersApi, 'list').mockResolvedValue({ providers: [], activeId: null })
    vi.spyOn(providersApi, 'getSettings').mockResolvedValue({
      skipWebFetchPreflight: true,
      env: { ANTHROPIC_CUSTOM_HEADERS: 'User-Agent: pre-existing/1.0' },
    })
    render(<ProviderSettings />)

    fireEvent.click(await screen.findByRole('button', { name: /Add Model/ }))
    const dialog = within(screen.getByRole('dialog'))
    fireEvent.click(dialog.getByRole('button', { name: 'DeepSeek' }))

    const settingsJson = dialog.getByRole('textbox', { name: 'Settings JSON' }) as HTMLTextAreaElement
    await waitFor(() => expect(settingsJson.value).not.toBe(''))
    const textarea = openHeadersEditor(dialog)
    expect(textarea.value).toBe('')
    expect(JSON.parse(settingsJson.value).env?.ANTHROPIC_CUSTOM_HEADERS).toBeUndefined()
  })

  it('shows no headers for a non-default provider without its own, and does not save the default provider\'s', async () => {
    vi.spyOn(providersApi, 'list').mockResolvedValue({ providers: [activeProvider, otherProvider], activeId: activeProvider.id })
    vi.spyOn(providersApi, 'getSettings').mockResolvedValue(activeSettings)
    const update = vi.spyOn(providersApi, 'update').mockResolvedValue({ provider: otherProvider })
    const updateSettings = vi.spyOn(providersApi, 'updateSettings').mockResolvedValue({ ok: true })
    render(<ProviderSettings />)

    const { dialog, settingsJson } = await openEdit(otherProvider.id)
    const textarea = openHeadersEditor(dialog)
    expect(textarea.value).toBe('')
    expect(JSON.parse(settingsJson.value).env?.ANTHROPIC_CUSTOM_HEADERS).toBeUndefined()

    // Saving the form untouched must not copy the default provider's headers onto this one.
    fireEvent.click(dialog.getByRole('button', { name: 'Save' }))
    await waitFor(() => expect(update).toHaveBeenCalledWith(otherProvider.id, expect.objectContaining({ customHeaders: null })))
    expect(updateSettings).not.toHaveBeenCalled()
  })

  it('shows a non-default provider\'s own headers, not the default provider\'s', async () => {
    const ownHeaders = 'X-Client: other'
    const provider: SavedProvider = { ...otherProvider, customHeaders: ownHeaders }
    vi.spyOn(providersApi, 'list').mockResolvedValue({ providers: [activeProvider, provider], activeId: activeProvider.id })
    vi.spyOn(providersApi, 'getSettings').mockResolvedValue(activeSettings)
    render(<ProviderSettings />)

    const textarea = openHeadersEditor((await openEdit(provider.id)).dialog)
    expect(textarea.value).toBe(ownHeaders)
  })

  it('still shows headers that only the shared settings hold for the default provider', async () => {
    // A default provider saved before v0.9.1 keeps its headers in settings.json alone.
    vi.spyOn(providersApi, 'list').mockResolvedValue({ providers: [otherProvider], activeId: otherProvider.id })
    vi.spyOn(providersApi, 'getSettings').mockResolvedValue({
      providerEnvOwner: otherProvider.id,
      env: { ANTHROPIC_CUSTOM_HEADERS: activeHeaders },
    })
    render(<ProviderSettings />)

    const textarea = openHeadersEditor((await openEdit(otherProvider.id)).dialog)
    expect(textarea.value).toBe(activeHeaders)
  })

  const identitySelect = (dialog: ReturnType<typeof within>) =>
    dialog.getByRole('combobox', { name: 'Client identity' }) as HTMLSelectElement

  it('fills the Codex client identity template into the headers', async () => {
    vi.spyOn(providersApi, 'list').mockResolvedValue({ providers: [], activeId: null })
    vi.spyOn(providersApi, 'getSettings').mockResolvedValue({ skipWebFetchPreflight: true })
    render(<ProviderSettings />)

    fireEvent.click(await screen.findByRole('button', { name: /Add Model/ }))
    const dialog = within(screen.getByRole('dialog'))
    fireEvent.click(dialog.getByRole('button', { name: 'DeepSeek' }))

    const textarea = openHeadersEditor(dialog)
    fireEvent.change(identitySelect(dialog), { target: { value: 'codex' } })

    expect(textarea.value).toContain('originator: codex_cli_rs')
    expect(textarea.value).toContain('OpenAI-Beta: responses=experimental')
    expect(textarea.value).toContain('X-Codex-Beta-Features: remote_compaction_v2')
    expect(textarea.value).toContain('x-codex-exclude: tools,usage.attribution')
    // The id lines carry the $SESSION_ID placeholder: the proxy derives them
    // from the cc-haha conversation id per request.
    expect(textarea.value).toContain('session-id: $SESSION_ID')
    expect(textarea.value).toContain('thread-id: $SESSION_ID')
    const settingsJson = (dialog.getByRole('textbox', { name: 'Settings JSON' }) as HTMLTextAreaElement).value
    expect(JSON.parse(settingsJson).env?.ANTHROPIC_CUSTOM_HEADERS).toContain('originator: codex_cli_rs')
    // The select now echoes the template it just produced.
    expect(identitySelect(dialog).value).toBe('codex')
  })

  it('fills the Claude Code client identity template into the headers', async () => {
    vi.spyOn(providersApi, 'list').mockResolvedValue({ providers: [], activeId: null })
    vi.spyOn(providersApi, 'getSettings').mockResolvedValue({ skipWebFetchPreflight: true })
    render(<ProviderSettings />)

    fireEvent.click(await screen.findByRole('button', { name: /Add Model/ }))
    const dialog = within(screen.getByRole('dialog'))
    fireEvent.click(dialog.getByRole('button', { name: 'DeepSeek' }))

    const textarea = openHeadersEditor(dialog)
    fireEvent.change(identitySelect(dialog), { target: { value: 'claude-code' } })

    expect(textarea.value).toMatch(/^User-Agent: claude-cli\/\S+ \(external, cli\)$/m)
    expect(textarea.value).toContain('X-Client-Name: Claude Code')
    expect(identitySelect(dialog).value).toBe('claude-code')
  })

  it('falls back to Custom once a template header is renamed', async () => {
    vi.spyOn(providersApi, 'list').mockResolvedValue({ providers: [], activeId: null })
    vi.spyOn(providersApi, 'getSettings').mockResolvedValue({ skipWebFetchPreflight: true })
    render(<ProviderSettings />)

    fireEvent.click(await screen.findByRole('button', { name: /Add Model/ }))
    const dialog = within(screen.getByRole('dialog'))
    fireEvent.click(dialog.getByRole('button', { name: 'DeepSeek' }))

    const textarea = openHeadersEditor(dialog)
    fireEvent.change(identitySelect(dialog), { target: { value: 'claude-code' } })
    expect(identitySelect(dialog).value).toBe('claude-code')

    // Extra user lines survive a merge, so the template still echoes. Renaming
    // or removing one of the template's own lines is what demotes to Custom.
    fireEvent.change(textarea, { target: { value: `${textarea.value}\nX-Extra: 1` } })
    expect(identitySelect(dialog).value).toBe('claude-code')

    fireEvent.change(textarea, {
      target: { value: textarea.value.replace('X-Client-Name: Claude Code', 'X-Client-Name: My Fork') },
    })
    expect(identitySelect(dialog).value).toBe('custom')
  })

  it('submits the template headers with the save payload', async () => {
    vi.spyOn(providersApi, 'list').mockResolvedValue({ providers: [otherProvider], activeId: activeProvider.id })
    vi.spyOn(providersApi, 'getSettings').mockResolvedValue(activeSettings)
    const update = vi.spyOn(providersApi, 'update').mockResolvedValue({ provider: otherProvider })
    render(<ProviderSettings />)

    const { dialog } = await openEdit(otherProvider.id)
    openHeadersEditor(dialog)
    fireEvent.change(identitySelect(dialog), { target: { value: 'codex' } })
    fireEvent.click(dialog.getByRole('button', { name: 'Save' }))

    await waitFor(() => expect(update).toHaveBeenCalledWith(otherProvider.id, expect.objectContaining({
      customHeaders: expect.stringContaining('originator: codex_cli_rs'),
    })))
  })

  it('merges the template into existing headers instead of replacing them', async () => {
    vi.spyOn(providersApi, 'list').mockResolvedValue({ providers: [], activeId: null })
    vi.spyOn(providersApi, 'getSettings').mockResolvedValue({ skipWebFetchPreflight: true })
    render(<ProviderSettings />)

    fireEvent.click(await screen.findByRole('button', { name: /Add Model/ }))
    const dialog = within(screen.getByRole('dialog'))
    fireEvent.click(dialog.getByRole('button', { name: 'DeepSeek' }))

    const textarea = openHeadersEditor(dialog)
    fireEvent.change(textarea, { target: { value: 'User-Agent: old-agent/1.0\nX-Title: myapp' } })

    fireEvent.change(identitySelect(dialog), { target: { value: 'claude-code' } })

    // The template's lines replace same-named ones; the hand-added line stays.
    expect(textarea.value).toMatch(/^User-Agent: claude-cli\/\S+ \(external, cli\)$/m)
    expect(textarea.value).toContain('X-Title: myapp')
    expect(textarea.value).not.toContain('old-agent')
    expect(identitySelect(dialog).value).toBe('claude-code')
  })

  it('fills the OpenCode identity template and rotates its session on re-apply', async () => {
    vi.spyOn(providersApi, 'list').mockResolvedValue({ providers: [], activeId: null })
    vi.spyOn(providersApi, 'getSettings').mockResolvedValue({ skipWebFetchPreflight: true })
    render(<ProviderSettings />)

    fireEvent.click(await screen.findByRole('button', { name: /Add Model/ }))
    const dialog = within(screen.getByRole('dialog'))
    fireEvent.click(dialog.getByRole('button', { name: 'DeepSeek' }))

    const textarea = openHeadersEditor(dialog)
    fireEvent.change(identitySelect(dialog), { target: { value: 'opencode' } })

    // In the browser host there is no app version, so the template falls back
    // to 'dev' — still a self-identifying UA, and detectable.
    expect(textarea.value).toMatch(/^User-Agent: cc-haha\/\S+$/m)
    expect(textarea.value).toMatch(/^x-opencode-session: [0-9a-f-]{36}$/m)
    expect(identitySelect(dialog).value).toBe('opencode')

    const firstSession = textarea.value.match(/^x-opencode-session: (.+)$/m)?.[1]
    fireEvent.change(identitySelect(dialog), { target: { value: 'custom' } })
    fireEvent.change(identitySelect(dialog), { target: { value: 'opencode' } })
    expect(textarea.value.match(/^x-opencode-session: (.+)$/m)?.[1]).not.toBe(firstSession)
  })

  it('shows a stale hint when the saved template version drifts from this build', async () => {
    const oldHeaders = CLAUDE_CODE_IDENTITY_HEADERS.replaceAll(CLAUDE_CODE_COMPAT_VERSION, '0.0.1-old')
    const provider: SavedProvider = { ...otherProvider, customHeaders: oldHeaders }
    vi.spyOn(providersApi, 'list').mockResolvedValue({ providers: [activeProvider, provider], activeId: activeProvider.id })
    vi.spyOn(providersApi, 'getSettings').mockResolvedValue(activeSettings)
    render(<ProviderSettings />)

    const { dialog } = await openEdit(provider.id)
    openHeadersEditor(dialog)
    expect(identitySelect(dialog).value).toBe('claude-code')
    expect(dialog.getByText(/older build \(v0\.0\.1-old\)/)).toBeInTheDocument()

    // Re-applying the template refreshes the version and clears the hint.
    fireEvent.change(identitySelect(dialog), { target: { value: 'claude-code' } })
    expect(dialog.queryByText(/older build/)).not.toBeInTheDocument()
  })

  it('rotates every Codex id-carrying line from the rotate button', async () => {
    vi.spyOn(providersApi, 'list').mockResolvedValue({ providers: [], activeId: null })
    vi.spyOn(providersApi, 'getSettings').mockResolvedValue({ skipWebFetchPreflight: true })
    render(<ProviderSettings />)

    fireEvent.click(await screen.findByRole('button', { name: /Add Model/ }))
    const dialog = within(screen.getByRole('dialog'))
    fireEvent.click(dialog.getByRole('button', { name: 'DeepSeek' }))

    const textarea = openHeadersEditor(dialog)
    fireEvent.change(identitySelect(dialog), { target: { value: 'codex' } })
    const before = textarea.value
    const beforeSession = before.match(/^session-id: (.+)$/m)?.[1]

    fireEvent.click(dialog.getByRole('button', { name: 'Rotate session id' }))
    expect(textarea.value).not.toBe(before)
    const afterSession = textarea.value.match(/^session-id: (.+)$/m)?.[1]
    expect(afterSession).not.toBe(beforeSession)
    // The id-carrying lines all move together: thread-id, request id, and the
    // window id share the new session id.
    expect(textarea.value).toContain(`thread-id: ${afterSession}`)
    expect(textarea.value).toContain(`x-client-request-id: ${afterSession}`)
    expect(textarea.value).toContain(`x-codex-window-id: ${afterSession}:0`)
    // Lines that carry no id are untouched.
    const idLine = /^(session-id|thread-id|x-client-request-id|x-codex-window-id): .+$/gm
    expect(textarea.value.replace(idLine, 'id-line')).toBe(before.replace(idLine, 'id-line'))
    expect(identitySelect(dialog).value).toBe('codex')
  })
})

describe('Google Gemini API format in ProviderSettings', () => {
  let originalPresets = useProviderStore.getState().presets

  beforeEach(() => {
    originalPresets = useProviderStore.getState().presets
    useSettingsStore.setState({ locale: 'en' })
    vi.spyOn(useSettingsStore.getState(), 'fetchAll').mockResolvedValue()
    vi.spyOn(providersApi, 'getSettings').mockResolvedValue({})
    vi.spyOn(useMagpieStore.getState(), 'refresh').mockResolvedValue(null)
    useProviderStore.setState({
      providers: [], activeId: null, hasLoadedProviders: false, isLoading: false, providerOrder: [],
      presets: BUNDLED_PROVIDER_PRESETS,
    })
  })

  afterEach(() => {
    cleanup()
    vi.restoreAllMocks()
    useProviderStore.setState({ presets: originalPresets })
  })

  it('shows a Gemini badge for saved Gemini providers and submits apiFormat=gemini with model fetching', async () => {
    const geminiSaved: SavedProvider = {
      id: 'saved-gemini',
      presetId: 'custom',
      name: 'Gemini Gateway',
      baseUrl: 'http://127.0.0.1:3425',
      apiKey: 'fake-gemini-key',
      apiFormat: 'gemini',
      models: {
        main: 'devin/gemini-4-neon',
        haiku: 'devin/gemini-4-neon',
        sonnet: 'devin/gemini-4-neon',
        opus: 'devin/gemini-4-neon',
      },
    }
    vi.spyOn(providersApi, 'list').mockResolvedValue({ providers: [geminiSaved], activeId: null })
    const fetchModels = vi.spyOn(providersApi, 'fetchModels').mockResolvedValue({
      ok: true,
      models: [{ id: 'devin/gemini-4-neon' }],
      endpoint: 'http://127.0.0.1:3425/v1beta/models',
    })
    const create = vi.spyOn(providersApi, 'create').mockImplementation(async (input) => ({
      provider: { ...input, id: 'created-gemini', apiFormat: input.apiFormat ?? 'anthropic' },
    }))

    render(<ProviderSettings />)

    const card = await screen.findByTestId('provider-saved-gemini')
    expect(card).toHaveTextContent('Gemini')
    expect(card).not.toHaveTextContent('OpenAI Responses')

    fireEvent.click(screen.getByRole('button', { name: /Add Model/ }))
    const dialog = await screen.findByRole('dialog', { name: 'Add Model' })

    fireEvent.click(within(dialog).getByRole('button', { name: 'Custom API' }))
    fireEvent.change(within(dialog).getByRole('textbox', { name: /^Base URL/ }), { target: { value: 'http://127.0.0.1:3425' } })
    fireEvent.change(within(dialog).getAllByPlaceholderText('sk-...')[0]!, { target: { value: 'magpie-test-key' } })
    fireEvent.change(within(dialog).getByLabelText(/Main Model/, { selector: 'input' }), { target: { value: 'devin/gemini-4-neon' } })

    fireEvent.click(within(dialog).getByRole('button', { name: /Anthropic Messages \(native protocol\)/ }))
    fireEvent.click(await screen.findByRole('option', { name: /Google Gemini \(proxy\)/ }))

    fireEvent.click(within(dialog).getByRole('button', { name: 'Fetch models' }))
    await waitFor(() => {
      expect(fetchModels).toHaveBeenCalledWith({
        baseUrl: 'http://127.0.0.1:3425',
        apiKey: 'magpie-test-key',
        apiFormat: 'gemini',
      })
    })

    fireEvent.click(within(dialog).getByRole('button', { name: 'Add' }))
    await waitFor(() => {
      expect(create).toHaveBeenCalledWith(expect.objectContaining({
        apiFormat: 'gemini',
        baseUrl: 'http://127.0.0.1:3425',
      }))
    })
  })

  it('displays cloud protocol badges and saves Vertex AI / Bedrock / Azure OpenAI providers', async () => {
    const savedCloudProviders: SavedProvider[] = [
      {
        id: 'saved-vertex',
        presetId: 'custom',
        name: 'GCP Vertex',
        baseUrl: 'https://us-central1-aiplatform.googleapis.com/v1/projects/p/locations/us-central1',
        apiKey: 'ya29.mock',
        apiFormat: 'google_vertex',
        models: { main: 'gemini-3-pro', haiku: 'gemini-3-pro', sonnet: 'gemini-3-pro', opus: 'gemini-3-pro' },
      },
      {
        id: 'saved-bedrock',
        presetId: 'custom',
        name: 'AWS Bedrock',
        baseUrl: 'https://bedrock-runtime.us-east-1.amazonaws.com',
        apiKey: 'ABSKmock',
        apiFormat: 'bedrock_converse',
        models: { main: 'us.anthropic.claude-sonnet-4-6-v1:0', haiku: 'us.anthropic.claude-sonnet-4-6-v1:0', sonnet: 'us.anthropic.claude-sonnet-4-6-v1:0', opus: 'us.anthropic.claude-sonnet-4-6-v1:0' },
      },
      {
        id: 'saved-azure',
        presetId: 'custom',
        name: 'Azure OpenAI',
        baseUrl: 'https://res.openai.azure.com/openai/deployments/gpt-4o?api-version=2024-10-21',
        apiKey: 'azure-key',
        apiFormat: 'azure_openai',
        models: { main: 'gpt-4o', haiku: 'gpt-4o', sonnet: 'gpt-4o', opus: 'gpt-4o' },
      },
    ]
    vi.spyOn(providersApi, 'list').mockResolvedValue({ providers: savedCloudProviders, activeId: null })
    const fetchModels = vi.spyOn(providersApi, 'fetchModels').mockResolvedValue({
      ok: true,
      models: [{ id: 'us.anthropic.claude-sonnet-4-6-v1:0' }],
      endpoint: 'https://bedrock.us-east-1.amazonaws.com/foundation-models',
    })
    const create = vi.spyOn(providersApi, 'create').mockImplementation(async (input) => ({
      provider: { ...input, id: 'created-bedrock', apiFormat: input.apiFormat ?? 'anthropic' },
    }))

    render(<ProviderSettings />)

    expect(await screen.findByTestId('provider-saved-vertex')).toHaveTextContent('Vertex AI')
    expect(screen.getByTestId('provider-saved-bedrock')).toHaveTextContent('Bedrock')
    expect(screen.getByTestId('provider-saved-azure')).toHaveTextContent('Azure OpenAI')

    fireEvent.click(screen.getByRole('button', { name: /Add Model/ }))
    const dialog = await screen.findByRole('dialog', { name: 'Add Model' })
    fireEvent.click(within(dialog).getByRole('button', { name: 'Custom API' }))
    fireEvent.change(within(dialog).getByRole('textbox', { name: /^Base URL/ }), {
      target: { value: 'https://bedrock-runtime.us-east-1.amazonaws.com' },
    })
    fireEvent.change(within(dialog).getAllByPlaceholderText('sk-...')[0]!, { target: { value: 'ABSKmock-key' } })
    fireEvent.change(within(dialog).getByLabelText(/Main Model/, { selector: 'input' }), {
      target: { value: 'us.anthropic.claude-sonnet-4-6-v1:0' },
    })

    fireEvent.click(within(dialog).getByRole('button', { name: /Anthropic Messages \(native protocol\)/ }))
    expect(await screen.findByRole('option', { name: /Google Vertex AI \/ GCP \(proxy\)/ })).toBeInTheDocument()
    expect(screen.getByRole('option', { name: /Azure OpenAI \/ Foundry \(proxy\)/ })).toBeInTheDocument()
    fireEvent.click(screen.getByRole('option', { name: /AWS Bedrock Converse \(proxy\)/ }))

    fireEvent.click(within(dialog).getByRole('button', { name: 'Fetch models' }))
    await waitFor(() => {
      expect(fetchModels).toHaveBeenCalledWith({
        baseUrl: 'https://bedrock-runtime.us-east-1.amazonaws.com',
        apiKey: 'ABSKmock-key',
        apiFormat: 'bedrock_converse',
      })
    })

    fireEvent.click(within(dialog).getByRole('button', { name: 'Add' }))
    await waitFor(() => {
      expect(create).toHaveBeenCalledWith(expect.objectContaining({
        apiFormat: 'bedrock_converse',
      }))
    })
  })

  it('allows creating, fetching models, and testing google_vertex and bedrock_converse without an API key for ambient credentials', async () => {
    vi.spyOn(providersApi, 'list').mockResolvedValue({ providers: [], activeId: null })
    const fetchModels = vi.spyOn(providersApi, 'fetchModels').mockResolvedValue({
      ok: true,
      models: [{ id: 'gemini-3-pro' }],
      endpoint: 'https://us-central1-aiplatform.googleapis.com/v1/projects/p/locations/us-central1/publishers/google/models',
    })
    const testConfig = vi.spyOn(providersApi, 'testConfig').mockResolvedValue({
      result: {
        connectivity: { success: true, latencyMs: 12 },
        proxy: { success: true, latencyMs: 15 },
      },
    })
    const create = vi.spyOn(providersApi, 'create').mockImplementation(async (input) => ({
      provider: { ...input, id: 'created-vertex-adc', apiFormat: input.apiFormat ?? 'anthropic' },
    }))

    render(<ProviderSettings />)

    fireEvent.click(screen.getByRole('button', { name: /Add Model/ }))
    const dialog = await screen.findByRole('dialog', { name: 'Add Model' })
    fireEvent.click(within(dialog).getByRole('button', { name: 'Custom API' }))
    fireEvent.change(within(dialog).getByRole('textbox', { name: /^Base URL/ }), {
      target: { value: 'https://us-central1-aiplatform.googleapis.com/v1/projects/p/locations/us-central1' },
    })
    fireEvent.change(within(dialog).getByLabelText(/Main Model/, { selector: 'input' }), {
      target: { value: 'gemini-3-pro' },
    })

    // Switch to Google Vertex AI without filling an API key
    fireEvent.click(within(dialog).getByRole('button', { name: /Anthropic Messages \(native protocol\)/ }))
    fireEvent.click(await screen.findByRole('option', { name: /Google Vertex AI \/ GCP \(proxy\)/ }))
    expect(within(dialog).getByText(/leave blank for local GCP ADC/i)).toBeInTheDocument()

    // Fetch models works with empty apiKey
    const fetchBtn = within(dialog).getByRole('button', { name: 'Fetch models' })
    expect(fetchBtn).not.toBeDisabled()
    fireEvent.click(fetchBtn)
    await waitFor(() => {
      expect(fetchModels).toHaveBeenCalledWith({
        baseUrl: 'https://us-central1-aiplatform.googleapis.com/v1/projects/p/locations/us-central1',
        apiKey: '',
        apiFormat: 'google_vertex',
      })
    })

    // Test connection sends empty apiKey (not 'local')
    fireEvent.click(within(dialog).getByRole('button', { name: 'Test Connection' }))
    await waitFor(() => {
      expect(testConfig).toHaveBeenCalledWith(expect.objectContaining({
        apiKey: '',
        apiFormat: 'google_vertex',
      }))
    })

    // Add button is enabled and saves with empty apiKey
    const addBtn = within(dialog).getByRole('button', { name: 'Add' })
    expect(addBtn).not.toBeDisabled()
    fireEvent.click(addBtn)
    await waitFor(() => {
      expect(create).toHaveBeenCalledWith(expect.objectContaining({
        apiKey: '',
        apiFormat: 'google_vertex',
      }))
    })
  })

  it('shows Vertex-specific Base URL placeholder, tooltip, aria-describedby hint, and API Format guidance for google_vertex and restores default copy for anthropic (#2074)', async () => {
    vi.spyOn(providersApi, 'list').mockResolvedValue({ providers: [], activeId: null })
    render(<ProviderSettings />)

    fireEvent.click(await screen.findByRole('button', { name: /Add Model/ }))
    const dialog = await screen.findByRole('dialog', { name: 'Add Model' })
    fireEvent.click(within(dialog).getByRole('button', { name: 'Custom API' }))

    const baseUrlInput = within(dialog).getByRole('textbox', { name: /^Base URL/ })
    const baseUrlHelp = within(dialog).getByRole('button', { name: 'Base URL help' })

    // Default anthropic format shows the generic /v1 guidance and Anthropic placeholder
    expect(baseUrlInput).toHaveAttribute('placeholder', 'https://api.example.com/anthropic')
    expect(baseUrlInput).not.toHaveAttribute('aria-describedby')
    expect(within(dialog).queryByTestId('vertex-api-format-base-url-hint')).not.toBeInTheDocument()
    fireEvent.focus(baseUrlHelp)
    expect(await screen.findByRole('tooltip')).toHaveTextContent(
      'Enter the endpoint before /v1. The remaining path is added automatically.',
    )
    fireEvent.blur(baseUrlHelp)
    expect(screen.queryByRole('tooltip')).not.toBeInTheDocument()

    // Switching to Google Vertex updates placeholder, tooltip, aria-describedby hint, and API Format guidance
    fireEvent.click(within(dialog).getByRole('button', { name: /Anthropic Messages \(native protocol\)/ }))
    fireEvent.click(await screen.findByRole('option', { name: /Google Vertex AI \/ GCP \(proxy\)/ }))

    expect(baseUrlInput).toHaveAttribute(
      'placeholder',
      'https://aiplatform.googleapis.com/v1/projects/<PROJECT_ID>/locations/global',
    )
    const describedById = baseUrlInput.getAttribute('aria-describedby')
    expect(describedById).toBeTruthy()
    const baseUrlHint = document.getElementById(describedById!)
    expect(baseUrlHint).toHaveTextContent('https://aiplatform.googleapis.com/v1/projects/<PROJECT_ID>/locations/global')
    expect(baseUrlHint).toHaveTextContent('https://<REGION>-aiplatform.googleapis.com/v1/projects/<PROJECT_ID>/locations/<REGION>')
    expect(baseUrlHint).toHaveTextContent('Express Mode: https://aiplatform.googleapis.com')

    const apiFormatHint = within(dialog).getByTestId('vertex-api-format-base-url-hint')
    expect(apiFormatHint).toHaveTextContent('<REGION>-aiplatform.googleapis.com')
    expect(apiFormatHint).not.toHaveClass('bg-[var(--color-warning-container)]')

    fireEvent.focus(baseUrlHelp)
    const vertexTooltip = await screen.findByRole('tooltip')
    expect(vertexTooltip).toHaveTextContent('https://aiplatform.googleapis.com/v1/projects/<PROJECT_ID>/locations/global')
    expect(vertexTooltip).toHaveTextContent('https://<REGION>-aiplatform.googleapis.com/v1/projects/<PROJECT_ID>/locations/<REGION>')
    expect(vertexTooltip).toHaveTextContent('https://aiplatform.googleapis.com')
    expect(vertexTooltip).not.toHaveTextContent('Enter the endpoint before /v1.')
    fireEvent.blur(baseUrlHelp)

    // Switching back to Anthropic restores the default Base URL copy
    fireEvent.click(within(dialog).getByRole('button', { name: /Google Vertex AI \/ GCP \(proxy\)/ }))
    fireEvent.click(await screen.findByRole('option', { name: /Anthropic Messages \(native protocol\)/ }))

    expect(baseUrlInput).toHaveAttribute('placeholder', 'https://api.example.com/anthropic')
    expect(baseUrlInput).not.toHaveAttribute('aria-describedby')
    expect(within(dialog).queryByTestId('vertex-api-format-base-url-hint')).not.toBeInTheDocument()
    fireEvent.focus(baseUrlHelp)
    expect(await screen.findByRole('tooltip')).toHaveTextContent(
      'Enter the endpoint before /v1. The remaining path is added automatically.',
    )
  })

  it('warns right under API Format when top-to-bottom entry fills a bare Vertex URL before selecting google_vertex (#2074)', async () => {
    vi.spyOn(providersApi, 'list').mockResolvedValue({ providers: [], activeId: null })
    render(<ProviderSettings />)

    fireEvent.click(await screen.findByRole('button', { name: /Add Model/ }))
    const dialog = await screen.findByRole('dialog', { name: 'Add Model' })
    fireEvent.click(within(dialog).getByRole('button', { name: 'Custom API' }))

    // Top-to-bottom trap: user fills Base URL first while API Format is still default anthropic
    const baseUrlInput = within(dialog).getByRole('textbox', { name: /^Base URL/ })
    fireEvent.change(baseUrlInput, { target: { value: 'https://aiplatform.googleapis.com' } })

    // Then scrolls down and selects Google Vertex AI
    fireEvent.click(within(dialog).getByRole('button', { name: /Anthropic Messages \(native protocol\)/ }))
    fireEvent.click(await screen.findByRole('option', { name: /Google Vertex AI \/ GCP \(proxy\)/ }))

    const warning = within(dialog).getByTestId('vertex-api-format-base-url-hint')
    expect(warning).toHaveClass('bg-[var(--color-warning-container)]', 'text-[var(--color-on-warning-container)]')
    expect(warning).toHaveTextContent('/v1/projects/<PROJECT_ID>/locations/<LOCATION>')
    expect(warning).toHaveTextContent('https://aiplatform.googleapis.com/v1/projects/<PROJECT_ID>/locations/global')
    expect(warning).toHaveTextContent('https://<REGION>-aiplatform.googleapis.com/v1/projects/<PROJECT_ID>/locations/<REGION>')
    expect(baseUrlInput).toHaveAttribute('aria-describedby')

    // Incomplete or malformed official Vertex paths must keep the warning visible
    for (const badVertexUrl of [
      'https://aiplatform.googleapis.com/projects/my-proj/locations/global',
      'https://aiplatform.googleapis.com/v1/projects/my-proj/locations/?foo=1',
      'https://aiplatform.googleapis.com/v1/projects/my-proj/locations/global/publishers/google/models/gemini-4-neon',
    ]) {
      fireEvent.change(baseUrlInput, { target: { value: badVertexUrl } })
      expect(
        within(dialog).getByTestId('vertex-api-format-base-url-hint'),
        `expected warning for ${badVertexUrl}`,
      ).toHaveClass('bg-[var(--color-warning-container)]')
    }

    // Valid versioned Vertex project/location roots and custom non-Google gateways stay on the calm hint
    for (const calmUrl of [
      'https://us-central1-aiplatform.googleapis.com/v1/projects/my-proj/locations/us-central1',
      'https://aiplatform.googleapis.com/v1/projects/my-proj/locations/global/publishers/google',
      'https://aiplatform.googleapis.com/v1/projects/my-proj/locations/global/publishers/google/models/gemini-4-neon:generateContent',
      'https://my-gateway.example.com/v1',
      'https://my-gateway.example.com/v1/models',
    ]) {
      fireEvent.change(baseUrlInput, { target: { value: calmUrl } })
      const calmHint = within(dialog).getByTestId('vertex-api-format-base-url-hint')
      expect(calmHint, `expected no warning for ${calmUrl}`).not.toHaveClass('bg-[var(--color-warning-container)]')
      expect(calmHint).toHaveTextContent('<REGION>-aiplatform.googleapis.com')
    }
  })

  it('shows Vertex Base URL guidance when editing an existing google_vertex provider (#2074)', async () => {
    const savedVertexProviders: SavedProvider[] = [
      {
        id: 'saved-vertex-regional',
        presetId: 'custom',
        name: 'Vertex Regional',
        baseUrl: 'https://us-central1-aiplatform.googleapis.com/v1/projects/p/locations/us-central1',
        apiKey: 'ya29.mock',
        apiFormat: 'google_vertex',
        models: { main: 'gemini-3-pro', haiku: 'gemini-3-pro', sonnet: 'gemini-3-pro', opus: 'gemini-3-pro' },
      },
      {
        id: 'saved-vertex-express',
        presetId: 'custom',
        name: 'Vertex Express',
        baseUrl: 'https://aiplatform.googleapis.com',
        apiKey: 'AIza-mock',
        apiFormat: 'google_vertex',
        models: { main: 'gemini-3-pro', haiku: 'gemini-3-pro', sonnet: 'gemini-3-pro', opus: 'gemini-3-pro' },
      },
    ]
    vi.spyOn(providersApi, 'list').mockResolvedValue({ providers: savedVertexProviders, activeId: null })
    render(<ProviderSettings />)

    // Regional saved provider: Vertex hint attached via aria-describedby, calm API Format hint
    fireEvent.click(within(await screen.findByTestId('provider-saved-vertex-regional')).getByRole('button', { name: 'Edit' }))
    const regionalDialog = within(screen.getByRole('dialog'))
    const regionalInput = regionalDialog.getByRole('textbox', { name: /^Base URL/ })
    expect(regionalInput).toHaveAttribute('placeholder', 'https://aiplatform.googleapis.com/v1/projects/<PROJECT_ID>/locations/global')
    expect(regionalInput).toHaveAttribute('aria-describedby')
    expect(regionalDialog.getByTestId('vertex-api-format-base-url-hint')).not.toHaveClass('bg-[var(--color-warning-container)]')
    fireEvent.click(regionalDialog.getByRole('button', { name: 'Cancel' }))

    // Bare Express Mode saved provider: warning callout reminds about regional/project path
    fireEvent.click(within(screen.getByTestId('provider-saved-vertex-express')).getByRole('button', { name: 'Edit' }))
    const expressDialog = within(screen.getByRole('dialog'))
    expect(expressDialog.getByTestId('vertex-api-format-base-url-hint')).toHaveClass('bg-[var(--color-warning-container)]')
  })

  it('localizes Vertex Base URL guidance in zh and covers global, regional, and Express Mode across all 5 locales (#2074)', async () => {
    for (const locale of ['en', 'zh', 'zh-TW', 'jp', 'kr'] as const) {
      expect(translate(locale, 'settings.providers.baseUrlPlaceholderGoogleVertex')).toBe(
        'https://aiplatform.googleapis.com/v1/projects/<PROJECT_ID>/locations/global',
      )
      for (const key of [
        'settings.providers.baseUrlTooltipGoogleVertex',
        'settings.providers.baseUrlHintGoogleVertex',
        'settings.providers.apiFormatGoogleVertexBareUrlHint',
      ] as const) {
        const text = translate(locale, key)
        expect(text, `${locale} missing ${key}`).not.toBe(key)
        expect(text, `${locale} ${key} missing global URL`).toContain(
          'https://aiplatform.googleapis.com/v1/projects/<PROJECT_ID>/locations/global',
        )
        expect(text, `${locale} ${key} missing regional host`).toContain(
          'https://<REGION>-aiplatform.googleapis.com/v1/projects/<PROJECT_ID>/locations/<REGION>',
        )
      }
      const bareUrlHint = translate(locale, 'settings.providers.apiFormatGoogleVertexBareUrlHint')
      expect(bareUrlHint, `${locale} bareUrlHint missing /v1 path`).toContain('/v1/projects/<PROJECT_ID>/locations/<LOCATION>')
      const formatHint = translate(locale, 'settings.providers.apiFormatGoogleVertexBaseUrlHint')
      expect(formatHint, `${locale} missing apiFormatGoogleVertexBaseUrlHint`).not.toBe('settings.providers.apiFormatGoogleVertexBaseUrlHint')
      expect(formatHint, `${locale} formatHint missing regional host`).toContain('<REGION>-aiplatform.googleapis.com')
      expect(formatHint, `${locale} formatHint missing Express Mode URL`).toContain('https://aiplatform.googleapis.com')
    }

    useSettingsStore.setState({ locale: 'zh' })
    vi.spyOn(providersApi, 'list').mockResolvedValue({ providers: [], activeId: null })
    render(<ProviderSettings />)

    fireEvent.click(await screen.findByRole('button', { name: /添加模型/ }))
    const dialog = await screen.findByRole('dialog', { name: '添加模型' })
    fireEvent.click(within(dialog).getByRole('button', { name: '自定义模型 API' }))
    fireEvent.change(within(dialog).getByRole('textbox', { name: /^接口地址/ }), {
      target: { value: 'https://aiplatform.googleapis.com' },
    })
    fireEvent.click(within(dialog).getByRole('button', { name: /Anthropic Messages（原生协议）/ }))
    fireEvent.click(await screen.findByRole('option', { name: /Google Vertex AI \/ GCP \(代理转换\)/ }))

    const baseUrlInput = within(dialog).getByRole('textbox', { name: /^接口地址/ })
    expect(baseUrlInput).toHaveAttribute(
      'placeholder',
      'https://aiplatform.googleapis.com/v1/projects/<PROJECT_ID>/locations/global',
    )
    const hintEl = document.getElementById(baseUrlInput.getAttribute('aria-describedby')!)
    expect(hintEl).toHaveTextContent('https://<REGION>-aiplatform.googleapis.com/v1/projects/<PROJECT_ID>/locations/<REGION>')
    expect(hintEl).toHaveTextContent('Express Mode：https://aiplatform.googleapis.com')
    expect(within(dialog).getByTestId('vertex-api-format-base-url-hint')).toHaveTextContent(
      '未包含完整的 /v1/projects/<PROJECT_ID>/locations/<LOCATION> 路径',
    )

    fireEvent.focus(within(dialog).getByRole('button', { name: '接口地址填写说明' }))
    const tooltip = await screen.findByRole('tooltip')
    expect(tooltip).toHaveTextContent('https://<REGION>-aiplatform.googleapis.com/v1/projects/<PROJECT_ID>/locations/<REGION>')
    expect(tooltip).not.toHaveTextContent('请填写 /v1 之前的接口地址')
  })

  it('renders the Local agent runtimes Antigravity card when the server returns antigravity status', async () => {
    vi.spyOn(providersApi, 'list').mockResolvedValue({
      providers: [],
      activeId: null,
      antigravity: {
        id: 'antigravity-acp',
        kind: 'acp',
        status: 'ready',
        models: [{ id: 'gemini-3.8-pro', name: 'Gemini 3.8 Pro' }],
        version: '1.5.17',
      },
    })
    render(<ProviderSettings />)

    const card = await screen.findByTestId('antigravity-provider-card')
    expect(within(card).getByText('Antigravity')).toBeInTheDocument()
    expect(within(card).getByText('1.5.17')).toBeInTheDocument()
    expect(within(card).getByText('Ready')).toBeInTheDocument()
  })
})

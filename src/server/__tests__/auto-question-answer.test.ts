import { afterEach, beforeEach, describe, expect, it, spyOn } from 'bun:test'
import * as fs from 'node:fs/promises'
import * as os from 'node:os'
import * as path from 'node:path'
import * as questionDecision from '../services/autoQuestionDecisionService.js'
import { ConversationService } from '../services/conversationService.js'
import { ProviderService } from '../services/providerService.js'
import { sessionService } from '../services/sessionService.js'
import { normalizeAskUserQuestionToolResult } from '../ws/cliMessageParsing.js'

describe('automatic AskUserQuestion answers', () => {
  let historyMock: ReturnType<typeof spyOn>
  let decisionMock: ReturnType<typeof spyOn>
  let configDir: string
  const originalConfigDir = process.env.CLAUDE_CONFIG_DIR
  const originalHome = process.env.HOME
  const originalUserProfile = process.env.USERPROFILE

  beforeEach(async () => {
    configDir = await fs.mkdtemp(path.join(os.tmpdir(), 'auto-question-'))
    process.env.CLAUDE_CONFIG_DIR = configDir
    process.env.HOME = configDir
    process.env.USERPROFILE = configDir
    historyMock = spyOn(sessionService, 'getSessionHistoryPage').mockResolvedValue({
      messages: [{ type: 'user', content: 'Choose the recommended project option.' }],
    } as never)
    decisionMock = spyOn(questionDecision, 'decideAutoQuestionAnswers').mockImplementation(async ({ questions }) =>
      Object.fromEntries(questions.map((question) => [question.question, question.options[0]!.label])))
  })

  afterEach(async () => {
    historyMock.mockRestore()
    decisionMock.mockRestore()
    if (originalConfigDir === undefined) delete process.env.CLAUDE_CONFIG_DIR
    else process.env.CLAUDE_CONFIG_DIR = originalConfigDir
    if (originalHome === undefined) delete process.env.HOME
    else process.env.HOME = originalHome
    if (originalUserProfile === undefined) delete process.env.USERPROFILE
    else process.env.USERPROFILE = originalUserProfile
    await fs.rm(configDir, { recursive: true, force: true })
  })

  function createPendingService() {
    const service = new ConversationService()
    const sent: any[] = []
    const callbacks: any[] = []
    const request = {
      toolName: 'AskUserQuestion',
      input: {
        questions: [{
          question: 'Which scope?',
          options: [
            { label: 'Local (Recommended)', description: 'Use this project' },
            { label: 'Global', description: 'Use every project' },
          ],
        }],
      },
    }
    const session = {
      sdkSocket: { send(line: string) { sent.push(JSON.parse(line)) } },
      pendingOutbound: [],
      pendingPermissionRequests: new Map([['req-1', request]]),
      outputCallbacks: [(message: unknown) => callbacks.push(message)],
      // Required by retainSdkMessage on the SDK-payload path.
      sdkMessages: [] as unknown[],
      sdkMessageBytes: 0,
    }
    ;(service as any).sessions.set('session-1', session)
    return { service, session, request, sent, callbacks }
  }

  /**
   * Arming the deadline resolves the timeout from settings first, so it lands a
   * few microtasks later. Poll instead of sleeping a fixed interval: a fixed
   * sleep is flaky on a slow runner and would report a false failure.
   */
  async function waitForQuestionDeadline(
    service: ConversationService,
    sessionId: string,
    requestId: string,
    timeoutMs = 1_000,
  ): Promise<any> {
    const deadline = Date.now() + timeoutMs
    for (;;) {
      const tracked = (service as any).sessions.get(sessionId)?.pendingPermissionRequests.get(requestId)
      if (tracked?.questionDeadlineTimer) return tracked
      if (Date.now() > deadline) return tracked
      await new Promise((resolve) => setTimeout(resolve, 5))
    }
  }

  it('keeps old settings without the new field disabled and preserves unknown data', async () => {
    await fs.writeFile(path.join(configDir, 'settings.json'), JSON.stringify({ futureField: { keep: true } }))
    const { service, session, request, sent } = createPendingService()

    await (service as any).autoAnswerQuestion('session-1', session, 'req-1', request)

    expect(sent).toHaveLength(0)
    expect(JSON.parse(await fs.readFile(path.join(configDir, 'settings.json'), 'utf8')))
      .toEqual({ futureField: { keep: true } })
  })

  it('submits the model choice and marks the answer as automatic', async () => {
    await fs.writeFile(path.join(configDir, 'settings.json'), JSON.stringify({
      autoQuestion: { enabled: true, timeoutMinutes: 5 },
    }))
    const { service, session, request, sent, callbacks } = createPendingService()
    ;(request.input as any).metadata = { source: 'remember' }

    await (service as any).scheduleAutoQuestionAnswer('session-1', session, 'req-1', request)
    expect(request).toHaveProperty('autoAnswerTimer')

    await (service as any).autoAnswerQuestion('session-1', session, 'req-1', request)

    expect(sent).toHaveLength(1)
    expect(sent[0]).toMatchObject({
      type: 'control_response',
      response: {
        request_id: 'req-1',
        response: {
          behavior: 'allow',
          updatedInput: {
            answers: { 'Which scope?': 'Local (Recommended)' },
            metadata: { source: 'remember', autoAnswered: true },
          },
        },
      },
    })
    expect(callbacks).toContainEqual({
      type: 'control_response',
      response: { request_id: 'req-1', response: { behavior: 'allow' } },
    })
    expect(service.respondToPermission('session-1', 'req-1', true)).toBe(false)
    expect(sent).toHaveLength(1)
  })

  it('publishes the real deadline and retains it for reconnect, then clears it on user activity', async () => {
    await fs.writeFile(path.join(configDir, 'settings.json'), JSON.stringify({ autoQuestion: { enabled: true, timeoutMinutes: 5 } }))
    const { service, session, request, callbacks } = createPendingService()
    const createdAt = Date.now() - 30_000
    Object.assign(request, { autoAnswerCreatedAt: createdAt })
    await (service as any).scheduleAutoQuestionAnswer('session-1', session, 'req-1', request)
    const deadline = createdAt + 5 * 60_000
    expect(callbacks).toContainEqual(expect.objectContaining({ type: 'control_request', request_id: 'req-1', request: expect.objectContaining({ auto_answer_deadline: deadline }) }))
    expect(service.getPendingPermissionRequests('session-1')[0]).toMatchObject({ requestId: 'req-1', autoAnswerDeadline: deadline })
    service.cancelAutoQuestionAnswer('session-1', 'req-1')
    expect(callbacks.at(-1).request.auto_answer_deadline).toBeNull()
    expect(service.getPendingPermissionRequests('session-1')[0]?.autoAnswerDeadline).toBeNull()
    const count = callbacks.length
    service.cancelAutoQuestionAnswer('session-1', 'req-1')
    expect(callbacks).toHaveLength(count)
    await (service as any).scheduleAutoQuestionAnswer('session-1', session, 'req-1', request)
    expect(request).toHaveProperty('autoAnswerTimer', undefined)
    expect(decisionMock).not.toHaveBeenCalled()
  })

  it('withdraws a countdown when settings disable auto-answer without changing the request', async () => {
    const settingsPath = path.join(configDir, 'settings.json')
    await fs.writeFile(settingsPath, JSON.stringify({ autoQuestion: { enabled: true, timeoutMinutes: 5 } }))
    const { service, session, request, callbacks } = createPendingService()
    await (service as any).scheduleAutoQuestionAnswer('session-1', session, 'req-1', request)
    ;(service as any).clearAutoAnswerWait(request)
    await fs.writeFile(settingsPath, JSON.stringify({ autoQuestion: { enabled: false, timeoutMinutes: 5 } }))
    await (service as any).scheduleAutoQuestionAnswer('session-1', session, 'req-1', request)
    expect(callbacks.at(-1).request.auto_answer_deadline).toBeNull()
    expect(service.getPendingPermissionRequests('session-1')[0]).toMatchObject({ requestId: 'req-1', autoAnswerDeadline: null })
    expect(decisionMock).not.toHaveBeenCalled()
  })

  it('does not answer after the user has resolved the request', async () => {
    await fs.writeFile(path.join(configDir, 'settings.json'), JSON.stringify({
      autoQuestion: { enabled: true, timeoutMinutes: 5 },
    }))
    const { service, session, request, sent } = createPendingService()

    expect(service.respondToPermission('session-1', 'req-1', true, undefined, {
      ...request.input,
      answers: { 'Which scope?': 'Global' },
    })).toBe(true)
    await (service as any).autoAnswerQuestion('session-1', session, 'req-1', request)

    expect(sent).toHaveLength(1)
    expect(sent[0].response.response.updatedInput.answers).toEqual({ 'Which scope?': 'Global' })
  })

  it('does not submit if automatic answering is disabled during decision work', async () => {
    const settingsPath = path.join(configDir, 'settings.json')
    await fs.writeFile(settingsPath, JSON.stringify({ autoQuestion: { enabled: true, timeoutMinutes: 5 } }))
    let releaseHistory!: () => void
    let enteredHistory!: () => void
    const entered = new Promise<void>((resolve) => { enteredHistory = resolve })
    const history = spyOn(sessionService, 'getSessionHistoryPage').mockImplementation(async () => {
      enteredHistory()
      await new Promise<void>((resolve) => { releaseHistory = resolve })
      return { messages: [] } as never
    })
    try {
      const { service, session, request, sent } = createPendingService()
      const deciding = (service as any).autoAnswerQuestion('session-1', session, 'req-1', request)
      await entered
      await fs.writeFile(settingsPath, JSON.stringify({ autoQuestion: { enabled: false, timeoutMinutes: 5 } }))
      releaseHistory()
      await deciding
      expect(sent).toHaveLength(0)
    } finally {
      history.mockRestore()
    }
  })

  it('denies an undecidable question instead of leaving the session stuck', async () => {
    await fs.writeFile(path.join(configDir, 'settings.json'), JSON.stringify({
      autoQuestion: { enabled: true, timeoutMinutes: 1 },
    }))
    decisionMock.mockResolvedValue(null)
    const info = spyOn(console, 'info').mockImplementation(() => {})
    try {
      const { service, session, request, sent } = createPendingService()
      // A question with no explicit recommendation: the model is the only path,
      // and a failed decision must not leave the CLI waiting forever — nothing
      // else in the runtime ever expires a pending permission request.
      ;(request as any).input.questions[0].options[0].label = 'Local'
      await (service as any).autoAnswerQuestion('session-1', session, 'req-1', request)
      expect(decisionMock).toHaveBeenCalledTimes(1)
      // The request was answered with a denial, so it is no longer pending.
      expect(sent).toHaveLength(1)
      expect(sent[0].response.response.behavior).toBe('deny')
      expect(service.getPendingPermissionRequests('session-1')).toHaveLength(0)
      expect(info).toHaveBeenCalledWith(expect.stringContaining('reason=no_answer_available'))
    } finally {
      info.mockRestore()
    }
  })

  it('answers a recommended question locally without calling the model', async () => {
    await fs.writeFile(path.join(configDir, 'settings.json'), JSON.stringify({
      autoQuestion: { enabled: true, timeoutMinutes: 1 },
    }))
    const info = spyOn(console, 'info').mockImplementation(() => {})
    // The beforeEach mock replaces the whole decision function, which is where
    // the deterministic path lives. Restore the real one for this test.
    decisionMock.mockRestore()
    let modelCalled = false
    const realFetch = globalThis.fetch
    globalThis.fetch = async () => { modelCalled = true; throw new Error('model must not be called for a recommended question') }
    try {
      const { service, session, request, sent } = createPendingService()
      // The fixture's question carries "(Recommended)" on its first option, so
      // the deterministic path resolves it with zero model calls — a reasoning
      // model that burns its budget cannot defeat this.
      await (service as any).autoAnswerQuestion('session-1', session, 'req-1', request)
      expect(modelCalled).toBe(false)
      expect(sent).toHaveLength(1)
      expect(sent[0].response.response.behavior).toBe('allow')
      expect(sent[0].response.response.updatedInput.answers).toEqual({ 'Which scope?': 'Local (Recommended)' })
      expect(service.getPendingPermissionRequests('session-1')).toHaveLength(0)
      expect(info).not.toHaveBeenCalledWith(expect.stringContaining('reason=no_answer_available'))
    } finally {
      globalThis.fetch = realFetch
      info.mockRestore()
    }
  })

  it('does not deny a question the user cancelled while the decision was in flight', async () => {
    await fs.writeFile(path.join(configDir, 'settings.json'), JSON.stringify({
      autoQuestion: { enabled: true, timeoutMinutes: 1 },
    }))
    decisionMock.mockResolvedValue(null)
    let releaseHistory!: () => void
    let enteredHistory!: () => void
    const entered = new Promise<void>((resolve) => { enteredHistory = resolve })
    const history = spyOn(sessionService, 'getSessionHistoryPage').mockImplementation(async () => {
      enteredHistory()
      await new Promise<void>((resolve) => { releaseHistory = resolve })
      return { messages: [] } as never
    })
    const info = spyOn(console, 'info').mockImplementation(() => {})
    try {
      const { service, session, request, sent } = createPendingService()
      ;(request as any).input.questions[0].options[0].label = 'Local'
      const deciding = (service as any).autoAnswerQuestion('session-1', session, 'req-1', request)
      await entered
      // The user touches the card while the model decision is suspended: the
      // deny must not fire over that interaction.
      service.cancelAutoQuestionAnswer('session-1', 'req-1')
      releaseHistory()
      await deciding
      expect(sent).toHaveLength(0)
      expect(service.getPendingPermissionRequests('session-1')).toHaveLength(1)
      expect(info).not.toHaveBeenCalledWith(expect.stringContaining('reason=no_answer_available'))
    } finally {
      history.mockRestore()
      info.mockRestore()
    }
  })

  it('removes an untrusted automatic marker from a manual answer', () => {
    const { service, request, sent } = createPendingService()
    expect(service.respondToPermission('session-1', 'req-1', true, undefined, {
      ...request.input,
      answers: { 'Which scope?': 'Global' },
      metadata: { source: 'remember', autoAnswered: true },
    })).toBe(true)
    expect(sent[0].response.response.updatedInput.metadata).toEqual({ source: 'remember' })
  })

  it('reschedules a waiting question from its original creation time', async () => {
    await fs.writeFile(path.join(configDir, 'settings.json'), JSON.stringify({
      autoQuestion: { enabled: true, timeoutMinutes: 5 },
    }))
    const { service, session, request } = createPendingService()
    ;(request as any).autoAnswerCreatedAt = Date.now() - 4 * 60_000
    await (service as any).scheduleAutoQuestionAnswer('session-1', session, 'req-1', request)
    const initialTimer = (request as any).autoAnswerTimer
    service.refreshAutoQuestionSettings()
    await new Promise((resolve) => setTimeout(resolve, 5))
    expect((request as any).autoAnswerTimer).toBeDefined()
    expect((request as any).autoAnswerTimer).not.toBe(initialTimer)
    service.cancelAutoQuestionAnswer('session-1', 'req-1')
  })

  it('applies a five-to-one-minute change to an overdue question without restarting', async () => {
    const settingsPath = path.join(configDir, 'settings.json')
    await fs.writeFile(settingsPath, JSON.stringify({
      autoQuestion: { enabled: true, timeoutMinutes: 5 },
    }))
    const { service, session, request, sent } = createPendingService()
    request.input.questions[0]!.options[0]!.label = '本地（推荐）'
    ;(request as any).autoAnswerCreatedAt = Date.now() - 2 * 60_000
    const history = spyOn(sessionService, 'getSessionHistoryPage').mockResolvedValue({
      messages: [{ type: 'user', content: 'Please choose the recommended option.' }],
    } as never)
    const launch = spyOn(sessionService, 'getSessionLaunchInfo').mockResolvedValue(null as never)
    try {
      await (service as any).scheduleAutoQuestionAnswer('session-1', session, 'req-1', request)
      expect(sent).toHaveLength(0)
      await fs.writeFile(settingsPath, JSON.stringify({
        autoQuestion: { enabled: true, timeoutMinutes: 1 },
      }))
      service.refreshAutoQuestionSettings()
      for (let i = 0; i < 100 && sent.length === 0; i++) {
        await new Promise((resolve) => setTimeout(resolve, 5))
      }
      expect(sent).toHaveLength(1)
      expect(sent[0].response.response.updatedInput).toMatchObject({
        answers: { 'Which scope?': '本地（推荐）' },
        metadata: { autoAnswered: true },
      })
    } finally {
      service.cancelAutoQuestionAnswer('session-1', 'req-1')
      history.mockRestore()
      launch.mockRestore()
    }
  })

  it('cancels the deadline when the user interacts with the question', async () => {
    await fs.writeFile(path.join(configDir, 'settings.json'), JSON.stringify({
      autoQuestion: { enabled: true, timeoutMinutes: 5 },
    }))
    const { service, session, request, sent } = createPendingService()
    await (service as any).scheduleAutoQuestionAnswer('session-1', session, 'req-1', request)

    service.cancelAutoQuestionAnswer('session-1', 'req-1')
    await (service as any).autoAnswerQuestion('session-1', session, 'req-1', request)

    expect(sent).toHaveLength(0)
    expect(service.getPendingPermissionRequests('session-1')).toHaveLength(1)
  })

  // Issue #1839: a team member's question is waited on through the lead session,
  // so that is where the desktop reports the user's first touch of the card.
  it("cancels a team member's deadline when the activity arrives on the lead session", async () => {
    await fs.writeFile(path.join(configDir, 'settings.json'), JSON.stringify({
      autoQuestion: { enabled: true, timeoutMinutes: 5 },
    }))
    const { service, session, request, sent } = createPendingService()
    Object.assign(session, { teamWorker: { parentSessionId: 'lead-1', teamName: 'greeting-team', name: 'asker' } })
    const leadOutput: any[] = []
    ;(service as any).sessions.set('lead-1', {
      pendingPermissionRequests: new Map(),
      outputCallbacks: [(message: unknown) => leadOutput.push(message)],
    })
    await (service as any).scheduleAutoQuestionAnswer('session-1', session, 'req-1', request)
    expect(leadOutput.at(-1).request.auto_answer_deadline).toEqual(expect.any(Number))

    service.cancelAutoQuestionAnswer('lead-1', 'req-1')
    await (service as any).autoAnswerQuestion('session-1', session, 'req-1', request)

    expect(sent).toHaveLength(0)
    expect(leadOutput.at(-1).request.auto_answer_deadline).toBeNull()
    expect(service.getPendingPermissionRequests('lead-1')).toMatchObject([{ requestId: 'req-1', autoAnswerDeadline: null }])
  })

  it('does not schedule a deadline when interaction arrives during the settings read', async () => {
    await fs.writeFile(path.join(configDir, 'settings.json'), JSON.stringify({
      autoQuestion: { enabled: true, timeoutMinutes: 5 },
    }))
    const { service, session, request } = createPendingService()

    const scheduling = (service as any).scheduleAutoQuestionAnswer('session-1', session, 'req-1', request)
    service.cancelAutoQuestionAnswer('session-1', 'req-1')
    await scheduling

    expect((request as any).autoAnswerTimer).toBeUndefined()
  })

  it('arms the unanswered-question deadline even when automatic answering is disabled', async () => {
    await fs.writeFile(path.join(configDir, 'settings.json'), JSON.stringify({
      autoQuestion: { enabled: false, timeoutMinutes: 5 },
    }))
    const { service, session } = createPendingService()
    session.pendingPermissionRequests.clear()

    // Drive the real creation path so this test fails if the backstop stops
    // being wired there — calling the scheduler directly would pass regardless.
    service.handleSdkPayload('session-1', JSON.stringify({
      type: 'control_request',
      request_id: 'req-deadline',
      request: {
        subtype: 'can_use_tool',
        tool_name: 'AskUserQuestion',
        input: { questions: [{ question: 'Which scope?', options: [{ label: 'Local' }, { label: 'Global' }] }] },
      },
    }), session.sdkSocket as never)

    // Arming resolves the deadline from settings first, so wait for the timer
    // rather than a fixed sleep — a slow runner would otherwise fail this.
    const tracked = await waitForQuestionDeadline(service, 'session-1', 'req-deadline')
    expect(tracked.questionDeadlineTimer).toBeDefined()
    // Auto-answering stays off: no auto-answer timer is armed for it.
    expect(tracked.autoAnswerTimer).toBeUndefined()
  })

  it('denies an unanswered question and pushes the resolution to the client', async () => {
    await fs.writeFile(path.join(configDir, 'settings.json'), JSON.stringify({
      autoQuestion: { enabled: false, timeoutMinutes: 5 },
    }))
    const info = spyOn(console, 'info').mockImplementation(() => {})
    try {
      const { service, session, request, sent, callbacks } = createPendingService()
      await (service as any).scheduleQuestionDeadline('session-1', session, 'req-1', request)
      ;(service as any).expireUnansweredQuestion('session-1', session, 'req-1', request)

      // The CLI is unblocked: the request is answered (as a denial) and dropped.
      expect(service.getPendingPermissionRequests('session-1')).toHaveLength(0)
      expect(sent).toHaveLength(1)
      const response = sent[0].response.response
      expect(response.behavior).toBe('deny')
      // Silence must never read as approval of an option.
      expect(response.message).toContain('did not answer')
      // Without this push the desktop card would linger, still clickable, after
      // the request is already gone — the exact "looks stuck" symptom.
      expect(callbacks.some((message) => message?.type === 'control_response')).toBe(true)
      expect(info).toHaveBeenCalledWith(expect.stringContaining('Unanswered question expired'))
    } finally {
      info.mockRestore()
    }
  })

  it('honours a longer configured timeout instead of cutting it off at the default', async () => {
    await fs.writeFile(path.join(configDir, 'settings.json'), JSON.stringify({
      autoQuestion: { enabled: true, timeoutMinutes: 30 },
    }))
    const { service, session, request } = createPendingService()
    await (service as any).scheduleQuestionDeadline('session-1', session, 'req-1', request)

    // Picking 30 minutes in settings must not be denied at the 10-minute default.
    expect((request as any).questionDeadlineMinutes).toBe(30)
  })

  it('does not expire a question that was already answered', async () => {
    await fs.writeFile(path.join(configDir, 'settings.json'), JSON.stringify({
      autoQuestion: { enabled: false, timeoutMinutes: 5 },
    }))
    const { service, session, request, sent } = createPendingService()
    await (service as any).scheduleQuestionDeadline('session-1', session, 'req-1', request)

    // Answer first; the stale deadline must then be a no-op.
    service.respondToPermission('session-1', 'req-1', true, undefined, { ...request.input, answers: { 'Which scope?': 'Global' } })
    const sentAfterAnswer = sent.length
    ;(service as any).expireUnansweredQuestion('session-1', session, 'req-1', request)

    expect((request as any).questionDeadlineTimer).toBeUndefined()
    expect(sent).toHaveLength(sentAfterAnswer)
  })

  it('restarts the deadline clock when the user interacts, instead of disarming it', async () => {
    await fs.writeFile(path.join(configDir, 'settings.json'), JSON.stringify({
      autoQuestion: { enabled: true, timeoutMinutes: 5 },
    }))
    const { service, session, request } = createPendingService()
    void (service as any).scheduleQuestionDeadline('session-1', session, 'req-1', request)
    // Wait for the settings-resolved arm before capturing it; capturing an
    // unresolved `undefined` would make the comparison below meaningless.
    const armed = await waitForQuestionDeadline(service, 'session-1', 'req-1')
    const first = armed.questionDeadlineTimer

    service.cancelAutoQuestionAnswer('session-1', 'req-1')

    // Re-armed (not cleared): an abandoned question still expires, while an
    // answer being composed is not yanked away at the old deadline.
    const second = (request as any).questionDeadlineTimer
    expect(second).toBeDefined()
    expect(second).not.toBe(first)
  })

  it('leaves an unmarked question open when the session provider cannot be identified', async () => {
    await fs.writeFile(path.join(configDir, 'settings.json'), JSON.stringify({
      autoQuestion: { enabled: true, timeoutMinutes: 5 },
    }))
    const { service, session, request, sent } = createPendingService()
    ;(session as any).usesOfficialOAuth = false
    request.input.questions[0]!.options[0]!.label = 'Local'

    await (service as any).autoAnswerQuestion('session-1', session, 'req-1', request)

    expect(sent).toHaveLength(0)
    expect(service.getPendingPermissionRequests('session-1')).toHaveLength(1)
  })

  it('does not send conversation context to a provider edited after session launch', async () => {
    await fs.writeFile(path.join(configDir, 'settings.json'), JSON.stringify({
      autoQuestion: { enabled: true, timeoutMinutes: 5 },
    }))
    const providers = new ProviderService()
    const provider = await providers.addProvider({
      presetId: 'custom', name: 'Original', apiKey: 'old-fake-key',
      baseUrl: 'https://old.invalid', apiFormat: 'anthropic',
      models: { main: 'large', haiku: 'small', sonnet: 'large', opus: 'large' },
    })
    const { service, session, request, sent } = createPendingService()
    ;(session as any).providerId = provider.id
    ;(session as any).providerConfigFingerprint = JSON.stringify(provider)
    request.input.questions[0]!.options[0]!.label = 'Local'
    await providers.updateProvider(provider.id, { apiKey: 'new-fake-key', baseUrl: 'https://new.invalid' })
    const history = spyOn(sessionService, 'getSessionHistoryPage').mockResolvedValue({
      messages: [{ type: 'user', content: 'Choose based on this project.' }],
    } as never)
    try {
      await (service as any).autoAnswerQuestion('session-1', session, 'req-1', request)
      expect(sent).toHaveLength(0)
      expect(service.getPendingPermissionRequests('session-1')).toHaveLength(1)
    } finally {
      history.mockRestore()
    }
  })

  it('keeps a subagent question open when its own transcript is unavailable', async () => {
    await fs.writeFile(path.join(configDir, 'settings.json'), JSON.stringify({
      autoQuestion: { enabled: true, timeoutMinutes: 5 },
    }))
    const { service, session, request, sent } = createPendingService()
    request.input.questions[0]!.options[0]!.label = 'Local'
    ;(request as any).agentId = 'agent-1'
    const root = spyOn(sessionService, 'getSessionHistoryPage').mockResolvedValue({
      messages: [{ type: 'user', content: 'Parent context only.' }],
    } as never)
    const agent = spyOn(sessionService, 'getSubagentTranscript').mockResolvedValue({
      messages: [], taskNotifications: [],
    })
    try {
      await (service as any).autoAnswerQuestion('session-1', session, 'req-1', request)
      expect(agent).toHaveBeenCalledWith('session-1', 'agent-1', { bounded: true })
      expect(sent).toHaveLength(0)
    } finally {
      root.mockRestore()
      agent.mockRestore()
    }
  })

  it('preserves automatic provenance in the desktop tool result', () => {
    expect(normalizeAskUserQuestionToolResult('', {
      questions: [{ question: 'Which scope?' }],
      answers: { 'Which scope?': 'Local' },
      selectionSource: 'automatic',
    })).toEqual({
      questions: [{ question: 'Which scope?' }],
      answers: { 'Which scope?': 'Local' },
      selectionSource: 'automatic',
    })
  })

  it('does not re-emit control_request frames when automatic answering is disabled and no countdown was published', async () => {
    await fs.writeFile(path.join(configDir, 'settings.json'), JSON.stringify({
      autoQuestion: { enabled: false, timeoutMinutes: 5 },
    }))
    const { service, session, request, callbacks } = createPendingService()

    await (service as any).scheduleAutoQuestionAnswer('session-1', session, 'req-1', request)
    expect(callbacks).toHaveLength(0)

    service.cancelAutoQuestionAnswer('session-1', 'req-1')
    expect(callbacks).toHaveLength(0)
  })

  it('preserves subagent_name when publishing an auto-question deadline update', async () => {
    await fs.writeFile(path.join(configDir, 'settings.json'), JSON.stringify({
      autoQuestion: { enabled: true, timeoutMinutes: 5 },
    }))
    const { service, session, request, callbacks } = createPendingService()
    ;(request as any).subagentName = 'researcher'

    await (service as any).scheduleAutoQuestionAnswer('session-1', session, 'req-1', request)

    expect(callbacks.at(-1)).toMatchObject({
      type: 'control_request',
      request_id: 'req-1',
      request: {
        subtype: 'can_use_tool',
        tool_name: 'AskUserQuestion',
        subagent_name: 'researcher',
        auto_answer_deadline: expect.any(Number),
      },
    })
  })
})

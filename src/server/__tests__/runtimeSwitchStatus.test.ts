import { afterEach, describe, expect, it, mock, spyOn } from 'bun:test'
import {
  __enqueueRuntimeTransitionForTests,
  __resetWebSocketHandlerStateForTests,
  handleWebSocket,
} from '../ws/handler.js'
import { conversationService } from '../services/conversationService.js'
import { computerUseApprovalService } from '../services/computerUseApprovalService.js'
import { sessionService } from '../services/sessionService.js'
import { SettingsService } from '../services/settingsService.js'
import { ProviderService } from '../services/providerService.js'
import * as teamPlanRuntime from '../services/teamPlanRuntime.js'
import { migrationMaintenance } from '../migrationMaintenance.js'

/**
 * Stop → switch model → continue must not read as a hang:
 * 1. The post-restart idle boundary is broadcast to every connected renderer,
 *    not just the socket that requested the switch (a renderer reconnecting
 *    mid-switch otherwise keeps its spinner on "Thinking" forever).
 * 2. A user turn that arrives behind a still-settling swap names the wait
 *    (verb "Switching model") instead of an unexplained "Thinking".
 */

async function flush(count = 200) {
  for (let i = 0; i < count; i++) await Promise.resolve()
}

function installRuntime(sessionId: string) {
  const callbacks = new Set<(message: any) => void>()
  spyOn(conversationService, 'hasSession').mockImplementation((id: string) => id === sessionId)
  spyOn(conversationService, 'stopSession').mockImplementation(() => { callbacks.clear() })
  spyOn(conversationService, 'startSession').mockResolvedValue(undefined as any)
  spyOn(conversationService, 'onOutput').mockImplementation((_id: string, callback: any) => { callbacks.add(callback) })
  spyOn(conversationService, 'removeOutputCallback').mockImplementation((_id: string, callback: any) => { callbacks.delete(callback) })
  spyOn(conversationService, 'getPendingPermissionRequests').mockReturnValue([])
  spyOn(computerUseApprovalService, 'getPendingRequests').mockReturnValue([])
  spyOn(computerUseApprovalService, 'cancelSession').mockImplementation(() => {})
  spyOn(conversationService, 'getSessionWorkDir').mockReturnValue('/tmp/runtime-switch-fixture')
  const sent = spyOn(conversationService, 'sendMessage').mockImplementation((async () => true) as any)
  spyOn(conversationService, 'requestControl').mockResolvedValue({} as any)
  spyOn(sessionService, 'getCustomTitle').mockResolvedValue('Existing title')
  spyOn(sessionService, 'appendSessionMetadata').mockResolvedValue(undefined as any)
  spyOn(sessionService, 'getSessionWorkDir').mockResolvedValue('/tmp/runtime-switch-fixture')
  spyOn(sessionService, 'getSessionLaunchInfo').mockResolvedValue({
    runtimeModelId: 'fixture-model', runtimeProviderId: 'fixture-provider', permissionMode: 'default', transcriptMessageCount: 3,
  } as any)
  spyOn(ProviderService.prototype, 'listProviders').mockResolvedValue({
    activeId: 'fixture-provider', providers: [{ id: 'fixture-provider' }], providerOrder: [],
  } as any)
  spyOn(ProviderService.prototype, 'getProvider').mockResolvedValue(null as any)
  spyOn(SettingsService.prototype, 'getUserSettings').mockResolvedValue({} as any)
  spyOn(teamPlanRuntime, 'waitForTeamRuntimeLeadReady').mockResolvedValue(undefined)
  spyOn(teamPlanRuntime, 'noteLeadUserMessage').mockResolvedValue(undefined)
  return { sent }
}

function client(sessionId: string) {
  const sent: any[] = []
  return {
    data: { sessionId, channel: 'client', clientKind: 'full', connectedAt: Date.now(), sdkToken: null, serverPort: 0, serverHost: '127.0.0.1' },
    send: mock((payload: string) => { sent.push(JSON.parse(payload)) }),
    close: mock(() => {}),
    sent,
  } as any
}

afterEach(() => {
  __resetWebSocketHandlerStateForTests()
  migrationMaintenance.resetForTests()
  mock.restore()
})

describe('runtime switch status feedback', () => {
  it('broadcasts the post-restart idle to every client, not just the requester', async () => {
    const sessionId = `switch-broadcast-${crypto.randomUUID()}`
    installRuntime(sessionId)
    const requester = client(sessionId)
    const otherClient = client(sessionId)
    handleWebSocket.open(requester)
    handleWebSocket.open(otherClient)

    handleWebSocket.message(requester, JSON.stringify({
      type: 'set_runtime_config', providerId: 'fixture-provider', modelId: 'other-model',
    }))
    await flush(2000)

    // The client that never sent set_runtime_config must still see the idle
    // boundary: a renderer reconnecting mid-switch otherwise keeps its spinner.
    expect(otherClient.sent).toContainEqual(
      expect.objectContaining({ type: 'status', state: 'idle' }),
    )
    expect(requester.sent).toContainEqual(
      expect.objectContaining({ type: 'status', state: 'idle' }),
    )
  })

  it('names the wait when a user turn arrives behind a pending runtime swap', async () => {
    const sessionId = `switch-verb-${crypto.randomUUID()}`
    const { sent } = installRuntime(sessionId)
    const ws = client(sessionId)
    handleWebSocket.open(ws)

    let releaseSwap!: () => void
    const swap = new Promise<void>(resolve => { releaseSwap = resolve })
    // Do NOT await the enqueue result: it settles only when the transition
    // itself resolves, and the whole point is to inspect the wait window.
    void __enqueueRuntimeTransitionForTests(sessionId, swap)
    await flush()

    handleWebSocket.message(ws, JSON.stringify({ type: 'user_message', content: 'continue' }))
    await flush(500)

    // While the swap is still pending, the spinner must say what it is doing
    // instead of an unexplained "Thinking".
    expect(ws.sent).toContainEqual(
      expect.objectContaining({ type: 'status', state: 'thinking', verb: 'Switching model' }),
    )
    expect(sent.mock.calls.length).toBe(0)

    releaseSwap()
    await swap
    await flush(2000)
    // The turn proceeded on the new runtime once the swap settled.
    expect(sent.mock.calls.length).toBe(1)
  })
})

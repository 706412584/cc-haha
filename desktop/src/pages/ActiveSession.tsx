import { SessionDelegationReviewBar } from '@/components/sessionDelegation/SessionDelegationReviewBar'
import { SessionDelegationDialog } from '@/components/sessionDelegation/SessionDelegationDialog'
import { DelegatedSessionsManageButton, DelegationChangeStatusList, DelegationSyncNotice } from '@/components/sessionDelegation/DelegationActivityExtras'
import { EMPTY_DELEGATED_SESSION_ROWS, useSessionDelegationStore, useSessionDelegationSync } from '@/stores/sessionDelegationStore'
import { openSessionSource } from '@/lib/sessionNavigation'
import { AgentTeamsPlanCard } from '@/components/agentTeams/AgentTeamsPlanCard'
import { lazy, Suspense, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import type { RefObject } from 'react'
import { ArrowLeft, Eye, Folder, GitBranch, GitFork, History, Target, MessageCircleQuestion, TriangleAlert } from 'lucide-react'
import { IconButton } from '@/components/ui/IconButton'
import { openSideChat } from '@/lib/workspace/openSideChat'
import { workspaceOpen } from '@/lib/workspace/openTarget'
import {
  SCHEDULED_TAB_ID,
  SETTINGS_TAB_ID,
  TEAM_TAB_PREFIX,
  TERMINAL_TAB_PREFIX,
  WORKBENCH_TAB_PREFIX,
  useTabStore,
  type TabType,
} from '../stores/tabStore'
import { useSessionStore } from '../stores/sessionStore'
import { useSessionRuntimeStore } from '../stores/sessionRuntimeStore'
import { useUIStore } from '../stores/uiStore'
import { useChatStore } from '../stores/chatStore'
import { projectsApi } from '../api/projects'
import { wsManager } from '../api/websocket'
import { ANTIGRAVITY_ACP_PROVIDER_ID } from '../constants/antigravityAcp'
import { useCLITaskStore } from '../stores/cliTaskStore'
import { teamTaskWindowsForSnapshot, useTeamStore } from '../stores/teamStore'
import { interruptedTeamNameOf, useTeamPlanStore } from '../stores/teamPlanStore'
import {
  WORKSPACE_BOTTOM_DEFAULT_HEIGHT,
  WORKSPACE_BOTTOM_MAX_HEIGHT,
  WORKSPACE_BOTTOM_MIN_HEIGHT,
  useWorkspaceStore,
} from '../stores/workspaceStore'
import { useWorkspaceContentStore } from '../stores/workspaceContentStore'
import { useTranslation } from '../i18n'
import { Button } from '@/components/ui/Button'
import { LoadingState } from '@/components/ui/LoadingState'
import { Tooltip } from '@/components/ui/Tooltip'
import { BrandSeal } from '@/components/composite/BrandSeal'
import { NewSessionStarter } from '@/components/layout/NewSessionStarter'
import { getSessionProjectKey, getSessionWorkspaceLabel } from '@/components/layout/sidebarTaskGroups'
import { resolveProjectDisplayName, useProjectDisplayNameRevision } from '../stores/projectDisplayNameStore'
import { MessageList } from '../components/chat/MessageList'
import { ChatInput } from '../components/chat/ChatInput'
import { TrajectoryViewSwitch } from '../components/trajectory/TrajectoryViewSwitch'
import { TrajectoryLinkContext } from '../components/trajectory/TrajectoryLinkContext'
import { useTrajectoryViewStore } from '../stores/trajectoryViewStore'
import {
  SessionChatHeader,
  SessionChatSurface,
  type SessionHeaderMetaItem,
} from '@/components/chat/SessionChatSurface'
import { getWorktreeDisplayName, WorktreeDetails } from '../components/chat/WorktreeDetails'
import { Modal } from '@/components/ui/Modal'
import { SessionTaskBar } from '../components/chat/SessionTaskBar'
import { SoloCouncilPanel } from '../components/chat/SoloCouncilPanel'
import { BackgroundTasksBar } from '../components/chat/BackgroundTasksBar'
import { SessionActivityButton } from '../components/activity/SessionActivityButton'
import {
  WorkspaceSurface,
  useWorkspaceBrowserEventBridge,
} from '../components/workbench/WorkspaceSurface'
import { AgentTeamsStrip } from '../components/agentTeams/AgentTeamsSummary'
import { endedBeforeAnyMemberJoined, getWorkbenchPhase, snapshotWithHistoricalMembers } from '../components/agentTeams/agentTeamsModel'
import { isAntigravitySwarmPaused } from '../lib/teamRunning'
import {
  SessionActivityPanel,
  type OpenSubagentPayload,
} from '../components/activity/SessionActivityPanel'
import { getMainSessionActivityModel, hasVisibleSessionActivity, type ActivityRow } from '../components/activity/sessionActivityModel'
import { runsForSession, useWorkflowStore } from '../stores/workflowStore'
import type { SessionListItem } from '../types/session'
import type { ActiveGoalState, TokenUsage } from '../types/chat'
import type { TeamMember } from '../types/team'
import { useWorkspaceAdaptiveLayout } from '@/hooks/useWorkspaceAdaptiveLayout'
import { useMobileViewport } from '../hooks/useMobileViewport'
import { useWorkspaceShortcuts } from '../hooks/useWorkspaceShortcuts'
import { useWorkspaceFocusReturn } from '../hooks/useWorkspaceFocusReturn'
import { isDesktopRuntime } from '../lib/desktopRuntime'
import { constrainWorkspaceSideWidth, measureWorkspaceSidePanel, WORKSPACE_SIDE_MIN_WIDTH, type WorkspaceSideBounds } from '@/lib/workspace/sidePanelSize'
import { formatTokenCount } from '../lib/formatTokenCount'
import {
  COMPOSER_PREFILL_EVENT,
  WelcomeTaskCards,
  type ComposerPrefillDetail,
  type WelcomeTaskCard,
} from '../components/welcome/WelcomeTaskCards'
import { RecentActivityCard } from '../components/welcome/RecentActivityCard'
import {
  createBackgroundTaskDismissKey,
  hasRunningBackgroundTasks as hasAnyRunningBackgroundTasks,
} from '../lib/backgroundTasks'
import { useActivityPanelStore } from '../stores/activityPanelStore'
import { useSettingsStore } from '../stores/settingsStore'
import { getSessionBrowsablePath, getSessionWorkspaceState } from '../lib/sessionWorkspace'
import type { AgentTaskNotification, UIMessage } from '../types/chat'
import { useSessionGitInfo } from '../hooks/useSessionGitInfo'

/**
 * Stable fallbacks for optional session state. A `?? []` / `?? {}` literal allocates a
 * fresh value on every render, and both of these feed the `activityModel` dependency
 * array below — so an idle session with no messages or no agent notifications rebuilt
 * the whole activity model on every render. 29586ce38 fixed exactly this in
 * MessageList.tsx; the same pattern was still here.
 */
const EMPTY_MESSAGES: UIMessage[] = []

const TASK_POLL_INTERVAL_MS = 1000
const ACTIVITY_AUTOCLOSE_GRACE_MS = 2000
const WORKSPACE_RESIZE_STEP = 32
const TERMINAL_RESIZE_STEP = 24
const EMPTY_DISMISSED_BACKGROUND_TASK_KEYS: readonly string[] = []
const EMPTY_AGENT_TASK_NOTIFICATIONS: Record<string, AgentTaskNotification> = {}

// Loaded on first switch to 轨迹, so sessions that never open it pay nothing.
const TrajectoryView = lazy(() => import('../components/trajectory/TrajectoryView'))

function isSessionTabState(activeTabId: string | null, activeTabType: TabType | null | undefined) {
  if (!activeTabId) return false
  if (activeTabType === 'session') return true
  if (activeTabType) return false
  return activeTabId !== SETTINGS_TAB_ID &&
    activeTabId !== SCHEDULED_TAB_ID &&
    !activeTabId.startsWith(TERMINAL_TAB_PREFIX) &&
    !activeTabId.startsWith(WORKBENCH_TAB_PREFIX) &&
    !activeTabId.startsWith(TEAM_TAB_PREFIX)
}

function getTokenUsageTotal(usage: TokenUsage): number {
  return (
    usage.input_tokens +
    usage.output_tokens +
    (usage.cache_read_tokens ?? 0) +
    (usage.cache_creation_tokens ?? 0)
  )
}

function getSessionTerminalCwd(session: SessionListItem | undefined) {
  return getSessionBrowsablePath(session)
}

function ActiveGoalStrip({
  goal,
  isRunning,
  compact,
}: {
  goal: ActiveGoalState | null | undefined
  isRunning: boolean
  compact: boolean
}) {
  const t = useTranslation()
  if (!goal || goal.action === 'completed') return null

  const objective = goal.objective ?? goal.message
  if (!objective) return null

  const statusLabel = isRunning
    ? t('chat.activeGoal.running')
    : goal.status === 'paused'
      ? t('chat.activeGoal.paused')
      : t('chat.activeGoal.active')
  const meta = [
    goal.budget ? t('chat.activeGoal.budget', { value: goal.budget }) : null,
    goal.elapsed ? t('chat.activeGoal.elapsed', { value: goal.elapsed }) : null,
    goal.continuations ? t('chat.activeGoal.continuations', { value: goal.continuations }) : null,
  ].filter((value): value is string => value !== null)

  return (
    <div
      data-testid="active-goal-strip"
      className={[
        'v6c-glass-card mt-2 flex max-w-full items-center gap-2 rounded-[var(--radius-control)] border border-[var(--color-memory-border)] bg-[var(--color-memory-surface)] px-2.5 py-1.5',
        compact ? 'text-[11px]' : 'text-[12px]',
      ].join(' ')}
    >
      <Target size={compact ? 13 : 14} className="shrink-0 text-[var(--color-memory-accent)]" strokeWidth={1.75} aria-hidden="true" />
      <span className="shrink-0 font-semibold text-[var(--color-text-primary)]">
        {t('chat.activeGoal.title')}
      </span>
      <span className="h-1.5 w-1.5 shrink-0 rounded-full bg-[var(--color-memory-accent)]" aria-hidden="true" />
      <span className="shrink-0 text-[var(--color-text-tertiary)]">{statusLabel}</span>
      <span className="min-w-0 flex-1 truncate font-medium text-[var(--color-text-primary)]" title={objective}>
        {objective}
      </span>
      {meta.length > 0 ? (
        <span className="hidden shrink-0 items-center gap-1.5 text-[11px] text-[var(--color-text-tertiary)] lg:flex">
          {meta.map((item) => (
            <span key={item} className="max-w-[140px] truncate">{item}</span>
          ))}
        </span>
      ) : null}
    </div>
  )
}

/**
 * Bounds of the split workspace panel. It may take up to 70% of the row, but
 * never the room the chat column needs: `SessionChatSurface` pins the compact
 * column at `min-w-[400px]` and the resize handle below is 1px, so a persisted
 * width past `100% - 401px` (860px in a 1160px row) pushed the panel's right
 * edge — the review toolbar, the file tree — out of the window. The minimum
 * yields to the same bound, since `min-width` beats `max-width` and would
 * otherwise reintroduce the overflow in a narrow window.
 */
const WORKSPACE_SPLIT_PANEL_BOUNDS = 'max-w-[min(70%,calc(100%_-_401px))] min-w-[min(420px,54%,calc(100%_-_401px))]'

function WorkspaceResizeHandle({
  panelRef,
  active,
  side = 'right',
}: {
  panelRef: RefObject<HTMLElement>
  active: boolean
  side?: 'left' | 'right'
}) {
  const t = useTranslation()
  const width = useWorkspaceStore((state) => state.sideWidth)
  const setWidth = useWorkspaceStore((state) => state.setSideWidth)
  const [bounds, setBounds] = useState<WorkspaceSideBounds | null>(null)
  const [dragging, setDragging] = useState(false)
  const dragRef = useRef<{
    startX: number; startWidth: number; scale: number; pointerId: number; target: HTMLElement
  } | null>(null)
  const stopDrag = useCallback(() => {
    dragRef.current = null
    setDragging(false)
  }, [])

  useEffect(() => {
    if (!active) stopDrag()
  }, [active, stopDrag])

  useLayoutEffect(() => {
    const measure = () => {
      const next = measureWorkspaceSidePanel(panelRef.current, 0).bounds
      setBounds(current => current?.min === next?.min && current?.max === next?.max ? current : next)
    }
    measure()
    const row = panelRef.current?.parentElement
    const observer = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(measure)
    if (row) observer?.observe(row)
    window.addEventListener('resize', measure)
    return () => {
      observer?.disconnect()
      window.removeEventListener('resize', measure)
    }
  }, [panelRef])

  useEffect(() => {
    if (!dragging) return
    const drag = dragRef.current
    const originalCursor = document.body.style.cursor
    const originalSelect = document.body.style.userSelect
    const matchesPointer = (event: PointerEvent) => event.pointerId === undefined || event.pointerId === drag?.pointerId
    const handlePointerMove = (event: PointerEvent) => {
      const current = dragRef.current
      if (!current || !matchesPointer(event)) return
      if (typeof event.buttons === 'number' && (event.buttons & 1) === 0) {
        stopDrag()
        return
      }
      const delta = side === 'left' ? event.clientX - current.startX : current.startX - event.clientX
      const next = current.startWidth + delta / current.scale
      const available = measureWorkspaceSidePanel(panelRef.current, current.startWidth).bounds
      setWidth(constrainWorkspaceSideWidth(next, available))
    }
    const handlePointerUp = (event: PointerEvent) => { if (matchesPointer(event)) stopDrag() }
    document.body.style.cursor = 'col-resize'
    document.body.style.userSelect = 'none'
    window.addEventListener('pointermove', handlePointerMove)
    window.addEventListener('pointerup', handlePointerUp)
    window.addEventListener('pointercancel', handlePointerUp)
    window.addEventListener('blur', stopDrag)
    return () => {
      dragRef.current = null
      document.body.style.cursor = originalCursor
      document.body.style.userSelect = originalSelect
      window.removeEventListener('pointermove', handlePointerMove)
      window.removeEventListener('pointerup', handlePointerUp)
      window.removeEventListener('pointercancel', handlePointerUp)
      window.removeEventListener('blur', stopDrag)
      if (drag && drag.target.hasPointerCapture?.(drag.pointerId)) drag.target.releasePointerCapture(drag.pointerId)
    }
  }, [dragging, panelRef, setWidth, side, stopDrag])

  return (
    <div
      role="separator"
      aria-label={t('workspace.resizePanel')}
      aria-orientation="vertical"
      aria-valuemin={Math.round(bounds?.min ?? WORKSPACE_SIDE_MIN_WIDTH)}
      aria-valuemax={Math.round(bounds?.max ?? Math.max(width, WORKSPACE_SIDE_MIN_WIDTH))}
      aria-valuenow={Math.round(constrainWorkspaceSideWidth(width, bounds))}
      tabIndex={active ? 0 : -1}
      data-testid="workspace-resize-handle"
      onPointerDown={(event) => {
        if (!active || event.button !== 0 || event.isPrimary === false || dragRef.current) return
        event.preventDefault()
        const measured = measureWorkspaceSidePanel(panelRef.current, width)
        dragRef.current = {
          startX: event.clientX, startWidth: measured.width, scale: measured.scale,
          pointerId: event.pointerId, target: event.currentTarget,
        }
        event.currentTarget.setPointerCapture?.(event.pointerId)
        setDragging(true)
      }}
      onLostPointerCapture={stopDrag}
      onKeyDown={(event) => {
        if (!active || (event.key !== 'ArrowLeft' && event.key !== 'ArrowRight')) return
        event.preventDefault()
        const measured = measureWorkspaceSidePanel(panelRef.current, width)
        const growKey = side === 'left' ? 'ArrowRight' : 'ArrowLeft'
        const next = measured.width + (event.key === growKey ? WORKSPACE_RESIZE_STEP : -WORKSPACE_RESIZE_STEP)
        setWidth(constrainWorkspaceSideWidth(next, measured.bounds))
      }}
      className="relative z-[var(--z-raised)] w-px shrink-0 touch-none cursor-col-resize bg-[var(--color-border)] outline-none transition-colors hover:bg-[var(--color-border-focus)] focus-visible:bg-[var(--color-border-focus)]"
    >
      <div aria-hidden="true" className="absolute -inset-x-1 inset-y-0" />
    </div>
  )
}

function TerminalResizeHandle() {
  const t = useTranslation()
  const height = useWorkspaceStore((state) => state.bottomHeight)
  const setHeight = useWorkspaceStore((state) => state.setBottomHeight)
  const [dragState, setDragState] = useState<{ startY: number; startHeight: number } | null>(null)
  const dragStateRef = useRef(dragState)

  useEffect(() => {
    dragStateRef.current = dragState
  }, [dragState])

  useEffect(() => {
    if (!dragState) return

    const handlePointerMove = (event: PointerEvent) => {
      const current = dragStateRef.current
      if (!current) return
      setHeight(current.startHeight + current.startY - event.clientY)
    }

    const handlePointerUp = () => {
      setDragState(null)
    }

    document.body.style.cursor = 'row-resize'
    document.body.style.userSelect = 'none'
    window.addEventListener('pointermove', handlePointerMove)
    window.addEventListener('pointerup', handlePointerUp)
    window.addEventListener('pointercancel', handlePointerUp)

    return () => {
      document.body.style.cursor = ''
      document.body.style.userSelect = ''
      window.removeEventListener('pointermove', handlePointerMove)
      window.removeEventListener('pointerup', handlePointerUp)
      window.removeEventListener('pointercancel', handlePointerUp)
    }
  }, [dragState, setHeight])

  return (
    <div
      role="separator"
      aria-label={t('terminal.resizePanel')}
      aria-orientation="horizontal"
      aria-valuemin={WORKSPACE_BOTTOM_MIN_HEIGHT}
      aria-valuemax={WORKSPACE_BOTTOM_MAX_HEIGHT}
      aria-valuenow={height}
      tabIndex={0}
      data-testid="terminal-resize-handle"
      onPointerDown={(event) => {
        if (event.button !== 0) return
        event.preventDefault()
        setDragState({ startY: event.clientY, startHeight: height })
      }}
      onKeyDown={(event) => {
        if (event.key === 'ArrowUp') {
          event.preventDefault()
          setHeight(height + TERMINAL_RESIZE_STEP)
        }
        if (event.key === 'ArrowDown') {
          event.preventDefault()
          setHeight(height - TERMINAL_RESIZE_STEP)
        }
        if (event.key === 'Home') {
          event.preventDefault()
          setHeight(WORKSPACE_BOTTOM_MIN_HEIGHT)
        }
        if (event.key === 'End') {
          event.preventDefault()
          setHeight(WORKSPACE_BOTTOM_MAX_HEIGHT)
        }
      }}
      onDoubleClick={() => setHeight(WORKSPACE_BOTTOM_DEFAULT_HEIGHT)}
      className="group absolute inset-x-0 -top-1 z-[var(--z-raised)] flex h-2 cursor-row-resize items-center bg-transparent outline-none"
    >
      <div className="h-px flex-1 bg-transparent transition-colors group-hover:bg-[var(--color-border-focus)] group-focus-visible:bg-[var(--color-border-focus)]" />
    </div>
  )
}

export function ActiveSession({ sessionId, active = true }: { sessionId?: string; active?: boolean } = {}) {
  useProjectDisplayNameRevision()
  const isMobileLayout = useMobileViewport() && !isDesktopRuntime()
  const workbenchPanelRef = useRef<HTMLElement>(null)
  const selectedTabId = useTabStore((s) => s.activeTabId)
  const activeTabId = sessionId ?? selectedTabId
  const [dismissedBackgroundTaskKeysBySession, setDismissedBackgroundTaskKeysBySession] = useState<Record<string, Set<string>>>({})
  const activeTabType = useTabStore((s) => s.tabs.find((tab) => tab.sessionId === (sessionId ?? s.activeTabId))?.type ?? null)
  const activeTabTitle = useTabStore((s) => s.tabs.find((tab) => tab.sessionId === (sessionId ?? s.activeTabId))?.title)
  const sessions = useSessionStore((s) => s.sessions)
  const connectToSession = useChatStore((s) => s.connectToSession)
  const stopBackgroundTask = useChatStore((s) => s.stopBackgroundTask)
  const sessionState = useChatStore((s) => activeTabId ? s.sessions[activeTabId] : undefined)
  // Hand-off context attached to this session (if any). Drives a small chip
  // in the header so the user remembers the AI started with summarized
  // prior context. Set by the "Continue from here" flow on success.
  const handoffInfoForActive = useSessionRuntimeStore((s) =>
    activeTabId ? s.handoffInfo[activeTabId] : undefined,
  )
  // Live mode flags drive the always-visible status chip in the chat header
  // so the user can see at a glance which session-level mode is active. The
  // `+`-menu toggle in ChatInput is the entry point but only surfaces the
  // current state inside that menu — the chip is the persistent affordance
  // that the steering contract calls "明示当前模式" (must be explicit).
  const coordinatorModeForActive = useSessionRuntimeStore((s) =>
    activeTabId ? s.coordinatorModes[activeTabId] ?? false : false,
  )
  const pipelineModeForActive = useSessionRuntimeStore((s) =>
    activeTabId ? s.pipelineModes[activeTabId] ?? 'normal' : 'normal',
  )
  const soloPipelineModeForActive = pipelineModeForActive === 'solo'
  const rePipelineModeForActive = pipelineModeForActive === 're'
  const pendingProviderTransition = sessionState?.pendingProviderTransition ?? null
  const runtimeConfigError = sessionState?.runtimeConfigError ?? null
  const fetchSessionTasks = useCLITaskStore((s) => s.fetchSessionTasks)
  const trackedTaskSessionId = useCLITaskStore((s) => s.sessionId)
  const cliTasks = useCLITaskStore((s) => s.tasks)
  const cliTasksCompletedAndDismissed = useCLITaskStore((s) => s.completedAndDismissed)
  const hasIncompleteTasks = cliTasks.some((task) => task.status !== 'completed')
  const hasRunningTasks = cliTasks.some((task) => task.status === 'in_progress')
  const unifiedActivityPanelEnabled = useSettingsStore((state) => state.unifiedActivityPanelEnabled)
  const isActivityPanelOpen = useActivityPanelStore((state) => activeTabId ? state.isOpen(activeTabId) : false)
  const openActivityPanel = useActivityPanelStore((state) => state.open)
  const closeActivityPanel = useActivityPanelStore((state) => state.close)
  const dismissActivityBackgroundTaskKeys = useActivityPanelStore((state) => state.dismissBackgroundTaskKeys)
  const pruneActivityBackgroundTaskKeys = useActivityPanelStore((state) => state.pruneDismissedBackgroundTaskKeys)
  const dismissedBackgroundTaskKeyList = useActivityPanelStore((state) =>
    activeTabId
      ? state.dismissedBackgroundTaskKeysBySession[activeTabId] ?? EMPTY_DISMISSED_BACKGROUND_TASK_KEYS
      : EMPTY_DISMISSED_BACKGROUND_TASK_KEYS,
  )
  const chatState = sessionState?.chatState ?? 'idle'
  const trajectoryMode = useTrajectoryViewStore((state) => activeTabId ? state.modes[activeTabId] === 'trajectory' : false)
  const trajectoryOpened = useTrajectoryViewStore((state) => activeTabId ? state.opened[activeTabId] === true : false)
  const trajectoryLink = useMemo(() => (activeTabId ? { sessionId: activeTabId } : null), [activeTabId])
  // Mobile has no header to switch from, and a ledger plus detail pane does not fit a phone.
  const showTrajectory = trajectoryMode && !isMobileLayout
  const tokenUsage = sessionState?.tokenUsage ?? { input_tokens: 0, output_tokens: 0 }
  const hasRunningBackgroundTasks = hasAnyRunningBackgroundTasks(sessionState?.backgroundAgentTasks)
  const stoppingBackgroundTaskIds = sessionState?.stoppingBackgroundTaskIds

  const session = sessions.find((s) => s.id === activeTabId)
  const memberInfo = useTeamStore((s) => activeTabId ? s.getMemberBySessionId(activeTabId) : null)
  const activeTeam = useTeamStore((s) => s.activeTeam)
  const isMemberSession = Boolean(memberInfo)
  const runtimeProviderId = useSessionRuntimeStore((s) => activeTabId ? s.selections[activeTabId]?.providerId : undefined)
  const isAntigravity = runtimeProviderId === ANTIGRAVITY_ACP_PROVIDER_ID || session?.runtimeProviderId === ANTIGRAVITY_ACP_PROVIDER_ID
  const isLean = session?.agentProfile === 'lean'
  const sessionMessageCount = Math.max(
    sessionState?.messages.length ?? 0,
    session?.messageCount ?? 0,
  )
  const sessionSlashCommandCount = sessionState?.slashCommands.length ?? 0
  const agentTeamsSnapshots = useTeamStore((s) => activeTabId
    ? s.workbenchesBySession[activeTabId]?.snapshots
    : undefined)
  const agentTeamsSnapshot = useMemo(() => (
    agentTeamsSnapshots?.length
      ? snapshotWithHistoricalMembers(agentTeamsSnapshots, agentTeamsSnapshots.length - 1)
      : undefined
  ), [agentTeamsSnapshots])
  const interruptedTeamName = useTeamPlanStore(interruptedTeamNameOf(activeTabId))
  const activeTeamStartedAt = useTeamStore((s) => activeTabId
    ? s.activeTeamStartedAtBySession[activeTabId]
    : undefined)
  // Subscribed to the same slice the strip reads, so hiding the strip re-runs
  // this selector and drops it from the header.
  const teamStripHidden = useTeamStore((s) => activeTabId && s.workbenchesBySession[activeTabId]
    ? s.isTeamStripHidden(activeTabId, s.workbenchesBySession[activeTabId]?.snapshots.at(-1)?.team.incarnationId)
    : false)
  const fetchTeamForSession = useTeamStore((s) => s.fetchTeamForSession)
  const isSessionTab = Boolean(activeTabId) && isSessionTabState(activeTabId, activeTabType)
  const { gitInfo: currentGitInfo } = useSessionGitInfo({
    sessionId: activeTabId,
    enabled: isSessionTab,
    visible: active,
    workDir: session?.workDir,
    chatState,
    messageCount: sessionMessageCount,
    secondaryRefreshKey: sessionSlashCommandCount,
  })
  const mobileSideChatWorkspace = useWorkspaceStore((state) => {
    const workspace = activeTabId ? state.bySession[activeTabId] : undefined
    if (!workspace?.tabs.some((tab) => tab.kind === 'side-chat')) return false
    const activeTab = workspace.tabs.find((tab) => tab.id === workspace.activeSideTabId)
    return activeTab?.kind === 'side-chat' || activeTab?.kind === 'file' || activeTab?.kind === 'browser' || activeTab?.kind === 'remote-browser'
  })
  const workspaceEnabled = Boolean(activeTabId) &&
    isSessionTabState(activeTabId, activeTabType) &&
    (!isMobileLayout || mobileSideChatWorkspace)
  const workspaceLayout = useWorkspaceStore((state) =>
    workspaceEnabled && activeTabId ? state.bySession[activeTabId]?.layout ?? 'hidden' : 'hidden',
  )
  const showWorkbench = workspaceLayout !== 'hidden' && !isMemberSession
  const sideChatOpen = useWorkspaceStore(state => {
    const workspace = activeTabId ? state.bySession[activeTabId] : undefined
    return Boolean(showWorkbench && workspace?.tabs.some(tab => tab.id === workspace.activeSideTabId && tab.kind === 'side-chat'))
  })
  const showRightPanel = showWorkbench
  const showLegacyActivity = !unifiedActivityPanelEnabled
  const showUnifiedActivity = unifiedActivityPanelEnabled && !isMemberSession
  // `full` still renders the same panel; the chat column is what gives way, so
  // no tab is recreated and no page or PTY restarts on the way in or out.
  const compactWorkspace = useWorkspaceAdaptiveLayout(workbenchPanelRef, showWorkbench)
  const isWorkspaceFull = workspaceLayout === 'full' || compactWorkspace || (showWorkbench && isMobileLayout)
  const rightPanelWidth = useWorkspaceStore((state) => state.sideWidth)
  const sidebarPosition = useUIStore((state) => state.sidebarPosition)
  const workspacePanelSide: 'left' | 'right' = !isMobileLayout && sidebarPosition === 'right' ? 'left' : 'right'
  const showTerminalPanel = useWorkspaceStore((state) =>
    workspaceEnabled && activeTabId ? state.bySession[activeTabId]?.bottomOpen ?? false : false,
  )
  const hasBottomTerminals = useWorkspaceStore((state) =>
    workspaceEnabled && activeTabId
      ? (state.bySession[activeTabId]?.tabs ?? []).some((tab) => tab.dock === 'bottom')
      : false,
  )
  const terminalPanelHeight = useWorkspaceStore((state) => state.bottomHeight)
  const workspaceIsGitRepo = useWorkspaceContentStore((state) =>
    activeTabId ? state.statusBySession[activeTabId]?.isGitRepo : undefined,
  )

  useEffect(() => {
    if (activeTabId && !isMemberSession) {
      connectToSession(activeTabId)
      void fetchTeamForSession(activeTabId)
    }
  }, [activeTabId, connectToSession, fetchTeamForSession, isMemberSession])

  useEffect(() => {
    if (!activeTabId || !isSessionTabState(activeTabId, activeTabType)) return
    void useWorkspaceContentStore.getState().loadStatus(activeTabId)
  }, [activeTabId, activeTabType])

  // Subscribed once for the app, not per task: the owner of each event is
  // resolved from the page id, so a background task's pages keep reporting.
  useWorkspaceBrowserEventBridge(!isMobileLayout)
  useWorkspaceFocusReturn(workspaceEnabled ? activeTabId : null)
  useWorkspaceShortcuts({
    sessionId: activeTabId,
    cwd: getSessionTerminalCwd(session) ?? '',
    enabled: workspaceEnabled,
  })

  useEffect(() => {
    if (!activeTabId || !isSessionTabState(activeTabId, activeTabType)) return
    void useWorkspaceContentStore.getState().loadStatus(activeTabId)
  }, [activeTabId, activeTabType])

  useWorkspaceFocusReturn(active && workspaceEnabled ? activeTabId : null)
  useWorkspaceShortcuts({
    sessionId: activeTabId,
    cwd: getSessionTerminalCwd(session) ?? '',
    enabled: active && workspaceEnabled,
  })

  useEffect(() => {
    if (!activeTabId) return

    const shouldPollTasks = !isMemberSession && (
      chatState !== 'idle' ||
      (trackedTaskSessionId === activeTabId && hasIncompleteTasks)
    )

    if (!shouldPollTasks) return

    void fetchSessionTasks(activeTabId)

    const timer = setInterval(() => {
      if (typeof document !== 'undefined' && document.visibilityState === 'hidden') return
      void fetchSessionTasks(activeTabId)
    }, TASK_POLL_INTERVAL_MS)

    return () => clearInterval(timer)
  }, [
    activeTabId,
    chatState,
    fetchSessionTasks,
    hasIncompleteTasks,
    isMemberSession,
    trackedTaskSessionId,
  ])

  const t = useTranslation()
  const messages = sessionState?.messages ?? EMPTY_MESSAGES
  const streamingText = sessionState?.streamingText ?? ''
  const isPreparingTurn = Boolean(sessionState?.isPreparingTurn)
  const backgroundTasks = useMemo(
    () => Object.values(sessionState?.backgroundAgentTasks ?? {}),
    [sessionState?.backgroundAgentTasks],
  )
  const dismissedBackgroundTaskKeys = useMemo(
    () => new Set(dismissedBackgroundTaskKeyList),
    [dismissedBackgroundTaskKeyList],
  )
  const legacyDismissedBackgroundTaskKeys = activeTabId
    ? dismissedBackgroundTaskKeysBySession[activeTabId] ?? new Set<string>()
    : new Set<string>()
  const agentTaskNotifications = sessionState?.agentTaskNotifications ?? EMPTY_AGENT_TASK_NOTIFICATIONS
  // Subscribe to the stable `runs` record and derive the per-session list here:
  // a selector that filtered would allocate a new array on every store read,
  // which zustand compares by identity and would re-render forever.
  const allWorkflowRuns = useWorkflowStore((state) => state.runs)
  const workflowRuns = useMemo(
    () => (activeTabId ? runsForSession({ runs: allWorkflowRuns }, activeTabId) : []),
    [allWorkflowRuns, activeTabId],
  )
  const activeGoal = sessionState?.activeGoal ?? null
  const isEmpty =
    messages.length === 0 &&
    !streamingText &&
    !isPreparingTurn &&
    (session?.messageCount ?? 0) === 0
  const compactEmptyHero = isEmpty && showTerminalPanel
  // The project the blank session will work in, by the name the sidebar shows.
  const emptyHeroProject = isEmpty && session && (session.projectRoot || session.workDir)
    ? getSessionWorkspaceLabel(session, resolveProjectDisplayName) || null
    : null
  const isHistoryLoading =
    (session?.messageCount ?? 0) > 0 &&
    messages.length === 0 &&
    sessionState?.historyStatus === 'loading'
  const historyError =
    (session?.messageCount ?? 0) > 0 &&
    messages.length === 0 &&
    sessionState?.historyStatus === 'error'
      ? sessionState.historyError || t('session.historyLoadFailed')
      : null
  const visibleMessageCount = messages.length > 0 ? messages.length : session?.messageCount ?? 0
  const headerTitle = session?.title || activeTabTitle || t('session.untitled')
  const worktree = currentGitInfo?.worktree?.enabled ? currentGitInfo.worktree : null
  const worktreePath = worktree?.path || worktree?.plannedPath || null
  const worktreeName = getWorktreeDisplayName(worktree?.slug, worktreePath)

  const isActive = isPreparingTurn || chatState !== 'idle' ||
    (trackedTaskSessionId === activeTabId && hasRunningTasks) ||
    hasRunningBackgroundTasks
  // Header "session active" badge: chat + background tasks, but not CLI tasks in isolation
  const isChatActive = isPreparingTurn || chatState !== 'idle' || hasRunningBackgroundTasks
  const totalTokens = getTokenUsageTotal(tokenUsage)
  const cacheReadTokens = tokenUsage.cache_read_tokens ?? 0
  const cacheCreationTokens = tokenUsage.cache_creation_tokens ?? 0
  const cachedTokens = cacheReadTokens + cacheCreationTokens
  useEffect(() => {
    if (!showUnifiedActivity || !activeTabId) return
    pruneActivityBackgroundTaskKeys(
      activeTabId,
      backgroundTasks.map((task) => createBackgroundTaskDismissKey(task)),
    )
  }, [activeTabId, backgroundTasks, pruneActivityBackgroundTaskKeys, showUnifiedActivity])

  useSessionDelegationSync(active ? activeTabId : null)
  const delegatedSessions = useSessionDelegationStore((state) =>
    activeTabId ? state.bySession[activeTabId]?.rows ?? EMPTY_DELEGATED_SESSION_ROWS : EMPTY_DELEGATED_SESSION_ROWS)
  const delegationAccessories = useMemo(() => activeTabId
    ? {
        sessions: {
          // On a phone the activity sheet sits above dialogs: put it away
          // first, or the model dialog opens underneath it.
          action: <DelegatedSessionsManageButton sessionId={activeTabId} onOpen={isMobileLayout ? () => closeActivityPanel(activeTabId) : undefined} />,
          footer: <>
            <DelegationSyncNotice sessionId={activeTabId} />
            <DelegationChangeStatusList sessionId={activeTabId} />
          </>,
        },
      }
    : undefined, [activeTabId, closeActivityPanel, isMobileLayout])
  const handleOpenDelegatedSession = useCallback((sessionId: string, title: string) => {
    openSessionSource(sessionId, title)
  }, [])

  const activityModel = useMemo(() => {
    if (!showUnifiedActivity || !activeTabId) return null
    const includeCliTasks = trackedTaskSessionId === activeTabId
    const teamTaskWindows = teamTaskWindowsForSnapshot(agentTeamsSnapshot, activeTeamStartedAt)

    return getMainSessionActivityModel({
      sessionId: activeTabId,
      messages,
      // cliTaskStore is explicitly loaded from the session-id list, so these
      // remain the lead's own tasks. AgentTeam's shared DAG, roster and launch
      // rows live in its strip/workbench, while member-internal activity stays
      // isolated by run ownership.
      tasks: includeCliTasks ? cliTasks : [],
      teamTaskWindows,
      completedAndDismissed: includeCliTasks ? cliTasksCompletedAndDismissed : false,
      isForegroundTurnActive: chatState !== 'idle',
      backgroundTasks,
      dismissedBackgroundTaskKeys,
      agentNotifications: Object.values(agentTaskNotifications),
      workflowRuns,
      delegatedSessions,
    })
  }, [
    activeTabId,
    activeTeamStartedAt,
    agentTeamsSnapshot,
    agentTaskNotifications,
    backgroundTasks,
    chatState,
    cliTasks,
    cliTasksCompletedAndDismissed,
    delegatedSessions,
    dismissedBackgroundTaskKeys,
    isMemberSession,
    messages,
    showUnifiedActivity,
    trackedTaskSessionId,
    workflowRuns,
  ])
  const hasVisibleActivity = activityModel ? hasVisibleSessionActivity(activityModel) : false
  const activityBadgeCount = activityModel?.badgeCount ?? 0

  // The phone's top bar lives outside this page; it draws the activity pill
  // from what is published here.
  useEffect(() => {
    if (!isMobileLayout || !active || !activeTabId) return
    useActivityPanelStore.getState().setMobileSummary(activeTabId, { visible: hasVisibleActivity, count: activityBadgeCount })
  }, [active, activeTabId, activityBadgeCount, hasVisibleActivity, isMobileLayout])
  useEffect(() => {
    if (!activeTabId || !isActivityPanelOpen || hasVisibleActivity) return
    // Activity rows derive from volatile caches that are briefly empty during
    // history loads, cli-task refetches and reconnect reloads. Closing the
    // panel on the first empty beat loses the user's explicit open choice,
    // so only close once the empty state survives a full history-ready grace period.
    if (sessionState?.historyStatus === 'loading') return
    const timer = setTimeout(() => {
      const current = useChatStore.getState().sessions[activeTabId]
      if (current?.historyStatus === 'loading') return
      closeActivityPanel(activeTabId)
    }, ACTIVITY_AUTOCLOSE_GRACE_MS)
    return () => clearTimeout(timer)
  }, [activeTabId, closeActivityPanel, hasVisibleActivity, isActivityPanelOpen, sessionState?.historyStatus])

  // When workspace opens, close the activity panel so the store reflects the
  // correct state. Track whether it was open so we can restore it on close.
  const activityOpenBeforeWorkbenchRef = useRef<boolean>(false)
  useEffect(() => {
    if (!activeTabId) return
    if (showWorkbench) {
      activityOpenBeforeWorkbenchRef.current = isActivityPanelOpen
      if (isActivityPanelOpen) closeActivityPanel(activeTabId)
    } else if (!showWorkbench && activityOpenBeforeWorkbenchRef.current) {
      activityOpenBeforeWorkbenchRef.current = false
      openActivityPanel(activeTabId)
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [showWorkbench, activeTabId])

  const handleOpenSubagentRun = useCallback((payload: OpenSubagentPayload) => {
    if (
      payload.teamName &&
      payload.teamMemberName &&
      payload.teamStartedAt !== undefined
    ) {
      void useTeamStore.getState().openMemberFromActivity(
        payload.sessionId,
        payload.teamName,
        payload.teamMemberName,
        payload.teamStartedAt,
      )
      return
    }

    const targetSessionId = useTabStore.getState().openSubagentTab(
      payload.sessionId,
      payload.toolUseId,
      payload.title,
      payload.taskId,
    )
    useActivityPanelStore.getState().open(targetSessionId)
  }, [])
  const handleOpenTeamMember = useCallback((member: TeamMember) => {
    useTeamStore.getState().openMemberSession(member)
  }, [])
  const handleClearActivityBackgroundTasks = useCallback((taskKeys: string[]) => {
    if (!activeTabId || taskKeys.length === 0) return
    dismissActivityBackgroundTaskKeys(activeTabId, taskKeys)
  }, [activeTabId, dismissActivityBackgroundTaskKeys])
  const handleStopActivityBackgroundTask = useCallback((taskId: string) => {
    if (!activeTabId) return
    stopBackgroundTask(activeTabId, taskId)
  }, [activeTabId, stopBackgroundTask])
  const handleOpenBackgroundTaskOutput = useCallback((row: ActivityRow) => {
    if (!activeTabId || !row.taskId) return
    workspaceOpen.backgroundTask(activeTabId, row.taskId, {
      title: row.label,
      toolUseId: row.toolUseId,
    })
  }, [activeTabId])

  const lastUpdated = useMemo(() => {
    if (!session?.modifiedAt) return ''
    const diff = Date.now() - new Date(session.modifiedAt).getTime()
    if (diff < 60000) return t('session.timeJustNow')
    if (diff < 3600000) return t('session.timeMinutes', { n: Math.floor(diff / 60000) })
    if (diff < 86400000) return t('session.timeHours', { n: Math.floor(diff / 3600000) })
    return t('session.timeDays', { n: Math.floor(diff / 86400000) })
  }, [session?.modifiedAt, t])

  useEffect(() => {
    if (!activeTabId || showUnifiedActivity || legacyDismissedBackgroundTaskKeys.size === 0) return
    const currentTaskKeys = new Set(backgroundTasks.map(createBackgroundTaskDismissKey))
    const nextDismissed = new Set([...legacyDismissedBackgroundTaskKeys].filter((taskKey) => currentTaskKeys.has(taskKey)))
    if (nextDismissed.size === legacyDismissedBackgroundTaskKeys.size) return

    setDismissedBackgroundTaskKeysBySession((current) => {
      const next = { ...current }
      if (nextDismissed.size === 0) {
        delete next[activeTabId]
      } else {
        next[activeTabId] = nextDismissed
      }
      return next
    })
  }, [activeTabId, backgroundTasks, legacyDismissedBackgroundTaskKeys, showUnifiedActivity])

  if (!activeTabId) return null

  // The activity rail is an absolutely positioned overlay, so it no longer
  // squeezes the column by itself — the column yields with padding instead.
  const showActivityRail = showUnifiedActivity && Boolean(activityModel) &&
    hasVisibleActivity &&
    !showRightPanel &&
    !isMobileLayout &&
    isSessionTabState(activeTabId, activeTabType)
  const isActivityRailOpen = showActivityRail && isActivityPanelOpen
  // Suggestions and recent sessions need the open column under a hero
  // composer; squeezed by a side panel, the terminal or a phone, they go.
  const showNewSessionStarter = isEmpty && !showRightPanel && !compactEmptyHero && !isMobileLayout
  // Where the session runs, first: the project by the name the sidebar shows,
  // then the branch git reports for it (「素」 su-01: folder · branch · …).
  const headerProjectRoot = session ? getSessionProjectKey(session) : null
  const headerProjectAlias = headerProjectRoot ? resolveProjectDisplayName(headerProjectRoot) : null
  const headerProjectLabel = session && (session.projectRoot || session.workDir)
    ? getSessionWorkspaceLabel(session, resolveProjectDisplayName)
    : null
  const headerBranch = currentGitInfo?.branch || null
  const headerMetadataCandidates: Array<SessionHeaderMetaItem | null> = [
    headerProjectLabel
      ? {
          key: 'project',
          content: (
            <span
              data-testid="session-header-project"
              className="flex max-w-[160px] shrink-0 items-center gap-1"
              title={session?.workDir ?? undefined}
            >
              <Folder size={12} strokeWidth={1.75} className="shrink-0" aria-hidden="true" />
              <span className="min-w-0 truncate">{headerProjectLabel}</span>
            </span>
          ),
        }
      : null,
    headerBranch
      ? {
          key: 'branch',
          content: (
            <span
              data-testid="session-header-branch"
              className="flex min-w-0 max-w-[260px] shrink items-center gap-1"
              title={headerBranch}
            >
              <GitBranch size={12} strokeWidth={1.75} className="shrink-0" aria-hidden="true" />
              <span className="min-w-0 truncate">{headerBranch}</span>
            </span>
          ),
        }
      : null,
    // Fork: the active dot also tracks background work and turn preparation,
    // not just a live model stream.
    isChatActive
      ? {
          key: 'active',
          content: (
            <span className="flex shrink-0 items-center gap-1.5 text-[var(--color-text-secondary)]">
              <span className="h-1.5 w-1.5 rounded-full bg-[var(--color-info)] animate-pulse-dot" />
              {t('session.active')}
            </span>
          ),
        }
      : null,
    worktreeName
      ? {
          key: 'worktree',
          content: (
            <Tooltip
              placement="bottom-start"
              content={
                <WorktreeDetails
                  name={worktreeName}
                  path={worktreePath}
                  projectRoot={headerProjectAlias ? headerProjectRoot : null}
                />
              }
            >
              <span
                data-testid="session-worktree-indicator"
                tabIndex={0}
                className="flex min-w-0 max-w-[260px] shrink cursor-help items-center gap-1 rounded-[var(--radius-xs)] text-[var(--color-text-secondary)] outline-none focus-visible:ring-1 focus-visible:ring-inset focus-visible:ring-[var(--color-border-focus)]"
              >
                <GitFork size={12} strokeWidth={1.75} className="shrink-0 text-[var(--color-text-tertiary)]" aria-hidden="true" />
                <span className="shrink-0 capitalize">{t('sidebar.worktree')}:</span>
                <span className="min-w-0 truncate font-medium">{worktreeName}</span>
              </span>
            </Tooltip>
          ),
        }
      : null,
    totalTokens > 0
      ? {
          key: 'tokens',
          content: (
            <span
              className="shrink-0"
              title={t('session.apiTokenBreakdown', {
                total: totalTokens.toLocaleString(),
                input: tokenUsage.input_tokens.toLocaleString(),
                output: tokenUsage.output_tokens.toLocaleString(),
                cacheRead: cacheReadTokens.toLocaleString(),
                cacheWrite: cacheCreationTokens.toLocaleString(),
              })}
            >
              {t(cachedTokens > 0 ? 'session.apiTokensWithCache' : 'session.apiTokens', {
                count: formatTokenCount(totalTokens),
              })}
            </span>
          ),
        }
      : null,
    lastUpdated
      ? {
          key: 'updated',
          content: <span className="truncate">{t('session.lastUpdated', { time: lastUpdated })}</span>,
        }
      : null,
    !showRightPanel && visibleMessageCount > 0
      ? {
          key: 'messages',
          content: <span className="shrink-0">{t(sessionState?.historyWindowed ? 'session.loadedMessages' : 'session.messages', { count: visibleMessageCount })}</span>,
        }
      : null,
  ]
  const headerMetadata = headerMetadataCandidates.filter(
    (item): item is SessionHeaderMetaItem => item !== null,
  )

  return (
    <SessionChatSurface
      surfaceKind="main"
      isMobileLayout={isMobileLayout}
      compact={showRightPanel}
      activityRailOpen={isActivityRailOpen}
      contentRowTestId="active-session-content-row"
      chatColumnTestId="active-session-chat-column"
      activityRail={activityModel && showActivityRail ? (
        <SessionActivityPanel
          model={activityModel}
          open={isActivityPanelOpen}
          onClose={() => closeActivityPanel(activeTabId)}
          onOpenSubagent={handleOpenSubagentRun}
          onOpenBackgroundTaskOutput={handleOpenBackgroundTaskOutput}
          onClearFinishedBackgroundTasks={handleClearActivityBackgroundTasks}
          onOpenMember={handleOpenTeamMember}
          onStopBackgroundTask={handleStopActivityBackgroundTask}
          onOpenDelegatedSession={handleOpenDelegatedSession}
          sectionAccessories={delegationAccessories}
          stoppingBackgroundTaskIds={stoppingBackgroundTaskIds}
          placement="rail"
        />
      ) : null}
      chatColumnHidden={isWorkspaceFull}
      sidePanelSide={workspacePanelSide}
      sidePanel={<>
        {showWorkbench ? (
        <>
          {isWorkspaceFull ? null : <WorkspaceResizeHandle key={activeTabId} panelRef={workbenchPanelRef} active={active} side={workspacePanelSide} />}
          <aside
            ref={workbenchPanelRef}
            data-testid="workbench-panel"
            data-workspace-layout={isWorkspaceFull ? 'full' : workspaceLayout}
            data-workspace-side={workspacePanelSide}
            className={`flex h-full flex-col bg-[var(--color-surface)] ${isWorkspaceFull ? 'min-w-0' : WORKSPACE_SPLIT_PANEL_BOUNDS}`}
            style={isWorkspaceFull
              ? { flex: '1 1 auto' }
              : { width: rightPanelWidth, flex: '0 0 auto' }}
          >
            {isMobileLayout && showWorkbench && <div className="flex shrink-0 items-center border-b border-[var(--color-border)] px-2 py-1">
              <IconButton icon={<ArrowLeft size={18} strokeWidth={1.75} aria-hidden="true" />} label={t('tabs.hideWorkspace')} size="2xl"
                onClick={() => useWorkspaceStore.getState().setLayout(activeTabId, 'hidden')} />
              <span className="text-[13px] text-[var(--color-text-secondary)]">{t('sideChat.title')}</span>
            </div>}
            {/*
              ContentRouter keeps this page mounted under settings/market with
              only opacity-0. A native browser page ignores CSS, so the dock
              must be told it is off screen or it stays attached over them.
            */}
            <WorkspaceSurface
              sessionId={activeTabId}
              dock="side"
              cwd={getSessionTerminalCwd(session) ?? ''}
              reviewUnavailableReason={workspaceIsGitRepo === false ? t('workspace.launcher.reviewNeedsGit') : null}
              sideChatAvailable={!isEmpty && !isLean}
              visible={active}
            />
          </aside>
        </>
      ) : null}</>}
      overlay={(
        <>
          {!isMemberSession && pendingProviderTransition ? (
            <Modal
              open
              onClose={() => useChatStore.getState().cancelProviderTransition(activeTabId)}
              title={t('chat.providerTransitionTitle')}
              footer={(
                <>
                  <button
                    type="button"
                    onClick={() => useChatStore.getState().cancelProviderTransition(activeTabId)}
                    className="rounded-lg px-4 py-2 text-sm font-medium text-[var(--color-text-secondary)] hover:bg-[var(--color-surface-hover)]"
                  >
                    {t('chat.providerTransitionCancel')}
                  </button>
                  <button
                    type="button"
                    onClick={() => void useChatStore.getState().confirmProviderTransition(activeTabId)}
                    className="rounded-lg bg-[var(--color-brand)] px-4 py-2 text-sm font-semibold text-white"
                  >
                    {t('chat.providerTransitionConfirm')}
                  </button>
                </>
              )}
            >
              <p className="text-sm text-[var(--color-text-secondary)]">
                {t('chat.providerTransitionBody', { count: pendingProviderTransition.messageCount })}
              </p>
            </Modal>
          ) : null}
          {!isMemberSession && runtimeConfigError ? (
            <div
              role="alert"
              className="absolute bottom-20 left-1/2 z-40 max-w-[min(520px,calc(100vw-32px))] -translate-x-1/2 rounded-lg border border-[var(--color-error)]/30 bg-[var(--color-surface-container-lowest)] px-4 py-3 text-sm text-[var(--color-error)] shadow-lg"
            >
              {runtimeConfigError.message}
            </div>
          ) : null}
        </>
      )}
    >
      {isMemberSession && (
        <div className="shrink-0 border-b border-[var(--color-border)] bg-[var(--color-surface-container)]">
          <div className="mx-auto flex max-w-[var(--chat-content-max-width)] items-center justify-between gap-4 px-6 py-2">
            <div className="min-w-0">
              <div className="flex items-center gap-3">
                {memberInfo?.status === 'running' && (
                  <span className="flex h-2 w-2 rounded-full bg-[var(--color-warning)] animate-pulse-dot" />
                )}
                {memberInfo?.status === 'completed' && (
                  <span className="material-symbols-outlined text-[14px] text-[var(--color-success)]" style={{ fontVariationSettings: "'FILL' 1" }}>check_circle</span>
                )}
                <span className="material-symbols-outlined text-[14px] text-[var(--color-text-tertiary)]">smart_toy</span>
                <span className="text-sm font-semibold text-[var(--color-text-primary)]">
                  {memberInfo?.role}
                </span>
                {activeTeam && (
                  <span className="text-[10px] text-[var(--color-text-tertiary)]">
                    @ {activeTeam.name}
                  </span>
                )}
              </div>
              <p className="mt-1 text-[11px] text-[var(--color-text-tertiary)]">
                {t('teams.memberSessionHint')}
              </p>
            </div>
            <Button
              variant="ghost"
              size="sm"
              className="shrink-0"
              onClick={() => {
                if (activeTeam?.leadSessionId) {
                  useTabStore.getState().openTab(
                    activeTeam.leadSessionId,
                    t('teams.leader'),
                    'session',
                  )
                }
              }}
              disabled={!activeTeam?.leadSessionId}
              icon={<span className="material-symbols-outlined text-[14px]">arrow_back</span>}
            >
              {t('teams.backToLeader')}
            </Button>
          </div>
        </div>
      )}

          {/*
            Mobile has no session header, so workspace warnings and the
            side-chat entry live here. A blank session has nothing to warn about
            or fork, so it gets neither.
          */}
          {isMobileLayout && !isEmpty && (
            (session && getSessionWorkspaceState(session) !== 'available') || !isLean
          ) && (
            <div
              data-testid="mobile-session-subbar"
              className={`flex shrink-0 items-center gap-2 px-3 py-1.5 ${
                session && getSessionWorkspaceState(session) !== 'available'
                  ? 'justify-between border-b border-[var(--color-border)]'
                  : 'justify-end'
              }`}
            >
              {session && getSessionWorkspaceState(session) !== 'available' && (
                <div
                  data-testid="mobile-workspace-unavailable-banner"
                  role="status"
                  className={`inline-flex min-w-0 flex-1 items-center gap-2 rounded-[var(--radius-control)] px-3 py-1.5 text-[12px] ${
                    getSessionWorkspaceState(session) === 'worktree_removed'
                      ? 'bg-[var(--color-surface-container)] text-[var(--color-text-secondary)]'
                      : 'bg-[var(--color-error-container)] text-[var(--color-on-error-container)]'
                  }`}
                >
                  {getSessionWorkspaceState(session) === 'worktree_removed'
                    ? <History size={14} strokeWidth={1.75} className="shrink-0" aria-hidden="true" />
                    : <TriangleAlert size={14} strokeWidth={1.75} className="shrink-0" aria-hidden="true" />}
                  <span className="truncate">
                    {getSessionWorkspaceState(session) === 'worktree_removed'
                      ? t('session.worktreeRemoved', { dir: session.projectRoot || '' })
                      : t('session.workspaceUnavailable', { dir: session.workDir || 'directory no longer exists' })}
                  </span>
                </div>
              )}
              {!isLean && (
                <IconButton
                  icon={<MessageCircleQuestion size={20} strokeWidth={1.75} aria-hidden="true" />}
                  label={t('sideChat.title')}
                  size="2xl"
                  tone="secondary"
                  className="shrink-0 rounded-[var(--radius-control)]! v6c-pressable"
                  pressed={sideChatOpen}
                  onClick={() => void openSideChat(activeTabId)}
                />
              )}
            </div>
          )}
          {isEmpty ? (
            // The new-session page (「素」, su-12): mark, question, one line of
            // context, then the composer and the starter row below it. The hero
            // bottom-aligns and the starter top-aligns, so the composer between
            // them lands just above the middle of the column — without moving
            // it out of its slot, where a remount would drop the draft.
            <div
              data-testid="empty-session-hero"
              className={[
                // Bottom-aligned via the first child's `mt-auto`, not
                // `justify-end`: with the welcome cards the content can outgrow
                // this pane on a short window, and `justify-end` + a clip hides
                // the seal and title above the scroll origin. Scrolling keeps
                // every row reachable.
                'flex min-h-0 flex-1 flex-col items-center overflow-y-auto px-8',
                compactEmptyHero ? 'pb-6 pt-6' : 'pb-7 pt-8',
              ].join(' ')}
            >
              <div className="mt-auto flex max-w-[600px] flex-col items-center gap-2.5 text-center">
                <BrandSeal size={compactEmptyHero ? 'md' : 'lg'} />
                <h1
                  className={`mt-2 font-semibold leading-[1.3] tracking-tight text-[var(--color-text-primary)] ${compactEmptyHero ? 'text-[22px]' : 'text-[26px]'}`}
                >
                  {emptyHeroProject
                    ? t('empty.heroTitle', { project: emptyHeroProject })
                    : t('empty.heroTitleNoProject')}
                </h1>
                <p className="text-[14px] leading-6 text-[var(--color-text-tertiary)]">
                  {t(isAntigravity ? 'empty.heroSubtitleAntigravity' : 'empty.heroSubtitle')}
                </p>
              </div>
              {!isMemberSession && !isMobileLayout && activeTabId && session?.workDir && (
                <RecentActivityCard
                  workDir={session.workDir}
                  excludeSessionId={activeTabId}
                  hideContinueSessionButton
                  onContinueSession={(sessionId) => {
                    useTabStore.getState().openTab(sessionId, 'New Session')
                    connectToSession(sessionId)
                  }}
                  onAutoHandoff={async (previousSessionId, previousSessionTitle, fallbackText, setStage, options) => {
                    // 1. Resolve summary (cached → generated → null). Any
                    //    failure degrades silently to the zero-token
                    //    textarea-prefill path.
                    setStage('reading-cache')
                    let summary = null
                    try {
                      const cached = await projectsApi.getSessionSummary(previousSessionId)
                      summary = cached.summary
                    } catch {
                      // GET error → fall through to generation path below.
                    }
                    if (!summary) {
                      setStage('generating-summary')
                      try {
                        const fresh = await projectsApi.generateSessionSummary(previousSessionId)
                        summary = fresh.summary
                      } catch {
                        summary = null
                      }
                    }

                    if (!summary) {
                      // Zero-token fallback: write the static hand-off
                      // paragraph into the composer via the existing
                      // composer-prefill event.
                      const detail: ComposerPrefillDetail = {
                        sessionId: activeTabId,
                        text: fallbackText,
                      }
                      window.dispatchEvent(
                        new CustomEvent(COMPOSER_PREFILL_EVENT, { detail }),
                      )
                      return
                    }

                    setStage('starting-session')

                    // Stash hand-off info on the active session so the
                    // chat header can render a "↗ continued from..." chip.
                    useSessionRuntimeStore.getState().setHandoffInfo(activeTabId, {
                      previousSessionId,
                      previousSessionTitle,
                      approxTokens: Math.ceil(
                        (summary.main.length + summary.recent.length) / 4,
                      ),
                      generatedAt: summary.generatedAt,
                    })

                    // 2. Stage hand-off on the live session and auto-send a
                    //    short trigger message. Server reads cached summary
                    //    via WS message, restarts CLI with --append-system-
                    //    prompt, and the next user_message kicks off the AI
                    //    turn with full context already in system prompt.
                    wsManager.send(activeTabId, {
                      type: 'set_handoff_summary',
                      previousSessionId,
                      ...(options?.deep ? { deep: true } : {}),
                    })
                    useChatStore.getState().sendMessage(
                      activeTabId,
                      t('empty.recentActivity.continueTriggerMessage'),
                    )
                  }}
                />
              )}
              {!isMemberSession && !isMobileLayout && activeTabId && (
                <WelcomeTaskCards
                  workDir={session?.workDir || undefined}
                  excludeSessionId={activeTabId}
                  onApplyTask={(card: WelcomeTaskCard, promptText: string) => {
                    // Push the starter prompt into ChatInput's draft via a
                    // window event — ChatInput listens for this and sets its
                    // textarea state when the sessionId matches the active tab.
                    const detail: ComposerPrefillDetail = {
                      sessionId: activeTabId,
                      text: promptText,
                    }
                    window.dispatchEvent(new CustomEvent(COMPOSER_PREFILL_EVENT, { detail }))
                    if (card.orchestrate) {
                      // Session already exists here (we're in ActiveSession),
                      // so this immediately persists the preference and
                      // pushes the WS message if connected. Won't disable an
                      // existing toggle — non-orchestration cards leave it.
                      useChatStore.getState().setSessionCoordinatorMode(activeTabId, true)
                    }
                  }}
                />
              )}
            </div>
          ) : (
            <>
              {!isMobileLayout && (
                <SessionChatHeader
                  mobileLayout={isMobileLayout}
                  title={headerTitle}
                  compact={showRightPanel}
                  metadata={headerMetadata}
                  actions={<>
                    {activeTabId && <TrajectoryViewSwitch sessionId={activeTabId} />}
                    {!isLean && <IconButton icon={<MessageCircleQuestion size={16} strokeWidth={1.75} aria-hidden="true" />} label={t('sideChat.title')} size="sm"
                      pressed={sideChatOpen} onClick={() => void openSideChat(activeTabId)} />}
                  </>}
                >
                  {session && getSessionWorkspaceState(session) !== 'available' && (
                    <div className={`mt-2 inline-flex max-w-full items-center gap-2 rounded-[var(--radius-control)] px-3 py-1.5 text-[12px] ${
                      getSessionWorkspaceState(session) === 'worktree_removed'
                        ? 'bg-[var(--color-surface-container)] text-[var(--color-text-secondary)]'
                        : 'bg-[var(--color-error-container)] text-[var(--color-on-error-container)]'
                    }`}>
                      {getSessionWorkspaceState(session) === 'worktree_removed'
                        ? <History size={14} strokeWidth={1.75} className="shrink-0" aria-hidden="true" />
                        : <TriangleAlert size={14} strokeWidth={1.75} className="shrink-0" aria-hidden="true" />}
                      <span className="truncate">
                        {getSessionWorkspaceState(session) === 'worktree_removed'
                          ? t('session.worktreeRemoved', { dir: session.projectRoot || '' })
                          : t('session.workspaceUnavailable', { dir: session.workDir || 'directory no longer exists' })}
                      </span>
                    </div>
                  )}
                  <div className="mt-2 flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1 text-[11px] text-[var(--color-text-tertiary)]">
                    {handoffInfoForActive ? (
                      <span
                        data-testid="session-handoff-chip"
                        title={t('session.handoffChipTooltip', {
                          title: handoffInfoForActive.previousSessionTitle,
                          tokens: handoffInfoForActive.approxTokens,
                        })}
                        className="inline-flex shrink-0 items-center gap-0.5 cursor-help text-[var(--color-primary)]"
                      >
                        {t('session.handoffChip', { tokens: handoffInfoForActive.approxTokens })}
                      </span>
                    ) : null}
                    {coordinatorModeForActive ? (
                      <span
                        data-testid="session-coordinator-chip"
                        title={t('session.coordinatorChipTooltip')}
                        className="inline-flex shrink-0 items-center gap-1 cursor-help text-[var(--color-primary)]"
                      >
                        <span className="material-symbols-outlined text-[12px]" aria-hidden="true">hub</span>
                        {t('session.coordinatorChip')}
                      </span>
                    ) : null}
                    {soloPipelineModeForActive ? (
                      <span
                        data-testid="session-solo-chip"
                        title={t('session.soloPipelineChipTooltip')}
                        className="inline-flex shrink-0 items-center gap-1 cursor-help text-[var(--color-primary)]"
                      >
                        <span className="material-symbols-outlined text-[12px]" aria-hidden="true">linear_scale</span>
                        {t('session.soloPipelineChip')}
                      </span>
                    ) : null}
                    {rePipelineModeForActive ? (
                      <span
                        data-testid="session-re-chip"
                        title={t('session.rePipelineChipTooltip')}
                        className="inline-flex shrink-0 items-center gap-1 cursor-help text-[var(--color-primary)]"
                      >
                        <span className="material-symbols-outlined text-[12px]" aria-hidden="true">troubleshoot</span>
                        {t('session.rePipelineChip')}
                      </span>
                    ) : null}
                  </div>
                  <ActiveGoalStrip
                    goal={activeGoal}
                    isRunning={isActive}
                    compact={showRightPanel}
                  />
                  {agentTeamsSnapshot && !teamStripHidden && !endedBeforeAnyMemberJoined(agentTeamsSnapshot) ? (
                    <AgentTeamsStrip
                      snapshot={agentTeamsSnapshot}
                      compact={showRightPanel}
                      onHide={() => useTeamStore.getState().hideTeamStrip(
                        activeTabId,
                        agentTeamsSnapshot.team.incarnationId,
                      )}
                      phaseOverride={
                        !agentTeamsSnapshot.deletedAt && (
                          interruptedTeamName === agentTeamsSnapshot.team.name ||
                          (isAntigravitySwarmPaused(agentTeamsSnapshot) && (
                            getWorkbenchPhase(agentTeamsSnapshot) === 'running' ||
                            getWorkbenchPhase(agentTeamsSnapshot) === 'forming'
                          ))
                        )
                          ? 'interrupted'
                          : undefined
                      }
                      onOpen={() => useTabStore.getState().openTeamWorkbenchTab(
                        activeTabId,
                        agentTeamsSnapshot.team.name.startsWith('agy-swarm-') && agentTeamsSnapshot.team.description
                          ? agentTeamsSnapshot.team.description
                          : agentTeamsSnapshot.team.name,
                      )}
                    />
                  ) : agentTeamsSnapshot && teamStripHidden ? (
                    <button
                      type="button"
                      data-testid="agent-teams-strip-show"
                      onClick={() => useTeamStore.getState().showTeamStrip(
                        activeTabId,
                        agentTeamsSnapshot.team.incarnationId,
                      )}
                      title={t('agentTeams.strip.show')}
                      aria-label={t('agentTeams.strip.show')}
                      className={[
                        'mt-2 flex w-full max-w-full items-center gap-2 rounded-[var(--radius-sm)] border border-[var(--color-border)] bg-[var(--color-surface-container-lowest)] px-2.5 py-1.5 text-left text-[var(--color-text-tertiary)] transition-colors',
                        'hover:border-[var(--color-border-strong)] hover:bg-[var(--color-surface-hover)] hover:text-[var(--color-text-secondary)]',
                        'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--color-border-focus)]',
                        showRightPanel ? 'text-[11px]' : 'text-[12px]',
                      ].join(' ')}
                    >
                      <Eye size={showRightPanel ? 12 : 13} strokeWidth={2.25} aria-hidden="true" className="shrink-0" />
                      <span className="shrink-0 font-medium">{t('agentTeams.strip.show')}</span>
                    </button>
                  ) : null}
                  {soloPipelineModeForActive && activeTabId ? (
                    <SoloCouncilPanel
                      sessionId={activeTabId}
                      compact={showRightPanel}
                    />
                  ) : null}
                </SessionChatHeader>
              )}

              {/* The chat stays mounted under 轨迹 so its scroll position, measured heights and draft survive the switch. */}
              <div className={showTrajectory ? 'hidden' : 'contents'}>
                {isHistoryLoading ? (
                  <div className="flex flex-1 items-center justify-center p-8">
                    <LoadingState label={t('common.loading')} variant="inline" size="md" />
                  </div>
                ) : historyError ? (
                  <div role="alert" className="flex flex-1 items-center justify-center p-8 text-sm text-[var(--color-error)]">
                    {historyError}
                  </div>
                ) : (
                  <TrajectoryLinkContext.Provider value={isMobileLayout ? null : trajectoryLink}>
                    <MessageList sessionId={activeTabId ?? undefined} visible={active && !showTrajectory && !isWorkspaceFull}
                      compact={showRightPanel} mobileLayout={isMobileLayout} decisionsInComposer={isMobileLayout} />
                  </TrajectoryLinkContext.Provider>
                )}
              </div>
              {trajectoryOpened && activeTabId && !isMobileLayout ? (
                <div className={showTrajectory ? 'flex min-h-0 flex-1 flex-col' : 'hidden'} data-testid="session-trajectory-panel">
                  <Suspense fallback={<LoadingState label={t('common.loading')} variant="inline" size="md" className="flex-1" />}>
                    <TrajectoryView
                      sessionId={activeTabId}
                      visible={showTrajectory && active}
                      running={chatState !== 'idle'}
                      activityKey={sessionState?.messages.length ?? 0}
                    />
                  </Suspense>
                </div>
              ) : null}
            </>
          )}

          {showLegacyActivity && !isMemberSession && <SessionTaskBar />}
          {showLegacyActivity && !isMemberSession ? (
            <BackgroundTasksBar
              key={activeTabId}
              tasks={backgroundTasks}
              compact={showRightPanel}
              dismissedFinishedTaskKeys={legacyDismissedBackgroundTaskKeys}
              onClearFinished={(taskKeys) => {
                if (!activeTabId || taskKeys.length === 0) return
                setDismissedBackgroundTaskKeysBySession((current) => ({
                  ...current,
                  [activeTabId]: new Set([
                    ...(current[activeTabId] ?? EMPTY_DISMISSED_BACKGROUND_TASK_KEYS),
                    ...taskKeys,
                  ]),
                }))
              }}
              onStopTask={(taskId) => stopBackgroundTask(activeTabId, taskId)}
            />
          ) : null}

          {activityModel && hasVisibleActivity && isMobileLayout && isSessionTabState(activeTabId, activeTabType) ? (
            <SessionActivityPanel
              model={activityModel}
              open={isActivityPanelOpen}
              onClose={() => closeActivityPanel(activeTabId)}
              onOpenSubagent={handleOpenSubagentRun}
              onOpenBackgroundTaskOutput={(row) => {
                closeActivityPanel(activeTabId)
                handleOpenBackgroundTaskOutput(row)
              }}
              onClearFinishedBackgroundTasks={handleClearActivityBackgroundTasks}
              onOpenMember={handleOpenTeamMember}
              onStopBackgroundTask={handleStopActivityBackgroundTask}
              onOpenDelegatedSession={handleOpenDelegatedSession}
              sectionAccessories={delegationAccessories}
              stoppingBackgroundTaskIds={stoppingBackgroundTaskIds}
              placement="sheet"
            />
          ) : null}

          {showUnifiedActivity && activityModel && hasVisibleActivity && isMobileLayout && isSessionTabState(activeTabId, activeTabType) ? (
            <>
              <div className="absolute right-3 top-3 z-30">
                <SessionActivityButton sessionId={activeTabId} />
              </div>
              <SessionActivityPanel
                model={activityModel}
                open={isActivityPanelOpen}
                onClose={() => closeActivityPanel(activeTabId)}
                onOpenSubagent={handleOpenSubagentRun}
                onClearFinishedBackgroundTasks={handleClearActivityBackgroundTasks}
                onOpenMember={handleOpenTeamMember}
                onStopBackgroundTask={handleStopActivityBackgroundTask}
                onOpenDelegatedSession={handleOpenDelegatedSession}
                sectionAccessories={delegationAccessories}
                stoppingBackgroundTaskIds={stoppingBackgroundTaskIds}
                placement="overlay"
              />
            </>
          ) : null}

          {active && activeTabId && (
            <div
              data-testid="session-decision-dock"
              className={`${showTrajectory ? 'hidden' : ''} min-h-0 shrink-0 ${isMobileLayout ? 'px-3' : showRightPanel ? 'px-4' : 'px-6'}`}
            >
              <div className="mx-auto w-full min-w-0 max-w-[var(--chat-content-max-width)] max-h-[min(45dvh,440px)] space-y-2 overflow-y-auto overscroll-contain [scrollbar-width:none] [&::-webkit-scrollbar]:hidden">
                <AgentTeamsPlanCard key={activeTabId} sessionId={activeTabId} />
                <SessionDelegationReviewBar key={`delegation:${activeTabId}`} sessionId={activeTabId} />
              </div>
              <SessionDelegationDialog key={`delegation-dialog:${activeTabId}`} sessionId={activeTabId} />
            </div>
          )}

          {/*
            轨迹 is for reading: a reply sent from it would land in the hidden
            chat, and the card — centred under a two-pane ledger, with its fade
            over both panes' last rows — cost the ledger its bottom. Hidden, not
            unmounted, so the draft survives; Stop moves to the 轨迹 toolbar and
            a waiting card marks 对话.
          */}
          <div className={showTrajectory ? 'hidden' : 'contents'} data-testid="session-composer-slot">
            <ChatInput
              sessionId={activeTabId ?? undefined}
              visible={active && !showTrajectory}
              variant={isEmpty && !isMemberSession && !showRightPanel ? 'hero' : 'default'}
              compact={showRightPanel}
            />
          </div>

          {showNewSessionStarter && activeTabId ? (
            <div className="flex min-h-0 flex-[1.3] flex-col items-center overflow-y-auto px-8 pb-8 pt-1">
              <NewSessionStarter
                projectPath={session ? getSessionProjectKey(session) : null}
                projectLabel={emptyHeroProject}
                excludeSessionId={activeTabId}
                onSuggestion={(text) => useChatStore.getState().queueComposerInsertion(activeTabId, { text })}
              />
            </div>
          ) : null}

          {hasBottomTerminals && activeTabId ? (
            <div
              data-testid="session-terminal-panel"
              aria-label={t('workspace.bottomPanelLabel')}
              className={[
                'relative flex min-h-0 shrink-0 flex-col border-t border-[var(--color-border)] bg-[var(--color-surface-container-lowest)]',
                showTerminalPanel ? '' : 'hidden',
              ].join(' ')}
              style={{ height: showTerminalPanel ? terminalPanelHeight : 0 }}
            >
              {showTerminalPanel && <TerminalResizeHandle />}
              {/*
                Kept mounted while hidden. The PTY would survive an unmount
                anyway, but xterm re-measures on every re-attach, and a hidden
                host measures as zero — which is what made a reopened terminal
                come back with a one-column viewport.
              */}
              <WorkspaceSurface
                sessionId={activeTabId}
                dock="bottom"
                cwd={getSessionTerminalCwd(session) ?? ''}
                visible={showTerminalPanel}
              />
            </div>
          ) : null}
    </SessionChatSurface>
  )
}

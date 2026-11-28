import { useEffect, useMemo, useState } from 'react'
import {
  ChevronRight,
  CircleCheck,
  Code2,
  ListChecks,
  Puzzle,
  RefreshCw,
  RotateCw,
  Store,
  ToggleLeft,
  ToggleRight,
  TriangleAlert,
  type LucideIcon,
} from 'lucide-react'
import { usePluginStore, type PluginActionTarget } from '../../stores/pluginStore'
import { useSessionStore } from '../../stores/sessionStore'
import { pluginsApi } from '../../api/plugins'
import type { CatalogPlugin, KnownLanguageServerRow } from '../../types/plugin'
import { detectPlatform } from '../../lib/detectPlatform'
import { injectInstallScriptIntoNewTerminal } from '../../lib/terminalCommandInjection'
import { useTranslation } from '../../i18n'
import type { TranslationKey } from '../../i18n'
import { useUIStore } from '../../stores/uiStore'
import { cx } from '@/lib/cx'
import { Badge } from '@/components/ui/Badge'
import { Button } from '@/components/ui/Button'
import { Card } from '@/components/ui/Card'
import { Checkbox } from '@/components/ui/Checkbox'
import { ConfirmDialog } from '@/components/ui/ConfirmDialog'
import { ErrorState } from '@/components/ui/ErrorState'
import { LoadingState } from '@/components/ui/LoadingState'
import type { PluginSummary } from '../../types/plugin'

type PluginBucket = 'attention' | 'enabled' | 'disabled'
type BatchAction = 'enable' | 'disable'

// Localized labels for catalog descriptions and category badges. Keyed by
// the stable `id` and `category` from the server. Falls back to the English
// values from the catalog payload when an i18n key is absent.
const CATALOG_DESC_KEY: Record<string, TranslationKey> = {
  superpowers: 'settings.plugins.catalog.superpowers.desc',
  github: 'settings.plugins.catalog.github.desc',
  linear: 'settings.plugins.catalog.linear.desc',
  coderabbit: 'settings.plugins.catalog.coderabbit.desc',
  sentry: 'settings.plugins.catalog.sentry.desc',
  supabase: 'settings.plugins.catalog.supabase.desc',
  vercel: 'settings.plugins.catalog.vercel.desc',
  'netlify-skills': 'settings.plugins.catalog.netlify.desc',
  figma: 'settings.plugins.catalog.figma.desc',
  playwright: 'settings.plugins.catalog.playwright.desc',
  'chrome-devtools-mcp': 'settings.plugins.catalog.chromeDevtools.desc',
  stripe: 'settings.plugins.catalog.stripe.desc',
}

const CATEGORY_LABEL_KEY: Record<string, TranslationKey> = {
  official: 'settings.plugins.catalogCategory.official',
  devops: 'settings.plugins.catalogCategory.devops',
  codeReview: 'settings.plugins.catalogCategory.codeReview',
  observability: 'settings.plugins.catalogCategory.observability',
  database: 'settings.plugins.catalogCategory.database',
  frontend: 'settings.plugins.catalogCategory.frontend',
  payments: 'settings.plugins.catalogCategory.payments',
  productivity: 'settings.plugins.catalogCategory.productivity',
  browser: 'settings.plugins.catalogCategory.browser',
}

export function PluginList() {
  const {
    plugins,
    marketplaces,
    summary,
    lastReloadSummary,
    isLoading,
    isApplying,
    error,
    fetchPlugins,
    fetchPluginDetail,
    reloadPlugins,
    catalog,
    installingCatalogId,
    isAddingMarketplace,
    fetchCatalog,
    installCatalogPlugin,
    addMarketplaceFromInput,
    bulkEnablePlugins,
    bulkDisablePlugins,
  } = usePluginStore()
  const sessions = useSessionStore((s) => s.sessions)
  const activeSessionId = useSessionStore((s) => s.activeSessionId)
  const addToast = useUIStore((s) => s.addToast)
  const t = useTranslation()
  const [selectedPluginIds, setSelectedPluginIds] = useState<Set<string>>(() => new Set())
  const [confirmBatchAction, setConfirmBatchAction] = useState<BatchAction | null>(null)
  const activeSession = sessions.find((session) => session.id === activeSessionId)
  const currentWorkDir = activeSession?.workDir || undefined
  const [marketplaceInput, setMarketplaceInput] = useState('')

  useEffect(() => {
    void fetchPlugins(currentWorkDir)
  }, [fetchPlugins, currentWorkDir])

  useEffect(() => {
    void fetchCatalog()
  }, [fetchCatalog])

  const grouped = useMemo(() => {
    const buckets: Record<PluginBucket, PluginSummary[]> = {
      attention: [],
      enabled: [],
      disabled: [],
    }

    for (const plugin of plugins) {
      if (plugin.hasErrors) {
        buckets.attention.push(plugin)
      } else if (plugin.enabled) {
        buckets.enabled.push(plugin)
      } else {
        buckets.disabled.push(plugin)
      }
    }

    return buckets
  }, [plugins])

  const languageServerPlugins = useMemo(
    () => plugins.filter((plugin) => plugin.componentCounts.lspServers > 0),
    [plugins],
  )

  useEffect(() => {
    setSelectedPluginIds((current) => {
      const selectableIds = new Set(plugins.filter(canMutatePlugin).map((plugin) => plugin.id))
      const next = new Set([...current].filter((id) => selectableIds.has(id)))
      return next.size === current.size ? current : next
    })
  }, [plugins])

  const selectedPlugins = useMemo(
    () => plugins.filter((plugin) => selectedPluginIds.has(plugin.id) && canMutatePlugin(plugin)),
    [plugins, selectedPluginIds],
  )
  const enableCandidates = useMemo(
    () => selectedPlugins.filter((plugin) => !plugin.enabled),
    [selectedPlugins],
  )
  const disableCandidates = useMemo(
    () => selectedPlugins.filter((plugin) => plugin.enabled),
    [selectedPlugins],
  )
  const confirmBatchPlugins = confirmBatchAction === 'enable' ? enableCandidates : disableCandidates
  const confirmBatchNames = useMemo(
    () => formatPluginNames(confirmBatchPlugins),
    [confirmBatchPlugins],
  )

  const handleReload = async () => {
    try {
      const reloadSummary = await reloadPlugins(currentWorkDir, activeSessionId || undefined)
      addToast({
        type: reloadSummary.errors > 0 ? 'warning' : 'success',
        message: t('settings.plugins.reloadToast', {
          enabled: String(reloadSummary.enabled),
          skills: String(reloadSummary.skills),
          errors: String(reloadSummary.errors),
        }),
      })
    } catch (err) {
      addToast({
        type: 'error',
        message: err instanceof Error ? err.message : String(err),
      })
    }
  }

  const handleInstallCatalog = async (entry: CatalogPlugin) => {
    try {
      await installCatalogPlugin(
        entry.id,
        entry.marketplace,
        currentWorkDir,
        activeSessionId || undefined,
      )
      addToast({
        type: 'success',
        message: t('settings.plugins.recommended.installedToast', {
          name: entry.displayName,
        }),
      })
    } catch (err) {
      addToast({
        type: 'error',
        message: err instanceof Error ? err.message : String(err),
      })
    }
  }

  const handleAddMarketplace = async () => {
    const trimmed = marketplaceInput.trim()
    if (!trimmed) return
    try {
      const result = await addMarketplaceFromInput(
        trimmed,
        currentWorkDir,
        activeSessionId || undefined,
      )
      setMarketplaceInput('')
      addToast({
        type: 'success',
        message: t(
          result.alreadyMaterialized
            ? 'settings.plugins.urlInstall.alreadyToast'
            : 'settings.plugins.urlInstall.addedToast',
          { name: result.name },
        ),
      })
    } catch (err) {
      addToast({
        type: 'error',
        message: err instanceof Error ? err.message : String(err),
      })
    }
  }

  const togglePluginSelection = (pluginId: string, selected: boolean) => {
    setSelectedPluginIds((current) => {
      const next = new Set(current)
      if (selected) {
        next.add(pluginId)
      } else {
        next.delete(pluginId)
      }
      return next
    })
  }

  const clearSelection = () => {
    setSelectedPluginIds(new Set())
  }

  const toActionTargets = (items: PluginSummary[]): PluginActionTarget[] =>
    items.map((plugin) => ({ id: plugin.id, scope: plugin.scope }))

  const handleBatchConfirm = async () => {
    if (!confirmBatchAction) return

    const action = confirmBatchAction
    const targets = action === 'enable' ? enableCandidates : disableCandidates
    if (targets.length === 0) {
      setConfirmBatchAction(null)
      return
    }

    try {
      const changed = action === 'enable'
        ? await bulkEnablePlugins(toActionTargets(targets), currentWorkDir, activeSessionId || undefined)
        : await bulkDisablePlugins(toActionTargets(targets), currentWorkDir, activeSessionId || undefined)

      setSelectedPluginIds((current) => {
        const next = new Set(current)
        for (const plugin of targets) {
          next.delete(plugin.id)
        }
        return next
      })
      setConfirmBatchAction(null)
      addToast({
        type: 'success',
        message: t(action === 'enable' ? 'settings.plugins.bulkEnableToast' : 'settings.plugins.bulkDisableToast', {
          count: String(changed),
        }),
      })
    } catch (err) {
      setConfirmBatchAction(null)
      addToast({
        type: 'error',
        message: err instanceof Error ? err.message : String(err),
      })
    }
  }

  if (isLoading) {
    return <LoadingState label={t('common.loading')} labelHidden />
  }

  if (error) {
    // Was a bare red line of text with no role, so a screen reader only found
    // the failure by walking into it.
    return <ErrorState title={error} />
  }

  // An empty installed list is no longer an early return — the recommended
  // catalog and URL-install sections must stay reachable so a first-time user
  // with zero plugins can still install one. The notice renders inline where
  // the installed groups would be.
  const showInstalledEmptyState = plugins.length === 0

  return (
    <div className="flex min-w-0 flex-col gap-6">
      {/* The page head above already names this page, so the list opens on
          its numbers and the two runtime actions rather than a second title. */}
      <div className="flex flex-col gap-3">
        <div className="grid min-w-0 grid-cols-2 gap-3 md:grid-cols-4">
          <SummaryCard
            label={t('settings.plugins.summary.total')}
            value={String(summary?.total ?? plugins.length)}
            icon={Puzzle}
          />
          <SummaryCard
            label={t('settings.plugins.summary.enabled')}
            value={String(summary?.enabled ?? plugins.filter((plugin) => plugin.enabled).length)}
            icon={CircleCheck}
          />
          <SummaryCard
            label={t('settings.plugins.summary.attention')}
            value={String(grouped.attention.length)}
            icon={TriangleAlert}
          />
          <SummaryCard
            label={t('settings.plugins.summary.marketplaces')}
            value={String(summary?.marketplaceCount ?? marketplaces.length)}
            icon={Store}
          />
        </div>

        <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2">
          <p className="min-w-0 flex-1 text-xs text-[var(--color-text-tertiary)]">
            {lastReloadSummary && t('settings.plugins.lastReload', {
              enabled: String(lastReloadSummary.enabled),
              skills: String(lastReloadSummary.skills),
              errors: String(lastReloadSummary.errors),
            })}
          </p>
          <div className="flex flex-wrap gap-2">
            <Button
              variant="secondary"
              size="base"
              icon={<RefreshCw size={14} strokeWidth={1.75} aria-hidden="true" />}
              onClick={() => void fetchPlugins(currentWorkDir)}
            >
              {t('settings.plugins.refresh')}
            </Button>
            <Button
              size="base"
              icon={<RotateCw size={14} strokeWidth={1.75} aria-hidden="true" />}
              onClick={handleReload}
              loading={isApplying}
            >
              {t('settings.plugins.apply')}
            </Button>
          </div>
        </div>
      </div>

      {/* Batch selection: one quiet bar, filled only while something is picked. */}
      <div
        className={cx(
          'flex flex-col gap-2 rounded-[var(--radius-lg)] border border-[var(--color-border)] px-4 py-2.5 sm:flex-row sm:items-center sm:justify-between',
          selectedPlugins.length > 0 ? 'bg-[var(--color-surface-selected)]' : 'v6c-glass-card',
        )}
      >
        <div className="flex min-w-0 items-center gap-2 text-[13px] text-[var(--color-text-secondary)]">
          <ListChecks className="flex-shrink-0 text-[var(--color-text-tertiary)]" size={14} strokeWidth={1.75} aria-hidden="true" />
          <span className="font-medium text-[var(--color-text-primary)]">
            {t('settings.plugins.selectionCount', { count: String(selectedPlugins.length) })}
          </span>
          {selectedPlugins.length > 0 && (
            <Button variant="ghost" size="sm" onClick={clearSelection}>
              {t('settings.plugins.clearSelection')}
            </Button>
          )}
        </div>
        <div className="flex flex-wrap gap-2 sm:justify-end">
          <Button
            size="sm"
            icon={<ToggleRight size={14} strokeWidth={1.75} aria-hidden="true" />}
            disabled={enableCandidates.length === 0 || isApplying}
            onClick={() => setConfirmBatchAction('enable')}
          >
            {t('settings.plugins.enableSelected')}
          </Button>
          <Button
            variant="secondary"
            size="sm"
            icon={<ToggleLeft size={14} strokeWidth={1.75} aria-hidden="true" />}
            disabled={disableCandidates.length === 0 || isApplying}
            onClick={() => setConfirmBatchAction('disable')}
          >
            {t('settings.plugins.disableSelected')}
          </Button>
        </div>
      </div>

      {renderGroup('attention', grouped.attention, {
        fetchPluginDetail,
        cwd: currentWorkDir,
        t,
        selectedPluginIds,
        onToggleSelection: togglePluginSelection,
      })}
      {renderGroup('enabled', grouped.enabled, {
        fetchPluginDetail,
        cwd: currentWorkDir,
        t,
        selectedPluginIds,
        onToggleSelection: togglePluginSelection,
      })}
      {renderGroup('disabled', grouped.disabled, {
        fetchPluginDetail,
        cwd: currentWorkDir,
        t,
        selectedPluginIds,
        onToggleSelection: togglePluginSelection,
      })}

      <LanguageServersSection
        plugins={languageServerPlugins}
        fetchPluginDetail={fetchPluginDetail}
        cwd={currentWorkDir}
        t={t}
      />

      {showInstalledEmptyState && (
        <Card radius="lg" surface="lowest" padding="none" className="px-6 py-8 text-center">
          <Puzzle className="mx-auto mb-2 text-[var(--color-text-tertiary)]" size={28} strokeWidth={1.5} aria-hidden="true" />
          <p className="text-sm text-[var(--color-text-secondary)]">{t('settings.plugins.empty')}</p>
          <p className="mt-1 text-xs text-[var(--color-text-tertiary)]">{t('settings.plugins.emptyHintRecommended')}</p>
        </Card>
      )}

      <RecommendedSection
        catalog={catalog}
        installingId={installingCatalogId}
        onInstall={handleInstallCatalog}
        t={t}
      />

      <UrlInstallSection
        value={marketplaceInput}
        onChange={setMarketplaceInput}
        onSubmit={handleAddMarketplace}
        loading={isAddingMarketplace}
        t={t}
      />

      {marketplaces.length > 0 && (
        <section className="min-w-0">
          <GroupHeading title={t('settings.plugins.marketplacesTitle')} hint={t('settings.plugins.marketplacesHint')} />
          <Card radius="lg" surface="none" padding="none" className="v6c-glass-card divide-y divide-[var(--color-border)] overflow-hidden">
            {marketplaces.map((marketplace) => (
              <div key={marketplace.name} className="flex min-w-0 items-start gap-3 px-4 py-3">
                <span className="mt-0.5 flex h-7 w-7 flex-shrink-0 items-center justify-center rounded-[var(--radius-md)] bg-[var(--color-surface-container)] text-[var(--color-text-tertiary)]">
                  <Store size={14} strokeWidth={1.75} aria-hidden="true" />
                </span>
                <div className="min-w-0 flex-1">
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="text-[13px] font-medium text-[var(--color-text-primary)]">
                      {marketplace.name}
                    </span>
                    <Badge tone={marketplace.autoUpdate ? 'success' : 'neutral'} pill={false}>
                      {marketplace.autoUpdate
                        ? t('settings.plugins.marketplaceAutoUpdateOn')
                        : t('settings.plugins.marketplaceAutoUpdateOff')}
                    </Badge>
                  </div>
                  <div className="mt-0.5 break-words font-mono text-[11px] leading-5 text-[var(--color-text-secondary)]">
                    {marketplace.source}
                  </div>
                  <div className="mt-0.5 flex flex-wrap gap-x-1.5 gap-y-1 text-xs text-[var(--color-text-tertiary)]">
                    <span>{t('settings.plugins.marketplaceInstalledCount', { count: String(marketplace.installedCount) })}</span>
                    {marketplace.lastUpdated && (
                      <>
                        <span aria-hidden="true">·</span>
                        <span>{t('settings.plugins.marketplaceUpdatedAt', { value: new Date(marketplace.lastUpdated).toLocaleString() })}</span>
                      </>
                    )}
                  </div>
                </div>
              </div>
            ))}
          </Card>
        </section>
      )}

      <ConfirmDialog
        open={confirmBatchAction !== null}
        onClose={() => setConfirmBatchAction(null)}
        onConfirm={handleBatchConfirm}
        title={confirmBatchAction === 'enable'
          ? t('settings.plugins.bulkEnableTitle', { count: String(confirmBatchPlugins.length) })
          : t('settings.plugins.bulkDisableTitle', { count: String(confirmBatchPlugins.length) })}
        body={confirmBatchAction === 'enable'
          ? t('settings.plugins.bulkEnableBody', { names: confirmBatchNames })
          : t('settings.plugins.bulkDisableBody', { names: confirmBatchNames })}
        confirmLabel={confirmBatchAction === 'enable' ? t('settings.plugins.enable') : t('settings.plugins.disable')}
        cancelLabel={t('common.cancel')}
        confirmVariant={confirmBatchAction === 'disable' ? 'danger' : 'primary'}
        loading={isApplying}
      />
    </div>
  )
}

type RenderGroupOptions = {
  fetchPluginDetail: (id: string, cwd?: string) => Promise<void>
  cwd: string | undefined
  t: ReturnType<typeof useTranslation>
  selectedPluginIds: Set<string>
  onToggleSelection: (pluginId: string, selected: boolean) => void
}

/** 13 semibold secondary over the card it names, with an optional 12px hint. */
function GroupHeading({ title, hint, count }: { title: string; hint?: string; count?: number }) {
  return (
    <div className="mb-2 px-0.5">
      <div className="flex items-center gap-2">
        <h4 className="text-[13px] font-semibold text-[var(--color-text-secondary)]">{title}</h4>
        {count !== undefined && (
          <span className="font-mono text-[11px] tabular-nums text-[var(--color-text-tertiary)]">{count}</span>
        )}
      </div>
      {hint && <p className="mt-0.5 text-xs text-[var(--color-text-tertiary)]">{hint}</p>}
    </div>
  )
}

function renderGroup(
  bucket: PluginBucket,
  items: PluginSummary[],
  {
    fetchPluginDetail,
    cwd,
    t,
    selectedPluginIds,
    onToggleSelection,
  }: RenderGroupOptions,
) {
  if (items.length === 0) return null

  const titleKey =
    bucket === 'attention'
      ? 'settings.plugins.group.attention'
      : bucket === 'enabled'
        ? 'settings.plugins.group.enabled'
        : 'settings.plugins.group.disabled'

  return (
    <section key={bucket} className="min-w-0">
      <GroupHeading
        title={t(titleKey)}
        hint={t('settings.plugins.groupHint', { count: String(items.length) })}
        count={items.length}
      />
      <Card radius="lg" surface="none" padding="none" className="v6c-glass-card divide-y divide-[var(--color-border)] overflow-hidden">
        {items.map((plugin) => {
          const selected = selectedPluginIds.has(plugin.id)
          return (
            <div
              key={plugin.id}
              className={cx(
                'group flex items-start gap-3 px-4 py-3 transition-colors duration-150',
                selected ? 'bg-[var(--color-surface-selected)]' : 'hover:bg-[var(--color-surface-hover)]',
              )}
            >
              {canMutatePlugin(plugin) ? (
                <Checkbox
                  label={t('settings.plugins.selectPlugin', { name: plugin.name })}
                  labelHidden
                  checked={selected}
                  onChange={(event) => onToggleSelection(plugin.id, event.currentTarget.checked)}
                  containerClassName="mt-1 h-5 w-5 shrink-0"
                />
              ) : (
                <span className="mt-1 h-5 w-5 shrink-0" aria-hidden="true" />
              )}
              <button
                type="button"
                onClick={() => void fetchPluginDetail(plugin.id, cwd)}
                className="flex min-w-0 flex-1 items-start gap-3 rounded-[var(--radius-sm)] text-left focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--color-border-focus)] focus-visible:ring-offset-2 focus-visible:ring-offset-[var(--color-surface)]"
              >
                <span
                  className={cx(
                    'flex h-7 w-7 flex-shrink-0 items-center justify-center rounded-[var(--radius-md)]',
                    plugin.hasErrors
                      ? 'bg-[var(--color-error-container)] text-[var(--color-on-error-container)]'
                      : 'bg-[var(--color-surface-container)] text-[var(--color-text-tertiary)]',
                  )}
                >
                  {plugin.hasErrors
                    ? <TriangleAlert size={14} strokeWidth={1.75} aria-hidden="true" />
                    : <Puzzle size={14} strokeWidth={1.75} aria-hidden="true" />}
                </span>
                <div className="min-w-0 flex-1">
                  <div className="flex flex-wrap items-center gap-1.5">
                    <span className="break-all text-[13px] font-medium text-[var(--color-text-primary)]">
                      {plugin.name}
                    </span>
                    <StatusPill plugin={plugin} />
                    <ScopePill scope={plugin.scope} />
                    {plugin.version && <Badge pill={false} mono>v{plugin.version}</Badge>}
                  </div>
                  <p className="mt-0.5 break-words text-xs leading-5 text-[var(--color-text-secondary)]">
                    {plugin.description || t('settings.plugins.noDescription')}
                  </p>
                  <div className="mt-1 flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-[var(--color-text-tertiary)]">
                    <span>{plugin.marketplace}</span>
                    {plugin.componentCounts.skills > 0 && (
                      <span>{t('settings.plugins.capability.skills', { count: String(plugin.componentCounts.skills) })}</span>
                    )}
                    {plugin.componentCounts.agents > 0 && (
                      <span>{t('settings.plugins.capability.agents', { count: String(plugin.componentCounts.agents) })}</span>
                    )}
                    {plugin.componentCounts.mcpServers > 0 && (
                      <span>{t('settings.plugins.capability.mcpServers', { count: String(plugin.componentCounts.mcpServers) })}</span>
                    )}
                    {plugin.errors.length > 0 && (
                      <span className="text-[var(--color-error)]">
                        {t('settings.plugins.errorCount', { count: String(plugin.errors.length) })}
                      </span>
                    )}
                  </div>
                </div>
                <ChevronRight
                  className="mt-1.5 flex-shrink-0 text-[var(--color-text-tertiary)] opacity-60 transition-opacity group-hover:opacity-100"
                  size={14}
                  strokeWidth={1.75}
                  aria-hidden="true"
                />
              </button>
            </div>
          )
        })}
      </Card>
    </section>
  )
}

/**
 * Language services on the plugins page (fork feature, restored after the
 * upstream merge dropped it): the installed LSP-providing plugins, then the
 * known-server detection panel with one-click installs. Mounted once, after
 * the plugin groups — not per group.
 */
function LanguageServersSection({
  plugins,
  fetchPluginDetail,
  cwd,
  t,
}: {
  plugins: PluginSummary[]
  fetchPluginDetail: (id: string, cwd?: string) => Promise<void>
  cwd: string | undefined
  t: ReturnType<typeof useTranslation>
}) {
  return (
    <section className="min-w-0">
      <GroupHeading
        title={t('settings.plugins.languageServers.title')}
        hint={t('settings.plugins.languageServers.description')}
      />
      {plugins.length === 0 ? (
        <Card radius="lg" surface="lowest" padding="none" className="px-5 py-4">
          <p className="text-xs leading-5 text-[var(--color-text-tertiary)]">
            {t('settings.plugins.languageServers.empty')}
          </p>
        </Card>
      ) : (
        <Card radius="lg" surface="lowest" padding="none" className="divide-y divide-[var(--color-border)] overflow-hidden">
          {plugins.map((plugin) => (
            <button
              key={plugin.id}
              type="button"
              onClick={() => void fetchPluginDetail(plugin.id, cwd)}
              className="group flex w-full items-start gap-3 px-4 py-3 text-left transition-colors duration-150 hover:bg-[var(--color-surface-hover)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-[var(--color-border-focus)]"
            >
              <span className="mt-0.5 flex h-7 w-7 flex-shrink-0 items-center justify-center rounded-[var(--radius-md)] bg-[var(--color-surface-container)] text-[var(--color-text-tertiary)]">
                <Code2 size={14} strokeWidth={1.75} aria-hidden="true" />
              </span>
              <div className="min-w-0 flex-1">
                <div className="flex flex-wrap items-center gap-1.5">
                  <span className="break-all text-[13px] font-medium text-[var(--color-text-primary)]">
                    {plugin.name}
                  </span>
                  <Badge mono>
                    {t('settings.plugins.capability.lspServers', { count: String(plugin.componentCounts.lspServers) })}
                  </Badge>
                  <StatusPill plugin={plugin} />
                </div>
                <p className="mt-0.5 break-words text-xs leading-5 text-[var(--color-text-secondary)]">
                  {plugin.description || t('settings.plugins.noDescription')}
                </p>
                <p className="mt-1 break-all text-[11px] text-[var(--color-text-tertiary)]">
                  {plugin.id}
                </p>
              </div>
            </button>
          ))}
        </Card>
      )}
      <div className="mt-2 overflow-hidden rounded-[var(--radius-lg)] border border-[var(--color-border)] bg-[var(--color-surface-container-lowest)]">
        <KnownLanguageServersPanel t={t} />
      </div>
    </section>
  )
}

function canMutatePlugin(plugin: PluginSummary) {
  return plugin.scope !== 'managed' && plugin.scope !== 'builtin'
}

function formatPluginNames(plugins: PluginSummary[]) {
  return plugins.map((plugin) => plugin.name).join(', ')
}

/** Label above, figure below: the figure is what the eye lands on. */
function SummaryCard({
  label,
  value,
  icon: Icon,
}: {
  label: string
  value: string
  icon: LucideIcon
}) {
  return (
    <Card radius="lg" surface="none" padding="none" className="v6c-glass-card min-w-0 px-4 py-3">
      <div className="flex min-w-0 items-center gap-1.5 text-xs text-[var(--color-text-tertiary)]">
        <Icon className="flex-shrink-0" size={14} strokeWidth={1.75} aria-hidden="true" />
        <span className="min-w-0 truncate">{label}</span>
      </div>
      <div className="mt-1 truncate text-[22px] font-semibold leading-7 tabular-nums text-[var(--color-text-primary)]">
        {value}
      </div>
    </Card>
  )
}

function StatusPill({ plugin }: { plugin: PluginSummary }) {
  const t = useTranslation()

  if (plugin.hasErrors) {
    return <Badge tone="danger" pill={false}>{t('settings.plugins.status.attention')}</Badge>
  }

  return (
    <Badge tone={plugin.enabled ? 'success' : 'neutral'} pill={false}>
      {plugin.enabled
        ? t('settings.plugins.status.enabled')
        : t('settings.plugins.status.disabled')}
    </Badge>
  )
}

function ScopePill({ scope }: { scope: PluginSummary['scope'] }) {
  const t = useTranslation()
  return <Badge variant="outline" pill={false}>{t(`settings.plugins.scope.${scope}`)}</Badge>
}

export function KnownLanguageServersPanel({
  t,
}: {
  t: ReturnType<typeof useTranslation>
}) {
  const addToast = useUIStore((s) => s.addToast)
  const [servers, setServers] = useState<KnownLanguageServerRow[] | null>(null)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)
  const [installingLanguage, setInstallingLanguage] = useState<string | null>(null)

  const load = async (refresh?: boolean) => {
    setLoading(true)
    setError(null)
    try {
      const result = await pluginsApi.languageServers(refresh)
      setServers(result.servers)
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err))
    } finally {
      setLoading(false)
    }
  }

  useEffect(() => {
    void load()
    // Detection runs once on mount; the recheck button re-probes.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  const handleInstall = async (server: KnownLanguageServerRow) => {
    const platform = detectPlatform()
    const steps = server.install[platform] ?? []
    const step = steps[0]
    if (!step) {
      if (server.homepage) {
        window.open(server.homepage, '_blank', 'noopener,noreferrer')
      }
      return
    }
    setInstallingLanguage(server.language)
    try {
      await injectInstallScriptIntoNewTerminal([step.cmd])
      addToast({
        type: 'success',
        message: t('settings.plugins.languageServers.known.injectedToast', {
          name: server.label,
        }),
      })
    } catch (err) {
      addToast({
        type: 'error',
        message: err instanceof Error ? err.message : String(err),
      })
    } finally {
      setInstallingLanguage(null)
    }
  }

  return (
    <div className="border-t border-[var(--color-border)]">
      <div className="flex items-start justify-between gap-3 px-5 py-3">
        <div className="min-w-0">
          <h5 className="text-xs font-semibold text-[var(--color-text-primary)]">
            {t('settings.plugins.languageServers.known.title')}
          </h5>
          <p className="mt-1 text-[11px] leading-5 text-[var(--color-text-tertiary)]">
            {t('settings.plugins.languageServers.known.description')}
          </p>
        </div>
        <button
          type="button"
          onClick={() => void load(true)}
          disabled={loading}
          className="shrink-0 inline-flex items-center gap-1 rounded-lg border border-[var(--color-border)] px-2 py-1 text-[11px] font-medium text-[var(--color-text-secondary)] transition-colors hover:bg-[var(--color-surface-hover)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--color-brand)] disabled:opacity-60"
        >
          <span className="material-symbols-outlined text-[14px]">refresh</span>
          {t('settings.plugins.languageServers.known.recheck')}
        </button>
      </div>

      {error ? (
        <div className="px-5 pb-3 text-[11px] text-[var(--color-error)]">{error}</div>
      ) : loading && !servers ? (
        <div className="px-5 pb-4">
          <div className="h-8 animate-pulse rounded-lg bg-[var(--color-surface-container-high)]" />
        </div>
      ) : (
        <div className="grid gap-2 px-2 pb-2 sm:grid-cols-2">
          {(servers ?? []).map((server) => {
            const platform = detectPlatform()
            const hasInstallStep = (server.install[platform]?.length ?? 0) > 0
            return (
              <div
                key={server.language}
                className="flex min-w-0 items-center gap-3 rounded-xl border border-[var(--color-border)] bg-[var(--color-surface-container-low)] px-4 py-2.5"
              >
                <span
                  className={`material-symbols-outlined text-[18px] ${
                    server.installed
                      ? 'text-[var(--color-success)]'
                      : 'text-[var(--color-text-tertiary)]'
                  }`}
                >
                  {server.installed ? 'check_circle' : 'radio_button_unchecked'}
                </span>
                <div className="min-w-0 flex-1">
                  <div className="text-xs font-semibold text-[var(--color-text-primary)] break-all">
                    {server.label}
                  </div>
                  {server.installed && server.resolvedPath ? (
                    <div className="mt-0.5 truncate font-mono text-[10px] text-[var(--color-text-tertiary)]">
                      {server.resolvedPath}
                    </div>
                  ) : (
                    <div className="mt-0.5 text-[10px] text-[var(--color-text-tertiary)]">
                      {t('settings.plugins.languageServers.known.notInstalled')}
                    </div>
                  )}
                </div>
                {server.installed ? (
                  <span className="shrink-0 text-[10px] font-medium text-[var(--color-success)]">
                    {t('settings.plugins.languageServers.known.installed')}
                  </span>
                ) : hasInstallStep ? (
                  <button
                    type="button"
                    onClick={() => void handleInstall(server)}
                    disabled={installingLanguage === server.language}
                    className="shrink-0 inline-flex items-center gap-1 rounded-lg border border-[var(--color-border)] bg-[var(--color-surface)] px-2.5 py-1 text-[11px] font-medium text-[var(--color-text-primary)] transition-colors hover:border-[var(--color-border-focus)] hover:bg-[var(--color-surface-hover)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--color-brand)] disabled:opacity-60"
                  >
                    <span className="material-symbols-outlined text-[14px]">download</span>
                    {t('settings.plugins.languageServers.known.install')}
                  </button>
                ) : server.homepage ? (
                  <a
                    href={server.homepage}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="shrink-0 inline-flex items-center gap-1 rounded-lg border border-[var(--color-border)] px-2.5 py-1 text-[11px] font-medium text-[var(--color-text-secondary)] transition-colors hover:bg-[var(--color-surface-hover)]"
                  >
                    <span className="material-symbols-outlined text-[14px]">open_in_new</span>
                    {t('settings.plugins.languageServers.known.guide')}
                  </a>
                ) : null}
              </div>
            )
          })}
        </div>
      )}

      <p className="px-5 pb-4 text-[10px] leading-4 text-[var(--color-text-tertiary)]">
        {t('settings.plugins.languageServers.known.note')}
      </p>
    </div>
  )
}

function RecommendedSection({
  catalog,
  installingId,
  onInstall,
  t,
}: {
  catalog: CatalogPlugin[]
  installingId: string | null
  onInstall: (entry: CatalogPlugin) => void
  t: ReturnType<typeof useTranslation>
}) {
  if (catalog.length === 0) return null

  return (
    <section className="rounded-2xl border border-[var(--color-border)] bg-[var(--color-surface)] overflow-hidden">
      <div className="flex items-start justify-between gap-3 px-5 py-4 border-b border-[var(--color-border)] bg-[var(--color-surface-container-low)]">
        <div className="min-w-0">
          <div className="flex items-center gap-2 mb-1">
            <span className="inline-flex h-7 w-7 items-center justify-center rounded-full bg-[var(--color-primary-fixed)] text-[var(--color-brand)]">
              <span className="material-symbols-outlined text-[16px]">download</span>
            </span>
            <h4 className="text-sm font-semibold text-[var(--color-text-primary)]">
              {t('settings.plugins.recommended.title')}
            </h4>
            <span className="text-xs text-[var(--color-text-tertiary)]">{catalog.length}</span>
          </div>
          <p className="text-xs leading-5 text-[var(--color-text-tertiary)]">
            {t('settings.plugins.recommended.description')}
          </p>
        </div>
      </div>

      <div className="grid gap-2 p-2 sm:grid-cols-2">
        {catalog.map((entry) => {
          const isInstalling = installingId === entry.id
          const descKey = CATALOG_DESC_KEY[entry.id]
          const catKey = CATEGORY_LABEL_KEY[entry.category]
          return (
            <div
              key={`${entry.id}@${entry.marketplace}`}
              className="flex flex-col gap-3 rounded-xl border border-[var(--color-border)] bg-[var(--color-surface-container-low)] px-4 py-3 min-w-0"
            >
              <div className="flex items-start gap-3 min-w-0">
                <span className="mt-0.5 material-symbols-outlined text-[18px] text-[var(--color-text-tertiary)]">
                  extension
                </span>
                <div className="flex-1 min-w-0">
                  <div className="flex items-center gap-2 flex-wrap">
                    <span className="text-sm font-semibold text-[var(--color-text-primary)] break-all">
                      {entry.displayName}
                    </span>
                    <span className="rounded-full bg-[var(--color-surface-container-high)] px-2 py-0.5 text-[10px] font-medium text-[var(--color-text-tertiary)]">
                      {catKey ? t(catKey) : entry.category}
                    </span>
                  </div>
                  <p className="mt-1 text-xs leading-5 text-[var(--color-text-secondary)] break-words">
                    {descKey ? t(descKey) : entry.description}
                  </p>
                  <p className="mt-1 text-[10px] text-[var(--color-text-tertiary)] break-all">
                    {entry.id}@{entry.marketplace}
                  </p>
                </div>
              </div>
              <div className="flex items-center justify-end">
                {entry.installed ? (
                  <span className="inline-flex items-center gap-1 text-xs font-medium text-[var(--color-success)]">
                    <span className="material-symbols-outlined text-[16px]">check_circle</span>
                    {t('settings.plugins.recommended.installed')}
                  </span>
                ) : (
                  <button
                    type="button"
                    onClick={() => onInstall(entry)}
                    disabled={isInstalling}
                    className="inline-flex items-center gap-1.5 rounded-lg border border-[var(--color-border)] bg-[var(--color-surface)] px-3 py-1.5 text-xs font-medium text-[var(--color-text-primary)] transition-colors hover:border-[var(--color-border-focus)] hover:bg-[var(--color-surface-hover)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--color-brand)] disabled:opacity-60 disabled:cursor-default"
                  >
                    {isInstalling ? (
                      <>
                        <span className="animate-spin w-3.5 h-3.5 border-2 border-[var(--color-brand)] border-t-transparent rounded-full" />
                        {t('settings.plugins.recommended.installing')}
                      </>
                    ) : (
                      <>
                        <span className="material-symbols-outlined text-[16px]">download</span>
                        {t('settings.plugins.recommended.install')}
                      </>
                    )}
                  </button>
                )}
              </div>
            </div>
          )
        })}
      </div>
    </section>
  )
}

function UrlInstallSection({
  value,
  onChange,
  onSubmit,
  loading,
  t,
}: {
  value: string
  onChange: (value: string) => void
  onSubmit: () => void
  loading: boolean
  t: ReturnType<typeof useTranslation>
}) {
  const trimmed = value.trim()
  const canSubmit = trimmed.length > 0 && !loading

  return (
    <section className="rounded-2xl border border-[var(--color-border)] bg-[var(--color-surface)] overflow-hidden">
      <div className="px-5 py-4 border-b border-[var(--color-border)] bg-[var(--color-surface-container-low)]">
        <div className="flex items-center gap-2 mb-1">
          <span className="inline-flex h-7 w-7 items-center justify-center rounded-full bg-[var(--color-info-container)] text-[var(--color-info)]">
            <span className="material-symbols-outlined text-[16px]">link</span>
          </span>
          <h4 className="text-sm font-semibold text-[var(--color-text-primary)]">
            {t('settings.plugins.urlInstall.title')}
          </h4>
        </div>
        <p className="text-xs leading-5 text-[var(--color-text-tertiary)]">
          {t('settings.plugins.urlInstall.description')}
        </p>
      </div>
      <div className="flex flex-col gap-2 p-4 sm:flex-row sm:items-center">
        <div className="flex flex-1 min-h-10 items-center gap-2 rounded-xl border border-[var(--color-border)] bg-[var(--color-surface-container-low)] px-3 transition-colors focus-within:border-[var(--color-border-focus)] focus-within:ring-2 focus-within:ring-[var(--color-brand)]/20">
          <span className="material-symbols-outlined text-[18px] text-[var(--color-text-tertiary)]">
            storefront
          </span>
          <input
            type="text"
            value={value}
            onChange={(e) => onChange(e.target.value)}
            placeholder={t('settings.plugins.urlInstall.placeholder')}
            className="min-w-0 flex-1 bg-transparent text-sm text-[var(--color-text-primary)] outline-none placeholder:text-[var(--color-text-tertiary)]"
            onKeyDown={(e) => {
              if (e.key === 'Enter' && canSubmit) {
                e.preventDefault()
                onSubmit()
              }
            }}
          />
        </div>
        <Button
          size="sm"
          className="min-h-10 sm:flex-none"
          onClick={onSubmit}
          loading={loading}
          disabled={!canSubmit}
        >
          <span className="material-symbols-outlined text-[16px]">add</span>
          {t('settings.plugins.urlInstall.submit')}
        </Button>
      </div>
      <div className="px-4 pb-4 text-[11px] leading-5 text-[var(--color-text-tertiary)]">
        {t('settings.plugins.urlInstall.examples')}
      </div>
    </section>
  )
}


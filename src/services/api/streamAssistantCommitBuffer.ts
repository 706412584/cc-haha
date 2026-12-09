/**
 * Holds completed, side-effect-free assistant blocks until a stream either
 * finishes or crosses a tool boundary. A watchdog retry can then discard the
 * failed attempt without leaving orphan thinking/text in the transcript.
 *
 * With deferToolUseCommit, a completed local tool_use crosses the boundary but
 * stays held too, so it is never handed to the tool executor before the
 * response completes. Whether an attempt can still be discarded and re-sent is
 * therefore hasCommitted(), not hasCrossedSideEffectBoundary().
 */
export class StreamAssistantCommitBuffer<T> {
  private pending: Array<{ value: T; blockType: string }> = []
  /**
   * Block types handed out to the consumer so far. Empty-but-committed states
   * are impossible: commit() only marks committed for non-empty batches, and
   * every batch's types are recorded with it. An unknown type must fail the
   * display-only check (conservative: only thinking/text are retractable).
   */
  private committedBlockTypes: string[] = []
  private crossedSideEffectBoundary = false
  private committed = false

  constructor(
    private readonly options: { deferToolUseCommit?: boolean } = {},
  ) {}

  add(value: T, blockType: string): T[] {
    if (this.crossedSideEffectBoundary) {
      if (!this.options.deferToolUseCommit) return this.commit([value], [blockType])
      this.pending.push({ value, blockType })
      return []
    }

    this.pending.push({ value, blockType })
    if (blockType !== 'tool_use' && blockType !== 'server_tool_use') {
      return []
    }

    this.crossedSideEffectBoundary = true
    if (this.options.deferToolUseCommit && blockType === 'tool_use') {
      return []
    }
    return this.drain()
  }

  flush(): T[] {
    return this.drain()
  }

  flushWithoutToolUse(): T[] {
    const kept = this.pending.filter(entry => entry.blockType !== 'tool_use')
    const values = kept.map(entry => entry.value)
    this.pending = []
    return this.commit(values, kept.map(entry => entry.blockType))
  }

  hasPendingToolUse(): boolean {
    return this.pending.some(entry => entry.blockType === 'tool_use')
  }

  /**
   * True when everything committed so far is display-only (thinking/text):
   * no local tool_use and no server_tool_use ever reached the consumer.
   *
   * Such an attempt is safe to retract — the streaming_fallback/stream_retry
   * signal makes every consumer layer (query.ts tombstones, ws handler
   * suppression, desktop streamAttemptStartIndex discard) drop those blocks,
   * and a re-send replaces them wholesale. Once a tool block was handed out it
   * may already be running, so those attempts stay non-replayable regardless.
   * An empty commit history also counts: nothing reached the consumer at all.
   *
   * Whitelist, not blacklist: an unrecorded/unknown block type (e.g. the
   * mismatch repair in commit()) must fail CLOSED — retracting a block the
   * consumer received but we cannot classify could duplicate or drop tool
   * output.
   */
  hasCommittedOnlyDisplayBlocks(): boolean {
    return this.committedBlockTypes.every(
      blockType => blockType === 'text' || blockType === 'thinking',
    )
  }

  hasCrossedSideEffectBoundary(): boolean {
    return this.crossedSideEffectBoundary
  }

  /** True once any block was handed out to be yielded to the consumer. */
  hasCommitted(): boolean {
    return this.committed
  }

  private drain(): T[] {
    const blockTypes = this.pending.map(entry => entry.blockType)
    const values = this.pending.map(entry => entry.value)
    this.pending = []
    return this.commit(values, blockTypes)
  }

  private commit(values: T[], blockTypes: string[]): T[] {
    if (values.length > 0) {
      this.committed = true
      this.committedBlockTypes.push(...blockTypes)
      // A mismatch would silently corrupt the display-only audit; the caller
      // always passes the paired arrays, so guard it rather than trust it.
      if (blockTypes.length !== values.length) {
        // Repair conservatively: treat the batch as unknown → non-retractable.
        this.committedBlockTypes.length = this.committedBlockTypes.length - blockTypes.length
        this.committedBlockTypes.push(...values.map(() => 'unknown'))
      }
    }
    return values
  }
}

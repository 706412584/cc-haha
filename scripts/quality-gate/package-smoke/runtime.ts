#!/usr/bin/env bun

import * as fs from 'node:fs'
import * as promises from 'node:fs/promises'
import * as os from 'node:os'
import * as path from 'node:path'

type RuntimeCase = 'lsp' | 'session-persistence'

type RuntimeArgs = {
  case: RuntimeCase
  artifactsDir?: string
}

export function parseRuntimeArgs(argv: string[]): RuntimeArgs {
  let selectedCase: RuntimeCase | undefined
  let artifactsDir: string | undefined
  for (let index = 0; index < argv.length; index++) {
    const arg = argv[index]
    if (arg === '--case') {
      const value = argv[++index]
      if (value !== 'lsp' && value !== 'session-persistence') {
        throw new Error('--case must be lsp or session-persistence')
      }
      selectedCase = value
    } else if (arg === '--artifacts-dir') {
      artifactsDir = argv[++index]
      if (!artifactsDir) throw new Error('--artifacts-dir requires a path')
    } else {
      throw new Error(`Unknown argument: ${arg}`)
    }
  }
  if (!selectedCase) throw new Error('--case is required')
  return { case: selectedCase, ...(artifactsDir ? { artifactsDir } : {}) }
}

export function removeNpmShimPaths(
  value: string | undefined,
  appData: string | undefined,
  delimiter = path.delimiter,
): string {
  if (!value) return ''
  const npmRoot = appData ? path.resolve(appData, 'npm').toLowerCase() : null
  return value
    .split(delimiter)
    .filter((entry) => !npmRoot || path.resolve(entry).toLowerCase() !== npmRoot)
    .join(delimiter)
}

function hostSidecarName(): string {
  if (process.platform === 'win32' && process.arch === 'x64') {
    return 'claude-sidecar-x86_64-pc-windows-msvc.exe'
  }
  if (process.platform === 'darwin' && process.arch === 'arm64') {
    return 'claude-sidecar-aarch64-apple-darwin'
  }
  if (process.platform === 'darwin' && process.arch === 'x64') {
    return 'claude-sidecar-x86_64-apple-darwin'
  }
  if (process.platform === 'linux' && process.arch === 'arm64') {
    return 'claude-sidecar-aarch64-unknown-linux-gnu'
  }
  if (process.platform === 'linux' && process.arch === 'x64') {
    return 'claude-sidecar-x86_64-unknown-linux-gnu'
  }
  throw new Error(`Unsupported host: ${process.platform}/${process.arch}`)
}

function findFile(root: string, name: string): string | null {
  if (!fs.existsSync(root)) return null
  const entries = fs.readdirSync(root, { withFileTypes: true })
  for (const entry of entries) {
    const candidate = path.join(root, entry.name)
    if (entry.isFile() && entry.name === name) return candidate
    if (entry.isDirectory()) {
      const nested = findFile(candidate, name)
      if (nested) return nested
    }
  }
  return null
}

export function resolveRuntimeSidecar(
  repoRoot: string,
  artifactsDir?: string,
): string {
  const name = hostSidecarName()
  const packaged = artifactsDir
    ? findFile(path.resolve(repoRoot, artifactsDir), name)
    : null
  const development = path.join(repoRoot, 'desktop', 'src-tauri', 'binaries', name)
  const candidate = packaged ?? (fs.existsSync(development) ? development : null)
  if (!candidate) {
    throw new Error(`Compiled sidecar not found: ${name}`)
  }
  return candidate
}

async function runLspCase(repoRoot: string, args: RuntimeArgs): Promise<void> {
  const tempDir = await promises.mkdtemp(path.join(os.tmpdir(), 'cc-haha-packaged-lsp-'))
  try {
    const packageRoot = path.join(tempDir, 'node_modules', 'deterministic-lsp-smoke')
    const entry = path.join(packageRoot, 'bin', 'server.mjs')
    const outputPath = path.join(tempDir, 'result.json')
    await promises.mkdir(path.dirname(entry), { recursive: true })
    await promises.writeFile(path.join(packageRoot, 'package.json'), JSON.stringify({
      name: 'deterministic-lsp-smoke',
      type: 'module',
      bin: { 'deterministic-lsp-smoke': 'bin/server.mjs' },
    }))
    await promises.writeFile(entry, [
      "import { writeFileSync } from 'node:fs'",
      "writeFileSync(process.env.LSP_SMOKE_OUTPUT, JSON.stringify({ argv: process.argv.slice(2), execPath: process.execPath }))",
      "let buffer = Buffer.alloc(0)",
      "const send = (message) => { const body = JSON.stringify(message); process.stdout.write(`Content-Length: ${Buffer.byteLength(body)}\\r\\n\\r\\n${body}`) }",
      "const handle = (message) => {",
      "  if (message.method === 'initialize') send({ jsonrpc: '2.0', id: message.id, result: { capabilities: { textDocumentSync: 1 } } })",
      "  else if (message.method === 'initialized') send({ jsonrpc: '2.0', method: 'textDocument/publishDiagnostics', params: { uri: 'file:///smoke.ts', diagnostics: [{ range: { start: { line: 0, character: 0 }, end: { line: 0, character: 1 } }, severity: 1, message: 'deterministic smoke diagnostic', source: 'smoke' }] } })",
      "  else if (message.method === 'shutdown') send({ jsonrpc: '2.0', id: message.id, result: null })",
      "  else if (message.method === 'exit') process.exit(0)",
      "}",
      "process.stdin.on('data', (chunk) => {",
      "  buffer = Buffer.concat([buffer, chunk])",
      "  while (true) {",
      "    const headerEnd = buffer.indexOf('\\r\\n\\r\\n')",
      "    if (headerEnd < 0) return",
      "    const match = buffer.subarray(0, headerEnd).toString().match(/Content-Length:\\s*(\\d+)/i)",
      "    if (!match) process.exit(2)",
      "    const length = Number(match[1]); const bodyStart = headerEnd + 4",
      "    if (buffer.length < bodyStart + length) return",
      "    const body = buffer.subarray(bodyStart, bodyStart + length).toString(); buffer = buffer.subarray(bodyStart + length)",
      "    handle(JSON.parse(body))",
      "  }",
      "})",
    ].join('\n'))

    const sidecar = resolveRuntimeSidecar(repoRoot, args.artifactsDir)
    const env = {
      ...process.env,
      PATH: removeNpmShimPaths(process.env.PATH, process.env.APPDATA),
      LSP_SMOKE_OUTPUT: outputPath,
    }
    const child = Bun.spawn([
      sidecar,
      'lsp',
      '--package-root', packageRoot,
      '--entry', entry,
      '--',
      '--stdio',
      '--smoke',
    ], {
      env,
      stdin: 'pipe',
      stdout: 'pipe',
      stderr: 'pipe',
      windowsHide: true,
    })
    const frame = (message: object) => {
      const body = JSON.stringify(message)
      return `Content-Length: ${Buffer.byteLength(body)}\r\n\r\n${body}`
    }
    child.stdin.write([
      frame({ jsonrpc: '2.0', id: 1, method: 'initialize', params: { rootUri: 'file:///smoke' } }),
      frame({ jsonrpc: '2.0', method: 'initialized', params: {} }),
      frame({ jsonrpc: '2.0', id: 2, method: 'shutdown', params: null }),
      frame({ jsonrpc: '2.0', method: 'exit', params: null }),
    ].join(''))
    child.stdin.end()
    const [stdout, stderr, exitCode] = await Promise.all([
      new Response(child.stdout).text(),
      new Response(child.stderr).text(),
      child.exited,
    ])
    if (exitCode !== 0) {
      throw new Error(`Compiled LSP launcher exited ${exitCode}: ${stderr}`)
    }
    const payloads = [...stdout.matchAll(/Content-Length:\s*\d+\r\n\r\n({[^]*?})(?=Content-Length:|$)/g)]
      .map((match) => JSON.parse(match[1]!)) as Array<Record<string, unknown>>
    const fixtureResult = JSON.parse(await promises.readFile(outputPath, 'utf8')) as {
      argv?: unknown
      execPath?: unknown
    }
    if (JSON.stringify(fixtureResult.argv) !== JSON.stringify(['--stdio', '--smoke'])) {
      throw new Error('Compiled LSP launcher did not preserve fixture arguments')
    }
    if (fixtureResult.execPath !== sidecar) {
      throw new Error('LSP fixture was not hosted by the compiled sidecar runtime')
    }
    if (!payloads.some((payload) => payload.id === 1 && payload.result)) {
      throw new Error('Compiled LSP fixture did not initialize')
    }
    if (!payloads.some((payload) => payload.method === 'textDocument/publishDiagnostics')) {
      throw new Error('Compiled LSP fixture did not publish diagnostics')
    }
    if (!payloads.some((payload) => payload.id === 2 && payload.result === null)) {
      throw new Error('Compiled LSP fixture did not shut down cleanly')
    }

    console.log(JSON.stringify({
      passed: true,
      case: 'lsp',
      sidecar: path.basename(sidecar),
      fixturePackage: 'deterministic-lsp-smoke',
      argv: fixtureResult.argv,
      initialized: true,
      diagnosticPublished: true,
      shutdownCleanly: true,
      npmShimPathRemoved: env.PATH !== process.env.PATH,
    }, null, 2))
  } finally {
    await promises.rm(tempDir, { recursive: true, force: true })
  }
}

// The compiled CLI sidecar must persist transcripts and must NOT record VCR
// fixtures. Both regressions come from a NODE_ENV=test build environment being
// inlined by `bun build --compile` (see desktop/scripts/build-sidecars.ts's
// guard): `sessionStorage.shouldSkipPersistence()` returns true and
// `shouldUseVCR()` turns every model request into a fixture read/write. This
// probe runs one CLI turn against a loopback fake SSE model with an isolated
// HOME, then asserts the transcript jsonl exists and no fixtures directory
// appeared in the cwd — the exact reproduction used to diagnose the
// 2026-11-30 (c30dbbfa5) and 2026-12-04 (0.9.11) bad packages.
async function runSessionPersistenceCase(repoRoot: string, args: RuntimeArgs): Promise<void> {
  const sidecar = resolveRuntimeSidecar(repoRoot, args.artifactsDir)
  const tempDir = await promises.mkdtemp(path.join(os.tmpdir(), 'cc-haha-packaged-persistence-'))
  let requestCount = 0
  const server = Bun.serve({
    port: 0,
    hostname: '127.0.0.1',
    fetch(request) {
      requestCount += 1
      const url = new URL(request.url)
      if (url.pathname.includes('count_tokens')) {
        return new Response('{"input_tokens":12}', { headers: { 'content-type': 'application/json' } })
      }
      const event = (type: string, data: object) =>
        `event: ${type}\ndata: ${JSON.stringify({ type, ...data })}\n\n`
      return new Response(
        event('message_start', { message: { id: 'msg_smoke', type: 'message', role: 'assistant', model: 'claude-smoke', content: [], stop_reason: null, stop_sequence: null, usage: { input_tokens: 12, output_tokens: 1 } } }) +
        event('content_block_start', { index: 0, content_block: { type: 'text', text: '' } }) +
        event('content_block_delta', { index: 0, delta: { type: 'text_delta', text: 'smoke-ok' } }) +
        event('content_block_stop', { index: 0 }) +
        event('message_delta', { delta: { stop_reason: 'end_turn', stop_sequence: null }, usage: { output_tokens: 3 } }) +
        event('message_stop', {}),
        { headers: { 'content-type': 'text/event-stream', 'cache-control': 'no-cache' } },
      )
    },
  })
  try {
    const home = path.join(tempDir, 'home')
    const cwd = path.join(tempDir, 'cwd')
    const configDir = path.join(home, '.claude')
    for (const dir of [home, cwd, configDir, path.join(home, 'AppData', 'Roaming'), path.join(home, 'AppData', 'Local')]) {
      await promises.mkdir(dir, { recursive: true })
    }
    const env = {
      PATH: removeNpmShimPaths(process.env.PATH, process.env.APPDATA) || process.env.PATH,
      PATHEXT: process.env.PATHEXT,
      SYSTEMROOT: process.env.SYSTEMROOT,
      WINDIR: process.env.WINDIR,
      COMSPEC: process.env.COMSPEC,
      TEMP: tempDir,
      TMP: tempDir,
      OS: 'Windows_NT',
      HOME: home,
      USERPROFILE: home,
      APPDATA: path.join(home, 'AppData', 'Roaming'),
      LOCALAPPDATA: path.join(home, 'AppData', 'Local'),
      CLAUDE_CONFIG_DIR: configDir,
      ANTHROPIC_BASE_URL: `http://${server.hostname}:${server.port}`,
      ANTHROPIC_API_KEY: 'sk-ant-smoke-not-a-real-key',
      DISABLE_AUTOUPDATER: '1',
      DISABLE_TELEMETRY: '1',
      DISABLE_ERROR_REPORTING: '1',
      DISABLE_BUG_COMMAND: '1',
      CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: '1',
      CLAUDE_CODE_DISABLE_TERMINAL_TITLE: '1',
      CC_HAHA_SKIP_DOTENV: '1',
      NO_COLOR: '1',
    }
    const child = Bun.spawn([
      sidecar,
      'cli',
      '--app-root', cwd,
      '--print', 'Reply with the single word ok.',
      '--output-format', 'stream-json',
      '--verbose',
    ], { cwd, env, stdin: 'ignore', stdout: 'pipe', stderr: 'pipe', windowsHide: true })
    const timer = setTimeout(() => {
      child.kill()
    }, 120_000)
    const [stdout, stderr, exitCode] = await Promise.all([
      new Response(child.stdout).text(),
      new Response(child.stderr).text(),
      child.exited,
    ])
    clearTimeout(timer)

    const failure: string[] = []
    if (exitCode !== 0) {
      failure.push(`CLI exited ${exitCode}: ${stderr.trim().split('\n').slice(-5).join(' | ')}`)
    }
    const resultLine = stdout.split('\n').find(line => line.includes('"type":"result"'))
    if (!resultLine) {
      failure.push('CLI stream contained no result frame')
    } else if (!resultLine.includes('"is_error":false')) {
      failure.push(`CLI result frame reported an error: ${resultLine.slice(0, 300)}`)
    }
    if (requestCount === 0) {
      failure.push('CLI never called the model endpoint (VCR mode must have answered it)')
    }
    const transcripts = fs.existsSync(path.join(configDir, 'projects'))
      ? (await promises.readdir(path.join(configDir, 'projects'), { recursive: true }))
          .filter(name => name.endsWith('.jsonl'))
      : []
    if (transcripts.length === 0) {
      failure.push('No session transcript jsonl was written under CLAUDE_CONFIG_DIR/projects (session persistence disabled)')
    }
    const fixturesDir = path.join(cwd, 'fixtures')
    if (fs.existsSync(fixturesDir)) {
      const fixtures = await promises.readdir(fixturesDir)
      if (fixtures.length > 0) {
        failure.push(`VCR fixture recording appeared in the cwd (${fixtures.length} files under fixtures/)`)
      }
    }
    if (failure.length > 0) {
      throw new Error(`session-persistence probe failed:\n  - ${failure.join('\n  - ')}`)
    }

    console.log(JSON.stringify({
      passed: true,
      case: 'session-persistence',
      sidecar: path.basename(sidecar),
      modelRequests: requestCount,
      transcripts: transcripts.length,
      fixturesRecorded: 0,
      resultFrame: 'ok',
    }, null, 2))
  } finally {
    server.stop(true)
    // Windows can still hold handles to the sidecar's temp dir right after
    // child exit; retry briefly so cleanup noise never masks the probe result.
    for (let attempt = 0; attempt < 5; attempt += 1) {
      try {
        await promises.rm(tempDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 })
        break
      } catch (error) {
        if (attempt === 4) console.warn(`[package-smoke] could not clean ${tempDir}: ${String(error)}`)
        else await new Promise(resolve => setTimeout(resolve, 500))
      }
    }
  }
}

if (import.meta.main) {
  const args = parseRuntimeArgs(process.argv.slice(2))
  const repoRoot = path.resolve(import.meta.dir, '../../..')
  if (args.case === 'lsp') {
    await runLspCase(repoRoot, args)
  } else {
    await runSessionPersistenceCase(repoRoot, args)
  }
}

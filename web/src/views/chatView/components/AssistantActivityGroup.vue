<script setup lang="ts">
import type { Component } from 'vue'
import { computed, nextTick, onUnmounted, ref, useTemplateRef, watch } from 'vue'
import {
  BrainIcon,
  CheckIcon,
  ChevronDownIcon,
  ChevronRightIcon,
  CopyIcon,
  FilePenLineIcon,
  FilePlusIcon,
  FileTextIcon,
  FolderOpenIcon,
  SearchIcon,
  TerminalIcon,
  WrenchIcon,
  XCircleIcon,
} from '@lucide/vue'
import type { AssistantPart, ToolCallPart } from '@/api/types.ts'
import {
  Collapsible,
  CollapsibleContent,
  CollapsibleTrigger,
} from '@/components/ui/collapsible'
import { Spinner } from '@/components/ui/spinner'
import { useWorkspaceStore } from '@/stores'

export type ActivityPart =
  | Extract<AssistantPart, { type: 'thinking' }>
  | Extract<AssistantPart, { type: 'tool' }>

type ToolCategory = 'read' | 'bash' | 'write' | 'search' | 'other'

type ToolMeta = {
  icon: Component
  label: string
  category: ToolCategory
  categoryPhrase: string
  runningPhrase: string
}

type ToolSummary = {
  text: string
  isPath: boolean
}

type CommandToken = {
  text: string
  kind: 'command' | 'flag' | 'string' | 'operator' | 'plain'
}

type ToolHeaderTokens = {
  prefix: string
  tokens: CommandToken[]
}

type ThinkingStepView = {
  kind: 'thinking'
  key: string
  isActive: boolean
  isExpanded: boolean
  preview: string
  text: string
}

type ToolStepView = {
  kind: 'tool'
  key: string
  copyKey: string
  isActive: boolean
  isExpanded: boolean
  status: ToolCallPart['status']
  meta: ToolMeta
  summary: ToolSummary
  durationText: string
  header: ToolHeaderTokens | null
  resultText: string
}

type RenderedStep = ThinkingStepView | ToolStepView

const props = withDefaults(
  defineProps<{
    parts: ActivityPart[]
    active: boolean
    hasFollowingContent?: boolean
  }>(),
  {
    hasFollowingContent: false,
  },
)

const workspaceStore = useWorkspaceStore()

const isOpen = ref(false)
const expandedSteps = ref<Record<string, boolean>>({})
const copiedKey = ref<string | null>(null)
const copyTimers = new Map<string, ReturnType<typeof setTimeout>>()

onUnmounted(() => {
  for (const timer of copyTimers.values()) {
    clearTimeout(timer)
  }
  copyTimers.clear()
})

const startedAt = ref<number | null>(props.active ? Date.now() : null)
const elapsedSeconds = ref<number | null>(null)

const listEl = useTemplateRef<HTMLElement>('list')
const canScrollTop = ref(false)
const canScrollBottom = ref(false)
const pinnedToBottom = ref(true)

const SCROLL_BOTTOM_PIN_THRESHOLD = 24

function normalizePath(value: string): string {
  return value.replace(/^\.\//, '')
}

function singleLine(value: string): string {
  return value.replace(/\s+/g, ' ').trim()
}

function getStringField(obj: Record<string, unknown>, keys: string[]): string | null {
  for (const key of keys) {
    const val = obj[key]
    if (typeof val === 'string') {
      const cleaned = singleLine(val)
      if (cleaned) return cleaned
    }
  }
  return null
}

const FALLBACK_ARG_FIELDS = [
  'path',
  'file_path',
  'filePath',
  'command',
  'cmd',
  'description',
  'pattern',
  'query',
  'url',
] as const

function decodeJsonStringFragment(raw: string): string {
  try {
    return JSON.parse(`"${raw}"`) as string
  } catch {
    return raw
      .replace(/\\n/g, '\n')
      .replace(/\\r/g, '\r')
      .replace(/\\t/g, '\t')
      .replace(/\\"/g, '"')
      .replace(/\\\\/g, '\\')
  }
}

function asArgsRecord(args: unknown): Record<string, unknown> | null {
  if (args && typeof args === 'object' && !Array.isArray(args)) {
    return args as Record<string, unknown>
  }
  if (typeof args !== 'string') return null

  const trimmed = args.trim()
  if (!trimmed.startsWith('{')) return null

  try {
    const parsed: unknown = JSON.parse(trimmed)
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
      return parsed as Record<string, unknown>
    }
  } catch {
    // Likely truncated at 2048 chars by backend summarizeValue; extract known string fields.
  }

  const extracted: Record<string, unknown> = {}
  for (const key of FALLBACK_ARG_FIELDS) {
    const closedRe = new RegExp(`"${key}"\\s*:\\s*"((?:\\\\.|[^"\\\\])*)"`)
    const closedMatch = closedRe.exec(trimmed)
    if (closedMatch?.[1] !== undefined) {
      extracted[key] = decodeJsonStringFragment(closedMatch[1])
      continue
    }
    const truncatedRe = new RegExp(`"${key}"\\s*:\\s*"((?:\\\\.|[^"\\\\])*)`)
    const truncatedMatch = truncatedRe.exec(trimmed)
    if (truncatedMatch?.[1] !== undefined) {
      const value = decodeJsonStringFragment(truncatedMatch[1])
      extracted[key] = value.endsWith('…') ? value : `${value}…`
    }
  }
  return Object.keys(extracted).length > 0 ? extracted : null
}

function getToolMeta(name: string): ToolMeta {
  switch (name.toLowerCase()) {
    case 'read':
      return {
        icon: FileTextIcon,
        label: '读取',
        category: 'read',
        categoryPhrase: '读取文件',
        runningPhrase: '正在读取文件',
      }
    case 'bash':
    case 'powershell':
      return {
        icon: TerminalIcon,
        label: '命令',
        category: 'bash',
        categoryPhrase: '执行命令',
        runningPhrase: '正在执行命令',
      }
    case 'edit':
      return {
        icon: FilePenLineIcon,
        label: '编辑',
        category: 'write',
        categoryPhrase: '修改文件',
        runningPhrase: '正在修改文件',
      }
    case 'write':
      return {
        icon: FilePlusIcon,
        label: '写入',
        category: 'write',
        categoryPhrase: '修改文件',
        runningPhrase: '正在写入文件',
      }
    case 'grep':
      return {
        icon: SearchIcon,
        label: '搜索',
        category: 'search',
        categoryPhrase: '搜索代码',
        runningPhrase: '正在搜索代码',
      }
    case 'find':
      return {
        icon: SearchIcon,
        label: '查找',
        category: 'search',
        categoryPhrase: '搜索代码',
        runningPhrase: '正在查找文件',
      }
    case 'ls':
      return {
        icon: FolderOpenIcon,
        label: '目录',
        category: 'search',
        categoryPhrase: '查看目录',
        runningPhrase: '正在查看目录',
      }
    default:
      return {
        icon: WrenchIcon,
        label: name,
        category: 'other',
        categoryPhrase: '调用工具',
        runningPhrase: `正在调用 ${name}`,
      }
  }
}

function extractToolSummary(
  part: ToolCallPart,
  parsedArgs?: Record<string, unknown> | null,
): ToolSummary {
  const lower = part.name.toLowerCase()
  const rec = parsedArgs !== undefined ? parsedArgs : asArgsRecord(part.args)
  if (!rec) {
    if (typeof part.args === 'string') {
      const cleaned = singleLine(part.args)
      if (cleaned) return { text: cleaned, isPath: false }
    }
    return { text: '', isPath: false }
  }

  if (lower === 'read' || lower === 'edit' || lower === 'write') {
    const p = getStringField(rec, ['path', 'file_path', 'filePath'])
    return p ? { text: normalizePath(p), isPath: true } : { text: '', isPath: false }
  }

  if (lower === 'bash' || lower === 'powershell') {
    const desc = getStringField(rec, ['description'])
    if (desc) return { text: desc, isPath: false }
    const cmd = getStringField(rec, ['command', 'cmd'])
    return cmd ? { text: cmd, isPath: false } : { text: '', isPath: false }
  }

  if (lower === 'grep' || lower === 'find') {
    const pattern = getStringField(rec, ['pattern'])
    const path = getStringField(rec, ['path'])
    if (pattern && path) {
      return { text: `${pattern} in ${normalizePath(path)}`, isPath: false }
    }
    if (pattern) return { text: pattern, isPath: false }
    if (path) return { text: normalizePath(path), isPath: true }
    return { text: '', isPath: false }
  }

  if (lower === 'ls') {
    const p = getStringField(rec, ['path'])
    return { text: p ? normalizePath(p) : '.', isPath: true }
  }

  const preferred = getStringField(rec, [
    'description',
    'path',
    'file_path',
    'command',
    'query',
    'pattern',
    'url',
  ])
  if (preferred) {
    return { text: preferred, isPath: false }
  }

  for (const val of Object.values(rec)) {
    if (typeof val === 'string') {
      const cleaned = singleLine(val)
      if (cleaned) return { text: cleaned, isPath: false }
    }
  }
  return { text: '', isPath: false }
}

function formatDuration(ms: number): string {
  if (ms < 1000) return `${Math.round(ms)}ms`
  const seconds = ms / 1000
  if (seconds < 60) return `${seconds.toFixed(1).replace(/\.0$/, '')}s`
  const totalSec = Math.round(seconds)
  return `${Math.floor(totalSec / 60)}m ${totalSec % 60}s`
}

function formatSecondsDuration(seconds: number): string {
  if (seconds < 60) return `${seconds}s`
  const mins = Math.floor(seconds / 60)
  const secs = seconds % 60
  return secs > 0 ? `${mins}m ${secs}s` : `${mins}m`
}

function extractContentArrayText(content: unknown): string | null {
  if (!Array.isArray(content)) return null
  const chunks: string[] = []
  for (const item of content) {
    if (
      item &&
      typeof item === 'object' &&
      (item as { type?: unknown }).type === 'text' &&
      typeof (item as { text?: unknown }).text === 'string'
    ) {
      chunks.push((item as { text: string }).text)
    }
  }
  return chunks.length > 0 ? chunks.join('\n') : null
}

function extractResultText(value: unknown): string {
  if (value === null || value === undefined) return ''
  if (typeof value === 'object') {
    const fromContent = extractContentArrayText((value as { content?: unknown }).content)
    if (fromContent !== null) return fromContent
    return formatJson(value)
  }
  if (typeof value !== 'string') return String(value)

  const trimmed = value.trim()
  if (!trimmed) return ''

  if (trimmed.startsWith('{')) {
    try {
      const parsed: unknown = JSON.parse(trimmed)
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
        const fromContent = extractContentArrayText((parsed as { content?: unknown }).content)
        if (fromContent !== null) return fromContent
        return JSON.stringify(parsed, null, 2)
      }
    } catch {
      if (trimmed.startsWith('{"content":')) {
        const marker = '"text":"'
        const idx = trimmed.indexOf(marker)
        if (idx !== -1) {
          let raw = trimmed.slice(idx + marker.length)
          const hasEllipsis = raw.endsWith('…')
          if (hasEllipsis) {
            raw = raw.slice(0, -1)
          }
          // Strip trailing JSON structural quotes/brackets if present after truncation
          const decoded = raw
            .replace(/\\n/g, '\n')
            .replace(/\\r/g, '\r')
            .replace(/\\t/g, '\t')
            .replace(/\\"/g, '"')
            .replace(/\\\\/g, '\\')
          return hasEllipsis ? `${decoded}…` : decoded
        }
      }
    }
  }

  return value
}

function formatJson(value: unknown): string {
  if (value === null || value === undefined) return ''
  if (typeof value === 'string') return value
  try {
    return JSON.stringify(value, null, 2)
  } catch {
    return String(value)
  }
}

function formatToolResult(value: unknown, isError: boolean): string {
  const formatted = extractResultText(value)
  if (!formatted && isError) return '工具执行失败'
  return formatted
}

const SUBCOMMAND_CLIS = new Set([
  'git',
  'npm',
  'pnpm',
  'yarn',
  'npx',
  'bun',
  'docker',
  'kubectl',
  'cargo',
  'go',
])

function tokenizeShellCommand(input: string): CommandToken[] {
  const tokens: CommandToken[] = []
  let i = 0
  let expectCommand = true
  let expectSubcommand = false

  while (i < input.length) {
    const ch = input[i] ?? ''

    // Preserve whitespace verbatim
    if (/\s/.test(ch)) {
      let j = i + 1
      while (j < input.length && /\s/.test(input[j] ?? '')) j += 1
      tokens.push({ text: input.slice(i, j), kind: 'plain' })
      i = j
      continue
    }

    // Operators / pipes / separators
    const two = input.slice(i, i + 2)
    if (two === '&&' || two === '||' || two === '>>') {
      tokens.push({ text: two, kind: 'operator' })
      i += 2
      expectCommand = true
      expectSubcommand = false
      continue
    }
    if (ch === '|' || ch === ';' || ch === '>' || ch === '<') {
      tokens.push({ text: ch, kind: 'operator' })
      i += 1
      expectCommand = true
      expectSubcommand = false
      continue
    }

    // Single-quoted string (no backslash escape in POSIX sh)
    if (ch === "'") {
      let j = i + 1
      while (j < input.length && input[j] !== "'") j += 1
      if (j < input.length) j += 1
      tokens.push({ text: input.slice(i, j), kind: 'string' })
      i = j
      expectCommand = false
      expectSubcommand = false
      continue
    }

    // Double-quoted string (supports backslash escapes)
    if (ch === '"') {
      let j = i + 1
      while (j < input.length) {
        if (input[j] === '\\' && j + 1 < input.length) {
          j += 2
          continue
        }
        if (input[j] === '"') {
          j += 1
          break
        }
        j += 1
      }
      tokens.push({ text: input.slice(i, j), kind: 'string' })
      i = j
      expectCommand = false
      expectSubcommand = false
      continue
    }

    // Regular word token
    let j = i
    while (j < input.length) {
      const c = input[j] ?? ''
      if (/\s/.test(c) || c === '|' || c === ';' || c === '>' || c === '<' || c === "'" || c === '"') {
        break
      }
      if ((c === '&' && input[j + 1] === '&') || (c === '|' && input[j + 1] === '|')) {
        break
      }
      j += 1
    }
    const word = input.slice(i, j)
    if (!word) {
      tokens.push({ text: ch, kind: 'plain' })
      i += 1
      continue
    }

    if (expectCommand) {
      tokens.push({ text: word, kind: 'command' })
      expectCommand = false
      expectSubcommand = SUBCOMMAND_CLIS.has(word)
    } else if (word.startsWith('-') && word !== '--') {
      tokens.push({ text: word, kind: 'flag' })
    } else if (expectSubcommand) {
      tokens.push({ text: word, kind: 'command' })
      expectSubcommand = false
    } else {
      tokens.push({ text: word, kind: 'plain' })
    }

    i = j
  }

  return tokens
}

function tokenClass(kind: CommandToken['kind']): string {
  switch (kind) {
    case 'command':
      return 'text-rose-600 dark:text-rose-400'
    case 'flag':
      return 'text-amber-600 dark:text-amber-400'
    case 'string':
      return 'text-lime-700 dark:text-lime-400'
    case 'operator':
      return 'text-muted-foreground'
    case 'plain':
      return 'text-foreground'
  }
}

function formatToolHeaderTokens(
  part: ToolCallPart,
  parsedArgs: Record<string, unknown> | null,
): ToolHeaderTokens {
  const lower = part.name.toLowerCase()
  const rec = parsedArgs

  if (lower === 'bash' || lower === 'powershell') {
    const prefix = `${workspaceStore.activeWorkspace?.name || part.name} $`
    const cmd = rec ? getStringField(rec, ['command', 'cmd']) : null
    const rawCmd =
      rec && typeof rec.command === 'string'
        ? rec.command.trim()
        : rec && typeof rec.cmd === 'string'
          ? rec.cmd.trim()
          : null
    const body = rawCmd || cmd || formatJson(part.args) || part.name
    return {
      prefix,
      tokens: tokenizeShellCommand(body),
    }
  }

  if (lower === 'read' && rec) {
    const p = getStringField(rec, ['path', 'file_path', 'filePath'])
    const pathText = p ? normalizePath(p) : formatJson(part.args)
    const extras: string[] = []
    if (typeof rec.offset === 'number') extras.push(`offset: ${rec.offset}`)
    if (typeof rec.limit === 'number') extras.push(`limit: ${rec.limit}`)
    const suffix = extras.length > 0 ? ` (${extras.join(', ')})` : ''
    const tokens: CommandToken[] = [{ text: pathText, kind: 'plain' }]
    if (suffix) tokens.push({ text: suffix, kind: 'operator' })
    return {
      prefix: 'read',
      tokens,
    }
  }

  if ((lower === 'edit' || lower === 'write') && rec) {
    const p = getStringField(rec, ['path', 'file_path', 'filePath'])
    const pathText = p ? normalizePath(p) : formatJson(part.args)
    return {
      prefix: lower,
      tokens: [{ text: pathText, kind: 'plain' }],
    }
  }

  if ((lower === 'grep' || lower === 'find') && rec) {
    const pattern = getStringField(rec, ['pattern'])
    const path = getStringField(rec, ['path'])
    const glob = getStringField(rec, ['glob'])
    const tokens: CommandToken[] = []

    if (pattern) {
      tokens.push({ text: pattern, kind: 'string' })
    }
    if (path) {
      const normalized = normalizePath(path)
      if (tokens.length > 0) tokens.push({ text: ' ', kind: 'plain' })
      tokens.push({ text: 'in ', kind: 'operator' })
      tokens.push({ text: normalized, kind: 'plain' })
    }
    if (glob) {
      const globText = `(${glob})`
      if (tokens.length > 0) tokens.push({ text: ' ', kind: 'plain' })
      tokens.push({ text: globText, kind: 'operator' })
    }
    if (tokens.length === 0) {
      const fallback = formatJson(part.args)
      return {
        prefix: lower,
        tokens: [{ text: fallback, kind: 'plain' }],
      }
    }
    return {
      prefix: lower,
      tokens,
    }
  }

  if (lower === 'ls' && rec) {
    const p = getStringField(rec, ['path'])
    const pathText = p ? normalizePath(p) : '.'
    return {
      prefix: 'ls',
      tokens: [{ text: pathText, kind: 'plain' }],
    }
  }

  const body = rec ? JSON.stringify(rec, null, 2) : formatJson(part.args)
  return {
    prefix: part.name,
    tokens: [{ text: body, kind: 'plain' }],
  }
}

function copyText(key: string, text: string): void {
  if (!text) return
  void navigator.clipboard?.writeText(text).then(() => {
    copiedKey.value = key
    const existing = copyTimers.get(key)
    if (existing) clearTimeout(existing)
    const timer = setTimeout(() => {
      if (copiedKey.value === key) {
        copiedKey.value = null
      }
      copyTimers.delete(key)
    }, 1500)
    copyTimers.set(key, timer)
  })
}

function stepKey(part: ActivityPart, idx: number): string {
  return part.type === 'tool' ? `tool:${part.callId}:${idx}` : `thinking:${idx}`
}

function toggleStep(key: string): void {
  expandedSteps.value = {
    ...expandedSteps.value,
    [key]: !expandedSteps.value[key],
  }
}

const renderedSteps = computed<RenderedStep[]>(() => {
  if (!isOpen.value) return []

  const lastIdx = props.parts.length - 1
  return props.parts.map((part, idx): RenderedStep => {
    const key = stepKey(part, idx)
    const isExpanded = Boolean(expandedSteps.value[key])

    if (part.type === 'thinking') {
      return {
        kind: 'thinking',
        key,
        isActive: props.active && idx === lastIdx,
        isExpanded,
        preview: singleLine(part.text),
        text: part.text,
      }
    }

    const argsRecord = asArgsRecord(part.args)
    return {
      kind: 'tool',
      key,
      copyKey: `${key}:result`,
      isActive: props.active && part.status === 'running',
      isExpanded,
      status: part.status,
      meta: getToolMeta(part.name),
      summary: extractToolSummary(part, argsRecord),
      durationText: part.durationMs !== null ? formatDuration(part.durationMs) : '',
      header: isExpanded ? formatToolHeaderTokens(part, argsRecord) : null,
      resultText: isExpanded ? formatToolResult(part.result, part.status === 'error') : '',
    }
  })
})

const toolActionPhrases = computed(() => {
  const seen = new Set<string>()
  const phrases: string[] = []
  for (const part of props.parts) {
    if (part.type === 'tool') {
      const phrase = getToolMeta(part.name).categoryPhrase
      if (!seen.has(phrase)) {
        seen.add(phrase)
        phrases.push(phrase)
      }
    }
  }
  return phrases
})

const hasToolParts = computed(() => props.parts.some((p) => p.type === 'tool'))

const headerTitle = computed(() => {
  const actions = toolActionPhrases.value
  const last = props.parts[props.parts.length - 1]

  if (props.active) {
    const runningTool = [...props.parts]
      .reverse()
      .find((p): p is ToolCallPart => p.type === 'tool' && p.status === 'running')

    let currentPhrase = ''
    if (runningTool) {
      currentPhrase = getToolMeta(runningTool.name).runningPhrase
    } else if (last?.type === 'thinking') {
      currentPhrase = hasToolParts.value ? '正在思考下一步' : '正在思考'
    } else {
      currentPhrase = hasToolParts.value ? '正在处理' : '正在思考'
    }

    if (actions.length === 0) return currentPhrase
    return `${actions.join('、')}，${currentPhrase}`
  }

  if (elapsedSeconds.value !== null) {
    const dur = formatSecondsDuration(elapsedSeconds.value)
    if (!hasToolParts.value) return `已完成思考 · 耗时 ${dur}`
    return actions.length > 0
      ? `已完成 · 耗时 ${dur} · ${actions.join('、')}`
      : `已完成 · 耗时 ${dur}`
  }

  if (!hasToolParts.value) return '已完成思考'
  return actions.length > 0
    ? `已执行 ${props.parts.length} 步 · ${actions.join('、')}`
    : `已执行 ${props.parts.length} 步`
})

const headerPreviewText = computed(() => {
  const last = props.parts[props.parts.length - 1]
  if (!last) return ''
  if (last.type === 'thinking') {
    return singleLine(last.text)
  }
  return extractToolSummary(last).text
})

function updateScrollShadows(): void {
  const el = listEl.value
  if (!el) {
    canScrollTop.value = false
    canScrollBottom.value = false
    return
  }
  canScrollTop.value = el.scrollTop > 2
  canScrollBottom.value = el.scrollHeight - el.scrollTop - el.clientHeight > 2
}

function handleListScroll(): void {
  const el = listEl.value
  if (!el) return
  const distanceToBottom = el.scrollHeight - el.scrollTop - el.clientHeight
  pinnedToBottom.value = distanceToBottom <= SCROLL_BOTTOM_PIN_THRESHOLD
  updateScrollShadows()
}

function scrollToBottom(): void {
  const el = listEl.value
  if (!el) return
  el.scrollTop = el.scrollHeight
  updateScrollShadows()
}

function handleOpenChange(next: boolean): void {
  isOpen.value = next
  if (next) {
    void nextTick(() => {
      if (props.active && pinnedToBottom.value) {
        scrollToBottom()
      } else {
        updateScrollShadows()
      }
    })
  }
}

watch(
  () => props.active,
  (active, wasActive) => {
    if (active && !wasActive) {
      startedAt.value = Date.now()
      elapsedSeconds.value = null
      if (isOpen.value) {
        pinnedToBottom.value = true
        void nextTick(() => {
          scrollToBottom()
        })
      }
    } else if (!active && wasActive) {
      if (startedAt.value !== null) {
        elapsedSeconds.value = Math.max(1, Math.round((Date.now() - startedAt.value) / 1000))
      }
    }
  },
)

const lastThinkingLength = computed(() => {
  const last = props.parts[props.parts.length - 1]
  return last?.type === 'thinking' ? last.text.length : 0
})

watch(
  () => [props.parts.length, lastThinkingLength.value],
  () => {
    if (!isOpen.value) return
    void nextTick(() => {
      if (props.active && pinnedToBottom.value) {
        scrollToBottom()
      } else {
        updateScrollShadows()
      }
    })
  },
)
</script>

<template>
  <Collapsible
    :open="isOpen"
    :class="[
      'w-full min-w-0',
      hasFollowingContent ? 'border-b border-border/50 pb-2.5' : '',
    ]"
    @update:open="handleOpenChange"
  >
    <CollapsibleTrigger
      class="group flex w-full min-w-0 items-center gap-1.5 py-0.5 text-left text-[13px] leading-5 text-muted-foreground transition-colors hover:text-foreground focus-visible:outline-none"
    >
      <span class="flex size-4 shrink-0 items-center justify-center">
        <ChevronDownIcon
          class="size-3.5 transition-transform duration-150"
          :class="isOpen ? 'rotate-180' : ''"
        />
      </span>
      <span
        class="shrink-0 truncate max-w-[70%]"
        :class="active ? 'shimmer font-medium' : ''"
      >
        {{ headerTitle }}
      </span>
      <template v-if="headerPreviewText">
        <span class="shrink-0 text-muted-foreground/45">·</span>
        <span class="min-w-0 flex-1 truncate text-muted-foreground/70">
          {{ headerPreviewText }}
        </span>
      </template>
    </CollapsibleTrigger>

    <CollapsibleContent>
      <div class="relative mt-1">
        <div
          v-show="canScrollTop"
          aria-hidden="true"
          class="pointer-events-none absolute inset-x-0 top-0 z-10 h-6 bg-gradient-to-b from-background via-background/80 to-transparent"
        />

        <div
          ref="list"
          class="max-h-72 overflow-y-auto scrollbar-thin space-y-0.5 pr-1"
          @scroll="handleListScroll"
        >
          <div
            v-for="step in renderedSteps"
            :key="step.key"
            class="min-w-0"
          >
            <button
              type="button"
              class="group/step flex w-full min-w-0 items-center gap-1.5 rounded-sm py-0.5 text-left text-[13px] leading-6 text-muted-foreground transition-colors hover:text-foreground focus-visible:outline-none"
              :aria-expanded="step.isExpanded"
              @click="toggleStep(step.key)"
            >
              <span class="flex size-4 shrink-0 items-center justify-center">
                <ChevronDownIcon
                  v-if="step.isExpanded"
                  class="size-3.5 text-muted-foreground"
                />
                <Spinner
                  v-else-if="step.kind === 'tool' && step.status === 'running'"
                  class="size-3.5 text-muted-foreground"
                />
                <template v-else-if="step.kind === 'tool' && step.status === 'error'">
                  <XCircleIcon class="size-3.5 text-destructive/80 group-hover/step:hidden" />
                  <ChevronRightIcon class="hidden size-3.5 group-hover/step:block" />
                </template>
                <template v-else>
                  <BrainIcon
                    v-if="step.kind === 'thinking'"
                    class="size-3.5 text-muted-foreground/75 group-hover/step:hidden"
                  />
                  <component
                    :is="step.meta.icon"
                    v-else
                    class="size-3.5 text-muted-foreground/75 group-hover/step:hidden"
                  />
                  <ChevronRightIcon class="hidden size-3.5 group-hover/step:block" />
                </template>
              </span>

              <template v-if="step.kind === 'thinking'">
                <span
                  class="shrink-0"
                  :class="step.isActive ? 'shimmer font-medium' : ''"
                >
                  思考
                </span>
                <template v-if="step.preview">
                  <span class="shrink-0 text-muted-foreground/45">·</span>
                  <span class="min-w-0 flex-1 truncate text-muted-foreground/75">
                    {{ step.preview }}
                  </span>
                </template>
              </template>

              <template v-else>
                <span
                  class="shrink-0"
                  :class="
                    step.status === 'error'
                      ? 'text-destructive/85'
                      : step.isActive
                        ? 'shimmer font-medium'
                        : ''
                  "
                >
                  {{ step.meta.label }}
                </span>
                <template v-if="step.summary.text">
                  <span class="shrink-0 text-muted-foreground/45">·</span>
                  <span
                    class="min-w-0 flex-1 truncate text-muted-foreground/80"
                    :class="
                      step.summary.isPath
                        ? 'underline decoration-muted-foreground/30 underline-offset-2'
                        : ''
                    "
                  >
                    {{ step.summary.text }}
                  </span>
                </template>
                <span
                  v-if="step.durationText"
                  class="ml-auto shrink-0 pl-2 text-[11px] tabular-nums text-muted-foreground/55"
                >
                  {{ step.durationText }}
                </span>
              </template>
            </button>

            <div
              v-if="step.isExpanded && step.kind === 'thinking'"
              class="ml-6 mt-1 mb-2 border-l-2 border-border/70 pl-3 py-0.5 text-xs leading-relaxed text-muted-foreground whitespace-pre-wrap break-words"
            >
              {{ step.text }}
            </div>

            <div
              v-else-if="step.isExpanded && step.kind === 'tool' && step.header"
              class="group/tool-card ml-5 mt-1.5 mb-2.5 overflow-hidden rounded-xl border border-border/80 bg-background shadow-[0_1px_2px_rgba(0,0,0,0.03)]"
            >
              <div class="flex items-start gap-2.5 px-3.5 py-2.5">
                <div class="flex min-w-0 flex-1 items-start gap-2 font-mono text-[12.5px] leading-5">
                  <span class="shrink-0 select-none text-muted-foreground">
                    {{ step.header.prefix }}
                  </span>
                  <span class="min-w-0 flex-1 whitespace-pre-wrap break-all">
                    <span
                      v-for="(tok, tIdx) in step.header.tokens"
                      :key="tIdx"
                      :class="tokenClass(tok.kind)"
                    >{{ tok.text }}</span>
                  </span>
                </div>

                <button
                  v-if="step.resultText"
                  type="button"
                  class="mt-0.5 shrink-0 cursor-pointer rounded p-0.5 text-muted-foreground opacity-0 transition-opacity hover:text-foreground group-hover/tool-card:opacity-100 focus-visible:opacity-100"
                  :class="copiedKey === step.copyKey ? 'opacity-100' : ''"
                  :aria-label="copiedKey === step.copyKey ? '已复制' : '复制结果'"
                  @click.stop="copyText(step.copyKey, step.resultText)"
                >
                  <CheckIcon
                    v-if="copiedKey === step.copyKey"
                    class="size-3.5 text-emerald-600"
                  />
                  <CopyIcon v-else class="size-3.5" />
                </button>
              </div>

              <div
                v-if="step.resultText || step.status === 'running'"
                class="border-t border-border/60 bg-background"
              >
                <pre
                  v-if="step.resultText"
                  class="max-h-72 overflow-y-auto scrollbar-thin px-3.5 py-2.5 font-mono text-[12.5px] leading-5 whitespace-pre-wrap break-words"
                  :class="step.status === 'error' ? 'text-destructive' : 'text-foreground'"
                >{{ step.resultText }}</pre>

                <div
                  v-else
                  class="px-3.5 py-2.5 font-mono text-xs text-muted-foreground/70"
                >
                  正在执行中…
                </div>
              </div>
            </div>
          </div>
        </div>

        <div
          v-show="canScrollBottom"
          aria-hidden="true"
          class="pointer-events-none absolute inset-x-0 bottom-0 z-10 h-6 bg-gradient-to-t from-background via-background/80 to-transparent"
        />
      </div>
    </CollapsibleContent>
  </Collapsible>
</template>

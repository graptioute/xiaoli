<script lang="ts" setup>
import { computed, nextTick, onMounted, onUnmounted, ref, useTemplateRef } from 'vue'
import { ChevronUpIcon } from '@lucide/vue'
import { useMessageScroller, useMessageScrollerVisibility } from '@/components/ui/message-scroller'
import { Spinner } from '@/components/ui/spinner'
import { useSessionStore, useUiStore } from '@/stores'

type ConversationTurn = {
	index: number
	userMessageId: string
	userText: string
	assistantPreview: string
	createdAt: string
}

type NavItem =
	| { type: 'turn'; key: string; turn: ConversationTurn }
	| { type: 'group'; key: string; title: string; turns: ConversationTurn[] }

const RECENT_INDIVIDUAL_COUNT = 10
const GROUP_THRESHOLD = 12
const MAX_GROUPS = 5
const TARGET_GROUP_SIZE = 8
const CLOSE_DELAY_MS = 140
const POPOVER_MARGIN_Y = 12

const sessionStore = useSessionStore()
const uiStore = useUiStore()
const { scrollToMessage } = useMessageScroller()
const visibility = useMessageScrollerVisibility()

const rootRef = useTemplateRef<HTMLElement>('root')
const popoverRef = useTemplateRef<HTMLElement>('popover')

const scrollerWidth = ref(0)
const scrollerHeight = ref(0)
const hoveredKey = ref<string | null>(null)
const anchorCenterY = ref(0)
const popoverTop = ref(POPOVER_MARGIN_Y)

let resizeObserver: ResizeObserver | null = null
let closeTimer: ReturnType<typeof setTimeout> | null = null

function singleLine(text: string): string {
	return text.replace(/\s+/g, ' ').trim()
}

function toPlainPreview(markdown: string): string {
	return markdown
		.slice(0, 1000)
		.replace(/```[\s\S]*?```/g, ' [代码] ')
		.replace(/`([^`]+)`/g, '$1')
		.replace(/!\[([^\]]*)\]\([^)]+\)/g, '$1')
		.replace(/\[([^\]]+)\]\([^)]+\)/g, '$1')
		.replace(/^#{1,6}\s+/gm, '')
		.replace(/[*_~>-]+/g, ' ')
		.replace(/\s+/g, ' ')
		.trim()
		.slice(0, 200)
}

function formatTime(iso: string): string {
	const d = new Date(iso)
	if (Number.isNaN(d.getTime())) return ''
	return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`
}

function formatDateLabel(iso: string): string {
	const d = new Date(iso)
	if (Number.isNaN(d.getTime())) return ''
	const weekdays = ['周日', '周一', '周二', '周三', '周四', '周五', '周六']
	return `${d.getMonth() + 1}月${d.getDate()}日${weekdays[d.getDay()] ?? ''}`
}

function formatGroupMeta(turns: ConversationTurn[]): string {
	const first = turns[0]
	const last = turns[turns.length - 1]
	if (!first || !last) return `${turns.length} 轮`

	const firstDate = formatDateLabel(first.createdAt)
	const lastDate = formatDateLabel(last.createdAt)
	const firstTime = formatTime(first.createdAt)
	const lastTime = formatTime(last.createdAt)

	if (!firstDate) return `${turns.length} 轮`
	if (firstDate === lastDate) {
		return `${firstDate}, ${firstTime} – ${lastTime} · ${turns.length} 轮`
	}
	return `${firstDate} ${firstTime} – ${lastDate} ${lastTime} · ${turns.length} 轮`
}

const turns = computed<ConversationTurn[]>(() => {
	const list = sessionStore.activeMessages
	const result: ConversationTurn[] = []
	let current: ConversationTurn | null = null
	let assistantTexts: string[] = []
	let assistantHasActivity = false
	let assistantStreaming = false

	const flush = () => {
		if (!current) return
		const joined = assistantTexts.join('\n').trim()
		if (joined) {
			current.assistantPreview = toPlainPreview(joined)
		} else if (assistantStreaming) {
			current.assistantPreview = '正在回复…'
		} else if (assistantHasActivity) {
			current.assistantPreview = '已执行思考与工具调用'
		} else {
			current.assistantPreview = ''
		}
		result.push(current)
		current = null
		assistantTexts = []
		assistantHasActivity = false
		assistantStreaming = false
	}

	for (const msg of list) {
		if (msg.role === 'user') {
			flush()
			current = {
				index: result.length + 1,
				userMessageId: msg.id,
				userText: singleLine(msg.text ?? '') || '（空消息）',
				assistantPreview: '',
				createdAt: msg.createdAt
			}
			continue
		}

		if (!current) continue
		if (msg.streaming) {
			assistantStreaming = true
			continue
		}
		for (const part of msg.parts ?? []) {
			if (part.type === 'text' && part.text.trim()) {
				assistantTexts.push(part.text)
			} else if (part.type === 'thinking' || part.type === 'tool') {
				assistantHasActivity = true
			}
		}
	}

	flush()
	return result
})

const navItems = computed<NavItem[]>(() => {
	const all = turns.value
	if (all.length <= GROUP_THRESHOLD) {
		return all.map((turn) => ({
			type: 'turn',
			key: `turn:${turn.userMessageId}`,
			turn
		}))
	}

	const splitIdx = all.length - RECENT_INDIVIDUAL_COUNT
	const older = all.slice(0, splitIdx)
	const recent = all.slice(splitIdx)

	const groupCount = Math.min(MAX_GROUPS, Math.max(1, Math.ceil(older.length / TARGET_GROUP_SIZE)))
	const baseSize = Math.floor(older.length / groupCount)
	const remainder = older.length % groupCount

	const items: NavItem[] = []
	let offset = 0
	for (let i = 0; i < groupCount; i++) {
		const size = baseSize + (i < remainder ? 1 : 0)
		const slice = older.slice(offset, offset + size)
		offset += size
		const first = slice[0]
		const last = slice[slice.length - 1]
		if (first && last) {
			items.push({
				type: 'group',
				key: `group:${first.userMessageId}:${last.userMessageId}`,
				title: `第 ${first.index} – ${last.index} 轮对话`,
				turns: slice
			})
		}
	}

	for (const turn of recent) {
		items.push({
			type: 'turn',
			key: `turn:${turn.userMessageId}`,
			turn
		})
	}

	return items
})

const activeTurnId = computed<string | null>(() => {
	const anchorId = visibility.value.currentAnchorId
	if (anchorId && turns.value.some((t) => t.userMessageId === anchorId)) {
		return anchorId
	}

	const visibleSet = new Set(visibility.value.visibleMessageIds)
	const visibleTurn = turns.value.find((t) => visibleSet.has(t.userMessageId))
	if (visibleTurn) {
		return visibleTurn.userMessageId
	}

	return turns.value[0]?.userMessageId ?? null
})

const activeItem = computed<NavItem | null>(() => {
	if (!hoveredKey.value) return null
	return navItems.value.find((item) => item.key === hoveredKey.value) ?? null
})

const showRail = computed(() => {
	if (turns.value.length < 2 || scrollerWidth.value <= 0) return false
	const contentWidth = Math.min(uiStore.chatWidth, Math.max(0, scrollerWidth.value - 40))
	const leftGutter = (scrollerWidth.value - contentWidth) / 2
	return leftGutter >= 36
})

function isGroupActive(item: Extract<NavItem, { type: 'group' }>): boolean {
	return activeTurnId.value !== null && item.turns.some((t) => t.userMessageId === activeTurnId.value)
}

function clearCloseTimer(): void {
	if (closeTimer !== null) {
		clearTimeout(closeTimer)
		closeTimer = null
	}
}

function scheduleClose(): void {
	clearCloseTimer()
	closeTimer = setTimeout(() => {
		hoveredKey.value = null
		closeTimer = null
	}, CLOSE_DELAY_MS)
}

function clampPopoverTop(desiredTop: number, height: number): number {
	const maxTop = Math.max(POPOVER_MARGIN_Y, scrollerHeight.value - height - POPOVER_MARGIN_Y)
	return Math.round(Math.min(maxTop, Math.max(POPOVER_MARGIN_Y, desiredTop)))
}

function updatePopoverPosition(item: NavItem): void {
	const estimatedHeight = item.type === 'turn' ? 140 : Math.min(340, 76 + item.turns.length * 32)
	popoverTop.value = clampPopoverTop(anchorCenterY.value - estimatedHeight / 2, estimatedHeight)

	void nextTick(() => {
		const el = popoverRef.value
		if (!el || hoveredKey.value !== item.key) return
		const actualHeight = el.offsetHeight
		if (actualHeight > 0) {
			popoverTop.value = clampPopoverTop(anchorCenterY.value - actualHeight / 2, actualHeight)
		}
	})
}

function onItemEnter(item: NavItem, event: MouseEvent | FocusEvent): void {
	clearCloseTimer()
	const target = event.currentTarget as HTMLElement | null
	const parentRect = rootRef.value?.parentElement?.getBoundingClientRect()
	if (target && parentRect) {
		const rect = target.getBoundingClientRect()
		anchorCenterY.value = rect.top + rect.height / 2 - parentRect.top
	}
	hoveredKey.value = item.key
	updatePopoverPosition(item)
}

function jumpToTurn(messageId: string): void {
	clearCloseTimer()
	hoveredKey.value = null
	scrollToMessage(messageId, {
		align: 'start',
		behavior: 'smooth',
		scrollMargin: 24
	})
}

function handleLoadOlder(): void {
	void sessionStore.loadOlderMessages()
}

function measureParent(): void {
	const parent = rootRef.value?.parentElement
	if (!parent) return
	scrollerWidth.value = parent.clientWidth
	scrollerHeight.value = parent.clientHeight
}

onMounted(() => {
	measureParent()
	const parent = rootRef.value?.parentElement
	if (parent && typeof ResizeObserver !== 'undefined') {
		resizeObserver = new ResizeObserver(() => {
			measureParent()
		})
		resizeObserver.observe(parent)
	}
})

onUnmounted(() => {
	clearCloseTimer()
	resizeObserver?.disconnect()
	resizeObserver = null
})
</script>

<template>
	<div
		ref="root"
		aria-label="对话快速导航"
		class="pointer-events-none absolute inset-y-0 left-0 z-30 hidden md:block"
	>
		<template v-if="showRail">
			<nav
				class="pointer-events-auto absolute top-1/2 left-2.5 flex -translate-y-1/2 flex-col items-center gap-0.5 py-1.5"
				@mouseleave="scheduleClose"
			>
				<button
					v-if="sessionStore.activeHasMore"
					:disabled="sessionStore.loadingOlderMessages"
					aria-label="加载更早消息"
					class="mb-0.5 flex size-4 cursor-pointer items-center justify-center rounded-full text-muted-foreground/55 transition-colors hover:bg-muted hover:text-foreground disabled:cursor-default disabled:opacity-60"
					title="加载更早消息"
					type="button"
					@click="handleLoadOlder"
				>
					<Spinner v-if="sessionStore.loadingOlderMessages" class="size-3"/>
					<ChevronUpIcon v-else class="size-3.5"/>
				</button>

				<button
					v-for="item in navItems"
					:key="item.key"
					:aria-current="
						item.type === 'turn'
							? item.turn.userMessageId === activeTurnId
								? 'true'
								: undefined
							: isGroupActive(item)
								? 'true'
								: undefined
					"
					:aria-label="
						item.type === 'turn'
							? `跳转到第 ${item.turn.index} 轮：${item.turn.userText}`
							: `${item.title}`
					"
					:class="item.type === 'group' ? 'h-5' : 'h-3.5'"
					class="group/nav-item flex w-4 cursor-pointer items-center justify-center outline-none"
					type="button"
					@click="
						item.type === 'turn'
							? jumpToTurn(item.turn.userMessageId)
							: onItemEnter(item, $event)
					"
					@focus="onItemEnter(item, $event)"
					@mouseenter="onItemEnter(item, $event)"
				>
					<span
						v-if="item.type === 'group'"
						:class="
							isGroupActive(item)
								? 'bg-foreground'
								: hoveredKey === item.key
									? 'bg-foreground/65'
									: 'bg-foreground/20 group-hover/nav-item:bg-foreground/65'
						"
						class="h-3.5 w-[4px] rounded-full transition-colors duration-150"
					/>
					<span
						v-else
						:class="
							item.turn.userMessageId === activeTurnId
								? 'bg-foreground'
								: hoveredKey === item.key
									? 'bg-foreground/65'
									: 'bg-foreground/20 group-hover/nav-item:bg-foreground/65'
						"
						class="size-[6px] rounded-full transition-colors duration-150"
					/>
				</button>
			</nav>

			<div
				v-if="activeItem"
				ref="popover"
				:style="{ top: `${popoverTop}px` }"
				class="pointer-events-auto absolute left-7 pl-2.5"
				@mouseenter="clearCloseTimer"
				@mouseleave="scheduleClose"
			>
				<button
					v-if="activeItem.type === 'turn'"
					class="w-72 cursor-pointer rounded-2xl border border-border/75 bg-background/98 p-3.5 text-left shadow-[0_8px_28px_-4px_rgba(0,0,0,0.09),0_2px_8px_-2px_rgba(0,0,0,0.04)] backdrop-blur-sm transition-colors hover:border-border"
					type="button"
					@click="jumpToTurn(activeItem.turn.userMessageId)"
				>
					<div class="line-clamp-2 text-[13.5px] font-semibold leading-snug text-foreground">
						{{ activeItem.turn.userText }}
					</div>
					<div
						v-if="activeItem.turn.assistantPreview"
						class="mt-1.5 line-clamp-3 text-xs leading-relaxed text-muted-foreground"
					>
						{{ activeItem.turn.assistantPreview }}
					</div>
					<div
						class="mt-2.5 flex items-center justify-between text-[11px] tabular-nums text-muted-foreground/75"
					>
						<span>第 {{ activeItem.turn.index }} / {{ turns.length }} 轮</span>
						<span>{{ formatTime(activeItem.turn.createdAt) }}</span>
					</div>
				</button>

				<div
					v-else
					class="w-80 overflow-hidden rounded-2xl border border-border/75 bg-background/98 shadow-[0_8px_28px_-4px_rgba(0,0,0,0.09),0_2px_8px_-2px_rgba(0,0,0,0.04)] backdrop-blur-sm"
				>
					<div class="px-4 pt-3.5 pb-2.5">
						<div class="text-[13.5px] font-semibold leading-snug text-foreground">
							{{ activeItem.title }}
						</div>
						<div class="mt-1 text-[11.5px] tabular-nums text-muted-foreground">
							{{ formatGroupMeta(activeItem.turns) }}
						</div>
					</div>
					<div class="max-h-64 overflow-y-auto scrollbar-thin space-y-0.5 px-2 pb-2.5">
						<button
							v-for="turn in activeItem.turns"
							:key="turn.userMessageId"
							:class="
								turn.userMessageId === activeTurnId
									? 'bg-muted/70 font-medium text-foreground'
									: 'text-foreground/85 hover:bg-muted/50 hover:text-foreground'
							"
							class="flex w-full cursor-pointer items-baseline gap-2.5 rounded-lg px-2 py-1.5 text-left text-[12.5px] leading-5 transition-colors"
							type="button"
							@click="jumpToTurn(turn.userMessageId)"
						>
							<span class="shrink-0 text-[11.5px] tabular-nums text-muted-foreground/80">
								{{ formatTime(turn.createdAt) }}
							</span>
							<span class="min-w-0 flex-1 truncate">{{ turn.userText }}</span>
						</button>
					</div>
				</div>
			</div>
		</template>
	</div>
</template>

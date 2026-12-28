<script lang="ts" setup>
import { computed, onUnmounted, ref } from 'vue'
import { AlertCircleIcon, CheckIcon, CopyIcon } from '@lucide/vue'
import type { AssistantPart, ChatMessage } from '@/api/types.ts'
import StreamingMarkdown from '@/components/StreamingMarkdown.vue'
import { Alert, AlertDescription } from '@/components/ui/alert'
import { Avatar, AvatarFallback } from '@/components/ui/avatar'
import { Badge } from '@/components/ui/badge'
import { Bubble, BubbleContent } from '@/components/ui/bubble'
import { Button } from '@/components/ui/button'
import { Message, MessageAvatar, MessageContent, MessageFooter } from '@/components/ui/message'
import { Spinner } from '@/components/ui/spinner'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { useModelStore, useUiStore, useWorkspaceFilesStore, useWorkspaceStore } from '@/stores'
import type { WorkspaceFileLinkTarget } from '@/utils/fileLinks.ts'
import AssistantActivityGroup, { type ActivityPart } from './AssistantActivityGroup.vue'

const props = defineProps<{
	message: ChatMessage
}>()

const modelStore = useModelStore()
const uiStore = useUiStore()
const workspaceStore = useWorkspaceStore()
const workspaceFilesStore = useWorkspaceFilesStore()

function handleOpenWorkspaceFile(target: WorkspaceFileLinkTarget): void {
	const workspaceId = workspaceStore.activeWorkspaceId
	if (!workspaceId) return
	uiStore.openSidePanel()
	void workspaceFilesStore.openFileTab(workspaceId, target.path, {
		lineStart: target.lineStart,
		lineEnd: target.lineEnd
	})
}

const copied = ref(false)
let copyTimer: ReturnType<typeof setTimeout> | null = null

onUnmounted(() => {
	if (copyTimer !== null) {
		clearTimeout(copyTimer)
	}
})

type DisplayBlock =
	| { type: 'activity'; key: string; parts: ActivityPart[] }
	| { type: 'text'; key: string; part: Extract<AssistantPart, { type: 'text' }> }
	| { type: 'error'; key: string; part: Extract<AssistantPart, { type: 'error' }> }

function hasRunningTool(parts: ActivityPart[]): boolean {
	return parts.some((p) => p.type === 'tool' && p.status === 'running')
}

const displayBlocks = computed<DisplayBlock[]>(() => {
	const blocks: DisplayBlock[] = []
	const rawParts = props.message.parts ?? []

	for (let i = 0; i < rawParts.length; i++) {
		const part = rawParts[i]
		if (!part) continue

		if (part.type === 'thinking' || part.type === 'tool') {
			const prev = blocks[blocks.length - 1]
			if (prev && prev.type === 'activity') {
				prev.parts.push(part)
			} else {
				blocks.push({
					type: 'activity',
					key: `activity-${i}`,
					parts: [part]
				})
			}
		} else if (part.type === 'text') {
			blocks.push({
				type: 'text',
				key: `text-${i}`,
				part
			})
		} else if (part.type === 'error') {
			blocks.push({
				type: 'error',
				key: `error-${i}`,
				part
			})
		}
	}

	return blocks
})

const showStreamingTextCursor = computed(() => {
	if (!props.message.streaming || displayBlocks.value.length === 0) return false
	const last = displayBlocks.value[displayBlocks.value.length - 1]
	return last?.type === 'text'
})

const assistantModelLabel = computed(() =>
	modelStore.resolveDisplayName(props.message.provider, props.message.model)
)

const fullAssistantText = computed(() =>
	(props.message.parts ?? [])
		.filter((p): p is { type: 'text'; text: string } => p.type === 'text')
		.map((p) => p.text)
		.join('\n\n')
		.trim()
)

function copyAssistantText(): void {
	if (!fullAssistantText.value) return
	void navigator.clipboard?.writeText(fullAssistantText.value).then(() => {
		copied.value = true
		if (copyTimer !== null) clearTimeout(copyTimer)
		copyTimer = setTimeout(() => {
			copied.value = false
			copyTimer = null
		}, 1500)
	})
}

</script>

<template>
	<Message :align="message.role === 'user' ? 'end' : 'start'">
		<template v-if="message.role === 'user'">
			<MessageContent>
				<Bubble align="end" variant="tinted">
					<BubbleContent>
						<div class="whitespace-pre-wrap break-words">{{ message.text }}</div>
					</BubbleContent>
				</Bubble>
			</MessageContent>
		</template>

		<template v-else>
			<MessageAvatar class="size-7 self-start mt-0.5 border bg-secondary">
				<Avatar class="size-7">
					<AvatarFallback class="bg-secondary text-primary font-bold">荔</AvatarFallback>
				</Avatar>
			</MessageAvatar>

			<MessageContent>
				<Bubble class="w-full max-w-full" variant="ghost">
					<BubbleContent class="w-full space-y-2.5">
						<template v-for="(block, blockIdx) in displayBlocks" :key="block.key">
							<AssistantActivityGroup
								v-if="block.type === 'activity'"
								:active="hasRunningTool(block.parts) || (Boolean(message.streaming) && blockIdx === displayBlocks.length - 1)"
								:has-following-content="blockIdx < displayBlocks.length - 1"
								:parts="block.parts"
							/>

							<StreamingMarkdown
								v-else-if="block.type === 'text'"
								:content="block.part.text"
								:streaming="Boolean(message.streaming) && blockIdx === displayBlocks.length - 1"
								@open-file="handleOpenWorkspaceFile"
							/>

							<Alert v-else-if="block.type === 'error'" variant="destructive">
								<AlertCircleIcon/>
								<AlertDescription>{{ block.part.message }}</AlertDescription>
							</Alert>
						</template>

						<div
							v-if="message.streaming && (!message.parts || message.parts.length === 0)"
							class="flex items-center gap-1.5 pt-0.5 text-[13px] text-muted-foreground"
						>
							<Spinner class="size-3.5 text-muted-foreground"/>
							<span class="shimmer">正在思考…</span>
						</div>

						<div v-else-if="showStreamingTextCursor" class="pt-0.5">
							<span class="streaming-cursor"/>
						</div>
					</BubbleContent>
				</Bubble>

				<MessageFooter
					v-if="message.aborted || (!message.streaming && (fullAssistantText || assistantModelLabel))"
					class="px-0 gap-2"
				>
					<Badge
						v-if="message.aborted"
						class="border-amber-200 bg-amber-50 text-amber-700 dark:border-amber-800 dark:bg-amber-950/50 dark:text-amber-400"
						variant="outline"
					>
						已停止生成
					</Badge>

					<Tooltip v-if="!message.streaming && fullAssistantText">
						<TooltipTrigger as-child>
							<Button
								:aria-label="copied ? '已复制' : '复制回复'"
								size="icon-xs"
								type="button"
								variant="ghost"
								@click="copyAssistantText"
							>
								<CheckIcon v-if="copied" class="text-emerald-600"/>
								<CopyIcon v-else/>
							</Button>
						</TooltipTrigger>
						<TooltipContent>{{ copied ? '已复制' : '复制完整回复' }}</TooltipContent>
					</Tooltip>

					<span
						v-if="!message.streaming && assistantModelLabel"
						class="text-[11px] text-muted-foreground/80"
					>
						{{ assistantModelLabel }}
					</span>
				</MessageFooter>
			</MessageContent>
		</template>
	</Message>
</template>

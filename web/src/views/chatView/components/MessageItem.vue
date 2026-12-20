<script lang="ts" setup>
import {computed, onUnmounted, ref} from 'vue'
import {AlertCircleIcon, CheckIcon, CopyIcon} from '@lucide/vue'
import type {ChatMessage} from '@/api/types.ts'
import MarkdownCodeBlock from '@/components/MarkdownCodeBlock.vue'
import {Alert, AlertDescription} from '@/components/ui/alert'
import {Avatar, AvatarFallback} from '@/components/ui/avatar'
import {Badge} from '@/components/ui/badge'
import {Bubble, BubbleContent} from '@/components/ui/bubble'
import {Button} from '@/components/ui/button'
import {Message, MessageAvatar, MessageContent, MessageFooter,} from '@/components/ui/message'
import {Spinner} from '@/components/ui/spinner'
import {Tooltip, TooltipContent, TooltipTrigger} from '@/components/ui/tooltip'
import {parseMarkdownBlocks} from '@/utils/markdown.ts'
import AssistantActivityGroup, {type ActivityPart} from './AssistantActivityGroup.vue'

const props = defineProps<{
	message: ChatMessage
}>()

const copied = ref(false)
let copyTimer: ReturnType<typeof setTimeout> | null = null

onUnmounted(() => {
	if (copyTimer !== null) {
		clearTimeout(copyTimer)
	}
})

type DisplayBlock =
	| { type: 'activity'; key: string; parts: ActivityPart[]; hasRunningTool: boolean }
	| { type: 'text'; key: string; text: string }
	| { type: 'error'; key: string; message: string }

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
				if (part.type === 'tool' && part.status === 'running') {
					prev.hasRunningTool = true
				}
			} else {
				blocks.push({
					type: 'activity',
					key: `activity-${i}`,
					parts: [part],
					hasRunningTool: part.type === 'tool' && part.status === 'running',
				})
			}
		} else if (part.type === 'text') {
			blocks.push({
				type: 'text',
				key: `text-${i}`,
				text: part.text,
			})
		} else if (part.type === 'error') {
			blocks.push({
				type: 'error',
				key: `error-${i}`,
				message: part.message,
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

const fullAssistantText = computed(() =>
	(props.message.parts ?? [])
		.filter((p): p is { type: 'text'; text: string } => p.type === 'text')
		.map((p) => p.text)
		.join('\n\n')
		.trim(),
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
								:parts="block.parts"
								:active="block.hasRunningTool || (Boolean(message.streaming) && blockIdx === displayBlocks.length - 1)"
								:has-following-content="blockIdx < displayBlocks.length - 1"
							/>

							<div v-else-if="block.type === 'text'" class="space-y-2">
								<template
									v-for="(mdBlock, mdIdx) in parseMarkdownBlocks(block.text)"
									:key="mdIdx"
								>
									<div
										v-if="mdBlock.type === 'html'"
										class="md-body"
										v-html="mdBlock.html"
									/>
									<MarkdownCodeBlock
										v-else
										:code="mdBlock.code"
										:lang="mdBlock.lang"
									/>
								</template>
							</div>

							<Alert v-else-if="block.type === 'error'" variant="destructive">
								<AlertCircleIcon/>
								<AlertDescription>{{ block.message }}</AlertDescription>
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
					v-if="message.aborted || (!message.streaming && fullAssistantText)"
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
                variant="ghost"
                size="icon-xs"
                type="button"
                :aria-label="copied ? '已复制' : '复制回复'"
                @click="copyAssistantText"
              >
                <CheckIcon v-if="copied" class="text-emerald-600" />
                <CopyIcon v-else />
              </Button>
            </TooltipTrigger>
            <TooltipContent>{{ copied ? '已复制' : '复制完整回复' }}</TooltipContent>
          </Tooltip>
        </MessageFooter>
      </MessageContent>
    </template>
  </Message>
</template>

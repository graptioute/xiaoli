<script lang="ts" setup>
import { computed, ref } from 'vue'
import { ArchiveRestoreIcon, SquareIcon } from '@lucide/vue'
import { Button } from '@/components/ui/button'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { useSessionCatalogStore, useSessionChatStore } from '@/stores'
import MessageComposerBox from './MessageComposerBox.vue'
import QueuedMessagesCard from './QueuedMessagesCard.vue'

const catalogStore = useSessionCatalogStore()
const chatStore = useSessionChatStore()

const draftText = ref('')

const canSend = computed(() =>
	Boolean(draftText.value.trim() && !chatStore.sendingMessage)
)

const showStopOnly = computed(
	() => catalogStore.isActiveSessionBusy && !draftText.value.trim() && !chatStore.sendingMessage
)

const submitLabel = computed(() =>
	catalogStore.isActiveSessionBusy ? '加入待发送队列' : '发送消息'
)

async function handleSend(): Promise<void> {
	const text = draftText.value.trim()
	if (!text || !catalogStore.activeSession || chatStore.sendingMessage) return

	if (catalogStore.isActiveSessionBusy) {
		chatStore.enqueueMessage(text)
		draftText.value = ''
		return
	}

	draftText.value = ''
	try {
		await chatStore.sendMessage(text, 'new')
	} catch {
		// 错误状态已由 store 写入 error / assistant error part
	}
}
</script>

<template>
	<footer
		v-if="catalogStore.activeSession"
		class="w-full shrink-0 bg-background px-3.5 pb-6 pt-1 md:px-6"
	>
		<div
			v-if="catalogStore.activeSession.archivedAt"
			class="mx-auto flex max-w-[var(--chat-max-width,56rem)] items-center justify-between gap-3 rounded-[20px] border border-border/75 bg-muted/45 px-4 py-3"
		>
      <span class="text-xs text-muted-foreground">
        该会话已归档，取消归档后可继续发送消息。
      </span>
			<Button
				size="sm"
				type="button"
				variant="outline"
				@click="catalogStore.unarchiveSession(catalogStore.activeSession.id)"
			>
				<ArchiveRestoreIcon/>
				<span>取消归档</span>
			</Button>
		</div>

		<div v-else class="space-y-2.5">
			<QueuedMessagesCard/>

			<MessageComposerBox
				v-model="draftText"
				:can-submit="canSend"
				:hide-submit="showStopOnly"
				:submit-label="submitLabel"
				:submitting="chatStore.sendingMessage"
				placeholder="输入消息…"
				@submit="handleSend"
			>
				<template #actions-after>
					<Tooltip v-if="catalogStore.isActiveSessionBusy && !chatStore.sendingMessage">
						<TooltipTrigger as-child>
							<Button
								aria-label="停止生成"
								class="size-8 rounded-full bg-muted text-destructive hover:bg-muted/80 hover:text-destructive"
								size="icon-sm"
								type="button"
								variant="ghost"
								@click="chatStore.abortActiveSession"
							>
								<SquareIcon class="size-3.5 fill-current"/>
							</Button>
						</TooltipTrigger>
						<TooltipContent>停止生成</TooltipContent>
					</Tooltip>
				</template>
			</MessageComposerBox>
		</div>
	</footer>
</template>

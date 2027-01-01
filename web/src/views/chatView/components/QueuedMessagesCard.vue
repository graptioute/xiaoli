<script lang="ts" setup>
import { nextTick, ref, watch } from 'vue'
import {
	ArrowRightIcon,
	CheckIcon,
	ChevronDownIcon,
	FileIcon,
	ImageIcon,
	PencilIcon,
	Trash2Icon,
	XIcon
} from '@lucide/vue'
import { Button } from '@/components/ui/button'
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from '@/components/ui/collapsible'
import { Input } from '@/components/ui/input'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import {
	type QueuedMessageItem,
	useSessionCatalogStore,
	useSessionChatStore
} from '@/stores'

const catalogStore = useSessionCatalogStore()
const chatStore = useSessionChatStore()

const isOpen = ref(true)
const editingId = ref<string | null>(null)
const editingText = ref('')

watch(
	() => chatStore.activePendingQueue.length,
	(nextLen, prevLen) => {
		if (nextLen > prevLen) {
			isOpen.value = true
		}
	}
)

watch(
	() => chatStore.activePendingQueue,
	(list) => {
		if (editingId.value && !list.some((item) => item.id === editingId.value)) {
			editingId.value = null
			editingText.value = ''
		}
	}
)

function startEdit(item: QueuedMessageItem): void {
	editingId.value = item.id
	editingText.value = item.text
	void nextTick(() => {
		const input = document.querySelector<HTMLInputElement>('[data-queue-edit-input]')
		input?.focus()
		input?.select()
	})
}

function cancelEdit(): void {
	editingId.value = null
	editingText.value = ''
}

function saveEdit(itemId: string): void {
	const trimmed = editingText.value.trim()
	if (!trimmed) {
		cancelEdit()
		return
	}
	chatStore.updateQueuedMessage(itemId, trimmed)
	editingId.value = null
	editingText.value = ''
}

function handleEditKeydown(event: KeyboardEvent, itemId: string): void {
	if (event.isComposing || event.keyCode === 229) {
		return
	}
	if (event.key === 'Enter') {
		event.preventDefault()
		saveEdit(itemId)
	} else if (event.key === 'Escape') {
		event.preventDefault()
		cancelEdit()
	}
}

function handleSendNow(itemId: string): void {
	void chatStore.sendQueuedNow(itemId).catch(() => {
		// 错误已写入 catalogStore.error
	})
}
</script>

<template>
	<Collapsible
		v-if="chatStore.activePendingQueue.length > 0"
		v-model:open="isOpen"
		class="mx-auto w-full max-w-[var(--chat-max-width,56rem)] overflow-hidden rounded-[20px] border border-border/75 bg-background shadow-[0_2px_12px_-4px_rgba(0,0,0,0.05)]"
	>
		<CollapsibleTrigger
			class="flex w-full cursor-pointer items-center justify-between gap-2 px-4 py-3 text-left transition-colors hover:bg-muted/25"
		>
			<div class="flex min-w-0 items-center gap-2">
				<span class="shrink-0 text-sm font-medium text-foreground">待发送消息</span>
				<span
					class="inline-flex h-5 min-w-5 shrink-0 items-center justify-center rounded-full bg-muted px-1.5 text-xs font-medium text-muted-foreground tabular-nums"
				>
          {{ chatStore.activePendingQueue.length }}
        </span>
				<span class="truncate text-xs text-muted-foreground">
          {{
						catalogStore.isActiveSessionBusy
							? '将在 Agent 完成当前工作后发送'
							: '点击右侧箭头立即发送'
					}}
        </span>
			</div>

			<ChevronDownIcon
				:class="isOpen ? 'rotate-0' : '-rotate-90'"
				class="size-4 shrink-0 text-muted-foreground transition-transform duration-200"
			/>
		</CollapsibleTrigger>

		<CollapsibleContent>
			<div class="divide-y divide-border/50 pb-1.5">
				<div
					v-for="item in chatStore.activePendingQueue"
					:key="item.id"
					class="flex items-center justify-between gap-3 px-4 py-2"
				>
					<template v-if="editingId === item.id">
						<Input
							v-model="editingText"
							class="h-8 min-w-0 flex-1 rounded-lg border-border/80 bg-background px-2.5 text-sm shadow-none focus-visible:border-foreground/30 focus-visible:ring-0"
							data-queue-edit-input
							type="text"
							@keydown="handleEditKeydown($event, item.id)"
						/>
						<div class="flex shrink-0 items-center gap-0.5">
							<Tooltip>
								<TooltipTrigger as-child>
									<Button
										aria-label="保存修改"
										class="size-7 rounded-md text-muted-foreground hover:text-foreground"
										size="icon-xs"
										type="button"
										variant="ghost"
										@click="saveEdit(item.id)"
									>
										<CheckIcon class="size-3.5"/>
									</Button>
								</TooltipTrigger>
								<TooltipContent>保存</TooltipContent>
							</Tooltip>
							<Tooltip>
								<TooltipTrigger as-child>
									<Button
										aria-label="取消编辑"
										class="size-7 rounded-md text-muted-foreground hover:text-foreground"
										size="icon-xs"
										type="button"
										variant="ghost"
										@click="cancelEdit"
									>
										<XIcon class="size-3.5"/>
									</Button>
								</TooltipTrigger>
								<TooltipContent>取消</TooltipContent>
							</Tooltip>
						</div>
					</template>

					<template v-else>
						<div class="min-w-0 flex-1 space-y-1">
							<div
								v-if="item.attachments && item.attachments.length > 0"
								class="flex flex-wrap items-center gap-1"
							>
								<span
									v-for="att in item.attachments"
									:key="att.id"
									class="inline-flex max-w-44 items-center gap-1 rounded-md border border-border/70 bg-muted/50 px-1.5 py-0.5 text-[11px] text-muted-foreground"
								>
									<ImageIcon v-if="att.kind === 'image'" class="size-3 shrink-0"/>
									<FileIcon v-else class="size-3 shrink-0"/>
									<span class="truncate">{{ att.name }}</span>
								</span>
							</div>
							<p
								v-if="item.text"
								class="whitespace-pre-wrap break-words text-sm text-foreground line-clamp-3"
							>
								{{ item.text }}
							</p>
						</div>
						<div class="flex shrink-0 items-center gap-0.5">
							<Tooltip>
								<TooltipTrigger as-child>
									<Button
										:aria-label="catalogStore.isActiveSessionBusy ? '立即插话发送' : '立即发送'"
										class="size-7 rounded-md text-muted-foreground hover:text-foreground"
										size="icon-xs"
										type="button"
										variant="ghost"
										@click="handleSendNow(item.id)"
									>
										<ArrowRightIcon class="size-3.5"/>
									</Button>
								</TooltipTrigger>
								<TooltipContent>
									{{ catalogStore.isActiveSessionBusy ? '立即插话发送' : '立即发送' }}
								</TooltipContent>
							</Tooltip>

							<Tooltip>
								<TooltipTrigger as-child>
									<Button
										aria-label="编辑"
										class="size-7 rounded-md text-muted-foreground hover:text-foreground"
										size="icon-xs"
										type="button"
										variant="ghost"
										@click="startEdit(item)"
									>
										<PencilIcon class="size-3.5"/>
									</Button>
								</TooltipTrigger>
								<TooltipContent>编辑</TooltipContent>
							</Tooltip>

							<Tooltip>
								<TooltipTrigger as-child>
									<Button
										aria-label="删除"
										class="size-7 rounded-md text-muted-foreground hover:text-destructive"
										size="icon-xs"
										type="button"
										variant="ghost"
										@click="chatStore.removeQueuedMessage(item.id)"
									>
										<Trash2Icon class="size-3.5"/>
									</Button>
								</TooltipTrigger>
								<TooltipContent>删除</TooltipContent>
							</Tooltip>
						</div>
					</template>
				</div>
			</div>
		</CollapsibleContent>
	</Collapsible>
</template>

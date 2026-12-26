<script lang="ts" setup>
import { computed, watch } from 'vue'
import { AlertCircleIcon, FolderPlusIcon, XIcon } from '@lucide/vue'
import type { SseConnectionState } from '@/composables/realtime'
import ChatComposer from './ChatComposer.vue'
import ChatHeader from './ChatHeader.vue'
import ChatQuickNav from './ChatQuickNav.vue'
import ChatWidthRails from './ChatWidthRails.vue'
import MessageItem from './MessageItem.vue'
import NewSessionPanel from './NewSessionPanel.vue'
import { Alert, AlertDescription } from '@/components/ui/alert'
import { Button } from '@/components/ui/button'
import { Empty, EmptyContent, EmptyDescription, EmptyHeader, EmptyMedia, EmptyTitle } from '@/components/ui/empty'
import {
	MessageScroller,
	MessageScrollerButton,
	MessageScrollerContent,
	MessageScrollerItem,
	MessageScrollerProvider,
	MessageScrollerViewport
} from '@/components/ui/message-scroller'
import { Spinner } from '@/components/ui/spinner'
import {
	useSessionCatalogStore,
	useSessionChatStore,
	useUiStore,
	useWorkspaceStore
} from '@/stores'

defineProps<{
	connectionState: SseConnectionState
}>()

const emit = defineEmits<{
	(e: 'reconnect'): void
}>()

const workspaceStore = useWorkspaceStore()
const catalogStore = useSessionCatalogStore()
const chatStore = useSessionChatStore()
const uiStore = useUiStore()

const TOP_LOAD_THRESHOLD = 80
const TOP_ERROR_RESET_THRESHOLD = 160

const isNewSessionMode = computed(
	() =>
		!workspaceStore.loadingWorkspaces &&
		!catalogStore.loadingSessions &&
		workspaceStore.workspaces.length > 0 &&
		!catalogStore.activeSession
)

let lastScrollTop: number | null = null
let blockedAtTopSessionId: string | null = null

watch(
	() => [catalogStore.activeSessionId, chatStore.isActiveSessionLoaded],
	() => {
		lastScrollTop = null
		blockedAtTopSessionId = null
	}
)

async function triggerLoadOlder(sessionId: string): Promise<void> {
	const ok = await chatStore.loadOlderMessages(sessionId)
	if (!ok && catalogStore.activeSessionId === sessionId && chatStore.activeHasMore) {
		blockedAtTopSessionId = sessionId
	}
}

function handleViewportScroll(event: Event): void {
	const el = event.currentTarget
	if (!(el instanceof HTMLElement)) return

	const scrollTop = el.scrollTop

	const prevScrollTop = lastScrollTop
	lastScrollTop = scrollTop

	const sessionId = catalogStore.activeSessionId
	if (!sessionId || !chatStore.isActiveSessionLoaded) return

	if (blockedAtTopSessionId === sessionId && scrollTop > TOP_ERROR_RESET_THRESHOLD) {
		blockedAtTopSessionId = null
	}

	if (
		!chatStore.activeHasMore ||
		chatStore.loadingOlderMessages ||
		chatStore.loadingMessages ||
		blockedAtTopSessionId === sessionId
	) {
		return
	}

	const maxScroll = el.scrollHeight - el.clientHeight
	if (maxScroll <= 0) return

	const scrollingUp = prevScrollTop !== null ? scrollTop < prevScrollTop : maxScroll > TOP_LOAD_THRESHOLD && scrollTop <= 8

	if (scrollTop <= TOP_LOAD_THRESHOLD && scrollingUp) {
		void triggerLoadOlder(sessionId)
	}
}

function handleViewportWheel(event: WheelEvent): void {
	if (event.deltaY >= 0) return
	const el = event.currentTarget
	if (!(el instanceof HTMLElement)) return

	const sessionId = catalogStore.activeSessionId
	if (
		!sessionId ||
		!chatStore.isActiveSessionLoaded ||
		!chatStore.activeHasMore ||
		chatStore.loadingOlderMessages ||
		chatStore.loadingMessages ||
		blockedAtTopSessionId === sessionId
	) {
		return
	}

	if (el.scrollTop <= TOP_LOAD_THRESHOLD) {
		void triggerLoadOlder(sessionId)
	}
}
</script>

<template>
	<div
		:style="{ '--chat-max-width': `${uiStore.chatWidth}px` }"
		class="flex flex-1 min-w-0 min-h-0 flex-col overflow-hidden"
	>
		<template v-if="isNewSessionMode">
			<div v-if="catalogStore.error" class="px-4 md:px-5 pt-3 shrink-0">
				<Alert class="pr-10" variant="destructive">
					<AlertCircleIcon/>
					<AlertDescription>{{ catalogStore.error }}</AlertDescription>
					<Button
						aria-label="关闭提示"
						class="absolute top-2.5 right-2.5 text-destructive hover:bg-destructive/10 hover:text-destructive"
						size="icon-xs"
						type="button"
						variant="ghost"
						@click="catalogStore.clearError()"
					>
						<XIcon/>
					</Button>
				</Alert>
			</div>

			<NewSessionPanel/>
		</template>

		<template v-else>
			<ChatHeader :connection-state="connectionState" @reconnect="emit('reconnect')"/>

			<div v-if="catalogStore.error" class="px-4 md:px-5 pt-3 shrink-0">
				<Alert class="pr-10" variant="destructive">
					<AlertCircleIcon/>
					<AlertDescription>{{ catalogStore.error }}</AlertDescription>
					<Button
						aria-label="关闭提示"
						class="absolute top-2.5 right-2.5 text-destructive hover:bg-destructive/10 hover:text-destructive"
						size="icon-xs"
						type="button"
						variant="ghost"
						@click="catalogStore.clearError()"
					>
						<XIcon/>
					</Button>
				</Alert>
			</div>

			<div class="relative flex-1 min-h-0">
				<ChatWidthRails v-if="catalogStore.activeSession"/>
				<MessageScrollerProvider
					:key="`${catalogStore.activeSessionId ?? 'no-session'}:${chatStore.isActiveSessionLoaded ? 'ready' : 'loading'}`"
					:anchor-new-messages="false"
					auto-scroll
					default-scroll-position="end"
				>
					<MessageScroller>
						<div
							v-if="catalogStore.activeSession"
							aria-hidden="true"
							class="pointer-events-none absolute inset-x-0 top-0 z-10 h-10 bg-linear-to-b from-background via-background/80 to-transparent"
						/>

						<div
							v-if="catalogStore.activeSession && chatStore.loadingOlderMessages"
							aria-live="polite"
							class="pointer-events-none absolute top-2.5 left-1/2 z-20 -translate-x-1/2 flex items-center gap-1.5 rounded-full border border-border/70 bg-background/90 px-3 py-1 text-xs text-muted-foreground shadow-xs backdrop-blur-sm"
							role="status"
						>
							<Spinner class="size-3.5 text-muted-foreground"/>
							<span>正在加载更早消息…</span>
						</div>

						<MessageScrollerViewport
							class="px-3.5 md:px-5 pt-8 pb-10"
							@scroll="handleViewportScroll"
							@wheel="handleViewportWheel"
						>
							<MessageScrollerContent class="mx-auto w-full max-w-(--chat-max-width,56rem) gap-6">
								<div
									v-if="workspaceStore.loadingWorkspaces || catalogStore.loadingSessions"
									class="max-w-xl mx-auto mt-16 flex items-center justify-center gap-2 text-sm text-muted-foreground"
								>
									<Spinner class="text-primary"/>
									<span>正在加载工作区…</span>
								</div>

								<div
									v-else-if="workspaceStore.workspaces.length === 0"
									class="max-w-lg mx-auto mt-12 w-full"
								>
									<Empty class="border bg-card shadow-xs">
										<EmptyHeader>
											<EmptyMedia class="bg-primary/10 text-primary" variant="icon">
												<FolderPlusIcon/>
											</EmptyMedia>
											<EmptyTitle>欢迎使用小荔</EmptyTitle>
											<EmptyDescription>
												请先创建一个工作区，用来管理项目代码目录与对话会话。
											</EmptyDescription>
										</EmptyHeader>
										<EmptyContent>
											<Button type="button" @click="uiStore.openCreateWorkspace()">
												<FolderPlusIcon/>
												<span>新建工作区</span>
											</Button>
										</EmptyContent>
									</Empty>
								</div>

								<div
									v-else-if="
                  catalogStore.activeSession &&
                  chatStore.loadingMessages &&
                  !chatStore.isActiveSessionLoaded
                "
									class="max-w-xl mx-auto mt-16 flex items-center justify-center gap-2 text-sm text-muted-foreground"
								>
									<Spinner class="text-primary"/>
									<span>正在加载历史对话…</span>
								</div>

								<template v-else>
									<MessageScrollerItem
										v-for="msg in chatStore.activeMessages"
										:key="msg.id"
										:message-id="msg.id"
										:scroll-anchor="msg.role === 'user'"
									>
										<MessageItem :message="msg"/>
									</MessageScrollerItem>
								</template>
							</MessageScrollerContent>
						</MessageScrollerViewport>

						<div
							v-if="catalogStore.activeSession"
							aria-hidden="true"
							class="pointer-events-none absolute inset-x-0 bottom-0 z-10 h-14 bg-linear-to-t from-background via-background/80 to-transparent"
						/>

						<ChatQuickNav v-if="catalogStore.activeSession && chatStore.isActiveSessionLoaded"/>

						<MessageScrollerButton
							class="z-20 rounded-full border shadow-sm data-[direction=end]:bottom-2"/>
					</MessageScroller>
				</MessageScrollerProvider>
			</div>

			<ChatComposer/>
		</template>
	</div>
</template>

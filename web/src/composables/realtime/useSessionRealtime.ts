import { storeToRefs } from 'pinia'
import { computed, type MaybeRefOrGetter, toValue } from 'vue'
import { useSessionCatalogStore } from '../../stores/session/catalog/catalogStore.ts'
import { useSessionChatStore } from '../../stores/session/chat/chatStore.ts'
import { bindRealtimeHandlers } from './bindRealtimeHandlers.ts'
import { useSessionEvents } from './useSessionEvents.ts'
import { useUserEvents } from './useUserEvents.ts'

/**
 * 双通道 SSE 实时同步编排 composable。
 *
 * 将会话明细流（`useSessionEvents`）、用户级生命周期流（`useUserEvents`）及双通道去重
 * 收拢到同一处，使视图组件和 Pinia Store 均无需关心底层 SSE 接线细节。
 */
export function useSessionRealtime(enabled: MaybeRefOrGetter<boolean> = true) {
	const catalogStore = useSessionCatalogStore()
	const chatStore = useSessionChatStore()
	const { activeSessionId } = storeToRefs(catalogStore)

	const realtime = bindRealtimeHandlers({ catalogStore, chatStore })

	const { connectionState, reconnect, isSessionStreamOpen } = useSessionEvents(
		activeSessionId,
		realtime.detailHandlers
	)

	useUserEvents(
		computed(() => Boolean(toValue(enabled))),
		{
			onSessionStatus: (data) =>
				realtime.handleUserSessionStatus(data, {
					hasOpenStream: isSessionStreamOpen(data.sessionId)
				}),
			onSessionTitle: realtime.handleUserSessionTitle,
			onSessionModel: realtime.handleUserSessionModel,
			onSessionPermission: realtime.handleUserSessionPermission,
			onSessionApproval: realtime.handleUserSessionApproval,
			onReconnected: () => {
				void catalogStore.refreshWorkspacesWithActiveRuns(isSessionStreamOpen)
			}
		}
	)

	return {
		connectionState,
		reconnect
	}
}

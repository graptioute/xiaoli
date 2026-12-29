<script lang="ts" setup>
import { onMounted } from 'vue'
import AdminPermissionModal from './components/modal/AdminPermissionModal.vue'
import ChangePasswordModal from './components/modal/ChangePasswordModal.vue'
import ChatPanel from './components/ChatPanel.vue'
import CreateWorkspaceModal from './components/modal/CreateWorkspaceModal.vue'
import RenameSessionModal from './components/modal/RenameSessionModal.vue'
import SidebarPanel from './components/SidebarPanel.vue'
import WorkspaceSidePanel from './components/sidePanel/WorkspaceSidePanel.vue'
import { SidebarInset, SidebarProvider } from '@/components/ui/sidebar'
import { useSessionRealtime } from '@/composables/realtime'
import { useAuthStore, useModelStore, useSessionCatalogStore, useUiStore, useWorkspaceStore } from '@/stores'

const authStore = useAuthStore()
const modelStore = useModelStore()
const catalogStore = useSessionCatalogStore()
const workspaceStore = useWorkspaceStore()
const uiStore = useUiStore()

const { connectionState, reconnect } = useSessionRealtime(() => Boolean(authStore.user))

onMounted(async () => {
	if (authStore.user) {
		await Promise.all([
			modelStore.loadModels(),
			catalogStore.loadPermissionPolicy(),
			catalogStore.bootstrapWorkspaces()
		])
	}
})
</script>

<template>
	<SidebarProvider class="h-full min-h-0 overflow-hidden">
		<SidebarPanel/>

		<SidebarInset class="min-w-0 h-full max-h-full overflow-hidden flex flex-row">
			<ChatPanel :connection-state="connectionState" @reconnect="reconnect"/>
			<Transition name="side-panel">
				<WorkspaceSidePanel v-if="uiStore.sidePanelOpen && workspaceStore.activeWorkspaceId"/>
			</Transition>
		</SidebarInset>

		<CreateWorkspaceModal/>
		<RenameSessionModal/>
		<ChangePasswordModal/>
		<AdminPermissionModal/>
	</SidebarProvider>
</template>

<style scoped>
.side-panel-enter-active,
.side-panel-leave-active {
	transition: transform 220ms cubic-bezier(0.22, 1, 0.36, 1),
		opacity 180ms ease;
	will-change: transform, opacity;
}

.side-panel-leave-active {
	pointer-events: none;
}

.side-panel-enter-from,
.side-panel-leave-to {
	transform: translate3d(100%, 0, 0);
	opacity: 0;
}

@media (min-width: 48rem) {
	.side-panel-enter-active,
	.side-panel-leave-active {
		transition: width 220ms cubic-bezier(0.22, 1, 0.36, 1),
			opacity 180ms ease;
		will-change: width, opacity;
	}

	.side-panel-enter-from,
	.side-panel-leave-to {
		width: 0;
		transform: none;
		opacity: 0;
	}
}

@media (prefers-reduced-motion: reduce) {
	.side-panel-enter-active,
	.side-panel-leave-active {
		transition: none;
	}
}
</style>

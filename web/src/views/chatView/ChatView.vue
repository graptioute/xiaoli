<script lang="ts" setup>
import { onMounted } from 'vue'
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
			<WorkspaceSidePanel v-if="uiStore.sidePanelOpen && workspaceStore.activeWorkspaceId"/>
		</SidebarInset>

		<CreateWorkspaceModal/>
		<RenameSessionModal/>
		<ChangePasswordModal/>
	</SidebarProvider>
</template>

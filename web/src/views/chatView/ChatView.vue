<script setup lang="ts">
import { storeToRefs } from 'pinia'
import { onMounted } from 'vue'
import ChangePasswordModal from './components/ChangePasswordModal.vue'
import ChatPanel from './components/ChatPanel.vue'
import CreateWorkspaceModal from './components/CreateWorkspaceModal.vue'
import RenameSessionModal from './components/RenameSessionModal.vue'
import SidebarPanel from './components/SidebarPanel.vue'
import { SidebarInset, SidebarProvider } from '@/components/ui/sidebar'
import { useSessionEvents } from '@/composables/useSessionEvents.ts'
import { useAuthStore, useSessionStore } from '@/stores'

const authStore = useAuthStore()
const sessionStore = useSessionStore()
const { activeSessionId } = storeToRefs(sessionStore)

const { connectionState, reconnect } = useSessionEvents(activeSessionId, {
  onSnapshot: sessionStore.handleSnapshot,
  onStatus: sessionStore.handleStatus,
  onAssistantDelta: sessionStore.handleAssistantDelta,
  onThinkingDelta: sessionStore.handleThinkingDelta,
  onToolStart: sessionStore.handleToolStart,
  onToolUpdate: sessionStore.handleToolUpdate,
  onToolEnd: sessionStore.handleToolEnd,
  onQueue: sessionStore.handleQueue,
  onTitle: sessionStore.handleTitle,
  onError: sessionStore.handleError,
  onDone: sessionStore.handleDone,
})

onMounted(async () => {
  if (authStore.user) {
    sessionStore.setUserContext(authStore.user.id)
    await sessionStore.bootstrapWorkspaces()
  }
})
</script>

<template>
  <SidebarProvider class="h-full min-h-0 overflow-hidden">
    <SidebarPanel />

    <SidebarInset class="min-w-0 h-full max-h-full overflow-hidden flex flex-col">
      <ChatPanel :connection-state="connectionState" @reconnect="reconnect" />
    </SidebarInset>

    <CreateWorkspaceModal />
    <RenameSessionModal />
    <ChangePasswordModal />
  </SidebarProvider>
</template>

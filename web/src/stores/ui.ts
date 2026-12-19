import { defineStore } from 'pinia'
import { ref } from 'vue'

export type RenameSessionTarget = {
  id: string
  title: string
}

export const useUiStore = defineStore('ui', () => {
  const createWorkspaceOpen = ref(false)
  const changePasswordOpen = ref(false)
  const renamingSession = ref<RenameSessionTarget | null>(null)

  function openCreateWorkspace(): void {
    createWorkspaceOpen.value = true
  }

  function closeCreateWorkspace(): void {
    createWorkspaceOpen.value = false
  }

  function openChangePassword(): void {
    changePasswordOpen.value = true
  }

  function closeChangePassword(): void {
    changePasswordOpen.value = false
  }

  function openRenameSession(session: RenameSessionTarget): void {
    renamingSession.value = session
  }

  function closeRenameSession(): void {
    renamingSession.value = null
  }

  function reset(): void {
    createWorkspaceOpen.value = false
    changePasswordOpen.value = false
    renamingSession.value = null
  }

  return {
    createWorkspaceOpen,
    changePasswordOpen,
    renamingSession,
    openCreateWorkspace,
    closeCreateWorkspace,
    openChangePassword,
    closeChangePassword,
    openRenameSession,
    closeRenameSession,
    reset,
  }
})

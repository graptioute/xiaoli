import { createPinia } from 'pinia'
import { useSessionStore } from './session.ts'
import { useUiStore } from './ui.ts'
import { useWorkspaceStore } from './workspace.ts'

export const pinia = createPinia()

export function resetAllStores(): void {
  useSessionStore(pinia).reset()
  useWorkspaceStore(pinia).reset()
  useUiStore(pinia).reset()
}

export { useAuthStore } from './auth.ts'
export { useSessionStore, type QueuedMessageItem } from './session.ts'
export { useUiStore } from './ui.ts'
export { useWorkspaceStore } from './workspace.ts'

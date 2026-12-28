import { createPinia } from 'pinia'
import { useWorkspaceFilesStore } from './files/workspaceFilesStore.ts'
import { useModelStore } from './model.ts'
import { useSessionCatalogStore, useSessionChatStore } from './session/index.ts'
import { useUiStore } from './ui.ts'
import { useWorkspaceStore } from './workspace.ts'

export const pinia = createPinia()

export function resetAllStores(): void {
	useSessionChatStore(pinia).reset()
	useSessionCatalogStore(pinia).reset()
	useWorkspaceFilesStore(pinia).reset()
	useWorkspaceStore(pinia).reset()
	useModelStore(pinia).reset()
	useUiStore(pinia).reset()
}

export { useAuthStore } from './auth.ts'
export { useModelStore } from './model.ts'
export {
	useSessionCatalogStore,
	useSessionChatStore,
	type QueuedMessageItem,
	type SessionRuntime
} from './session/index.ts'
export { useUiStore } from './ui.ts'
export { useWorkspaceFilesStore } from './files/workspaceFilesStore.ts'
export { useWorkspaceStore } from './workspace.ts'

import { defineStore } from 'pinia'
import { computed, ref } from 'vue'
import * as workspacesApi from '@/api/workspaces.ts'
import type { CreateWorkspaceInput } from '@/api/workspaces.ts'
import type { WorkspaceView } from '@/api/types.ts'

export const useWorkspaceStore = defineStore('workspace', () => {
  const workspaces = ref<WorkspaceView[]>([])
  const activeWorkspaceId = ref<string | null>(null)
  const loadingWorkspaces = ref(false)

  const activeWorkspace = computed(
    () => workspaces.value.find((w) => w.id === activeWorkspaceId.value) ?? null,
  )

  function setActiveWorkspace(workspaceId: string | null): void {
    activeWorkspaceId.value = workspaceId
  }

  async function loadWorkspaces(): Promise<WorkspaceView[]> {
    loadingWorkspaces.value = true
    try {
      const list = await workspacesApi.listWorkspaces()
      workspaces.value = list
      if (list.length === 0) {
        activeWorkspaceId.value = null
      }
      return list
    } finally {
      loadingWorkspaces.value = false
    }
  }

  async function createWorkspace(input: CreateWorkspaceInput): Promise<WorkspaceView> {
    const ws = await workspacesApi.createWorkspace(input)
    workspaces.value = [ws, ...workspaces.value]
    activeWorkspaceId.value = ws.id
    return ws
  }

  function reset(): void {
    workspaces.value = []
    activeWorkspaceId.value = null
    loadingWorkspaces.value = false
  }

  return {
    workspaces,
    activeWorkspaceId,
    activeWorkspace,
    loadingWorkspaces,
    setActiveWorkspace,
    loadWorkspaces,
    createWorkspace,
    reset,
  }
})

import { defineStore } from 'pinia'
import { ref } from 'vue'
import type { WorkspaceFileContent, WorkspaceFileEntry } from '../../api/types.ts'
import * as workspaceFilesApi from '../../api/workspaceFiles.ts'
import {
	FILES_TAB_ID,
	getFileName,
	makeFileTabId,
	normalizeRelativePath,
	resolveNextActiveTabAfterClose
} from './utils.ts'

export type DirLoadStatus = 'idle' | 'loading' | 'ready' | 'error'

export type FileTabLoadState =
	| { status: 'loading' }
	| { status: 'ready'; file: WorkspaceFileContent }
	| { status: 'error'; message: string }

export type FileLineHighlight = {
	start: number
	end: number
	nonce: number
}

export type WorkspaceFileTab = {
	id: string
	path: string
	name: string
	state: FileTabLoadState
	highlight: FileLineHighlight | null
}

export type WorkspaceFilesState = {
	currentPath: string
	showHidden: boolean
	dirStatus: DirLoadStatus
	dirExists: boolean
	dirError: string | null
	entries: WorkspaceFileEntry[]
	activeTabId: string
	openTabs: WorkspaceFileTab[]
}

function createEmptyWorkspaceFilesState(): WorkspaceFilesState {
	return {
		currentPath: '',
		showHidden: false,
		dirStatus: 'idle',
		dirExists: true,
		dirError: null,
		entries: [],
		activeTabId: FILES_TAB_ID,
		openTabs: []
	}
}

function getErrorMessage(error: unknown, fallback: string): string {
	return error instanceof Error && error.message ? error.message : fallback
}

export const useWorkspaceFilesStore = defineStore('workspaceFiles', () => {
	const byWorkspace = ref<Record<string, WorkspaceFilesState>>({})
	const dirSeqByWorkspace = new Map<string, number>()
	const tabSeqByKey = new Map<string, number>()
	let highlightNonce = 0

	function getOrCreateState(workspaceId: string): WorkspaceFilesState {
		if (!byWorkspace.value[workspaceId]) {
			byWorkspace.value[workspaceId] = createEmptyWorkspaceFilesState()
		}
		return byWorkspace.value[workspaceId]
	}

	function nextDirSeq(workspaceId: string): number {
		const next = (dirSeqByWorkspace.get(workspaceId) ?? 0) + 1
		dirSeqByWorkspace.set(workspaceId, next)
		return next
	}

	function nextTabSeq(workspaceId: string, tabId: string): number {
		const key = `${workspaceId}:${tabId}`
		const next = (tabSeqByKey.get(key) ?? 0) + 1
		tabSeqByKey.set(key, next)
		return next
	}

	async function fetchDir(workspaceId: string, path: string): Promise<void> {
		const state = getOrCreateState(workspaceId)
		const normalized = normalizeRelativePath(path)
		const seq = nextDirSeq(workspaceId)
		const includeHidden = state.showHidden

		state.currentPath = normalized
		state.dirStatus = 'loading'
		state.dirError = null

		try {
			const listing = await workspaceFilesApi.listWorkspaceFiles(workspaceId, normalized, {
				includeHidden
			})
			if (dirSeqByWorkspace.get(workspaceId) !== seq) {
				return
			}
			const latest = getOrCreateState(workspaceId)
			latest.currentPath = listing.path
			latest.dirExists = listing.exists
			latest.entries = listing.entries
			latest.dirStatus = 'ready'
			latest.dirError = null
		} catch (error) {
			if (dirSeqByWorkspace.get(workspaceId) !== seq) {
				return
			}
			const latest = getOrCreateState(workspaceId)
			latest.dirStatus = 'error'
			latest.dirError = getErrorMessage(error, '加载目录失败')
		}
	}

	async function fetchFileTab(workspaceId: string, tabId: string, path: string): Promise<void> {
		const key = `${workspaceId}:${tabId}`
		const seq = nextTabSeq(workspaceId, tabId)

		const state = getOrCreateState(workspaceId)
		const tab = state.openTabs.find((item) => item.id === tabId)
		if (!tab) return
		tab.state = { status: 'loading' }

		try {
			const file = await workspaceFilesApi.getWorkspaceFileContent(workspaceId, path)
			if (tabSeqByKey.get(key) !== seq) {
				return
			}
			const latestTab = getOrCreateState(workspaceId).openTabs.find((item) => item.id === tabId)
			if (!latestTab) return
			latestTab.state = { status: 'ready', file }
		} catch (error) {
			if (tabSeqByKey.get(key) !== seq) {
				return
			}
			const latestTab = getOrCreateState(workspaceId).openTabs.find((item) => item.id === tabId)
			if (!latestTab) return
			latestTab.state = {
				status: 'error',
				message: getErrorMessage(error, '读取文件失败')
			}
		}
	}

	function getWorkspaceState(workspaceId: string): WorkspaceFilesState {
		return getOrCreateState(workspaceId)
	}

	async function ensureDirLoaded(workspaceId: string): Promise<void> {
		const state = getOrCreateState(workspaceId)
		if (state.dirStatus === 'idle') {
			await fetchDir(workspaceId, state.currentPath)
		}
	}

	async function navigateToDir(workspaceId: string, path: string): Promise<void> {
		await fetchDir(workspaceId, path)
	}

	async function refreshCurrentDir(workspaceId: string): Promise<void> {
		const state = getOrCreateState(workspaceId)
		await fetchDir(workspaceId, state.currentPath)
	}

	async function toggleShowHidden(workspaceId: string): Promise<void> {
		const state = getOrCreateState(workspaceId)
		state.showHidden = !state.showHidden
		await fetchDir(workspaceId, state.currentPath)
	}

	async function openFileTab(
		workspaceId: string,
		path: string,
		options?: { lineStart?: number; lineEnd?: number }
	): Promise<void> {
		const normalized = normalizeRelativePath(path)
		if (!normalized) return

		const nextHighlight: FileLineHighlight | null =
			options?.lineStart && options.lineStart > 0
				? {
					start: options.lineStart,
					end: Math.max(options.lineStart, options.lineEnd ?? options.lineStart),
					nonce: ++highlightNonce
				}
				: null

		const state = getOrCreateState(workspaceId)
		const tabId = makeFileTabId(normalized)
		const existing = state.openTabs.find((item) => item.id === tabId)
		if (existing) {
			state.activeTabId = tabId
			existing.highlight = nextHighlight
			return
		}

		state.openTabs.push({
			id: tabId,
			path: normalized,
			name: getFileName(normalized),
			state: { status: 'loading' },
			highlight: nextHighlight
		})
		state.activeTabId = tabId
		await fetchFileTab(workspaceId, tabId, normalized)
	}

	function activateTab(workspaceId: string, tabId: string): void {
		const state = getOrCreateState(workspaceId)
		if (tabId === FILES_TAB_ID || state.openTabs.some((item) => item.id === tabId)) {
			state.activeTabId = tabId
		}
	}

	function closeFileTab(workspaceId: string, tabId: string): void {
		if (tabId === FILES_TAB_ID) return
		const state = getOrCreateState(workspaceId)
		const nextActive = resolveNextActiveTabAfterClose(state.openTabs, tabId, state.activeTabId)
		state.openTabs = state.openTabs.filter((item) => item.id !== tabId)
		state.activeTabId = nextActive
		tabSeqByKey.delete(`${workspaceId}:${tabId}`)
	}

	async function refreshFileTab(workspaceId: string, tabId: string): Promise<void> {
		const tab = getOrCreateState(workspaceId).openTabs.find((item) => item.id === tabId)
		if (!tab) return
		await fetchFileTab(workspaceId, tabId, tab.path)
	}

	function reset(): void {
		byWorkspace.value = {}
		dirSeqByWorkspace.clear()
		tabSeqByKey.clear()
	}

	return {
		byWorkspace,
		getWorkspaceState,
		ensureDirLoaded,
		navigateToDir,
		refreshCurrentDir,
		toggleShowHidden,
		openFileTab,
		activateTab,
		closeFileTab,
		refreshFileTab,
		reset
	}
})

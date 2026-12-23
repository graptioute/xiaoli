import { defineStore } from 'pinia'
import { ref } from 'vue'

export const CHAT_WIDTH_STORAGE_KEY = 'xiaoli_chat_width'
export const CHAT_WIDTH_DEFAULT = 896
export const CHAT_WIDTH_MIN = 560
export const CHAT_WIDTH_MAX = 1280

export function clampChatWidth(value: number, maxLimit = CHAT_WIDTH_MAX): number {
	const effectiveMax = Math.max(CHAT_WIDTH_MIN, Math.min(CHAT_WIDTH_MAX, maxLimit))
	return Math.round(Math.min(effectiveMax, Math.max(CHAT_WIDTH_MIN, value)))
}

function loadInitialChatWidth(): number {
	if (typeof window !== 'undefined') {
		try {
			const saved = window.localStorage.getItem(CHAT_WIDTH_STORAGE_KEY)
			const parsed = saved ? Number.parseFloat(saved) : Number.NaN
			if (Number.isFinite(parsed)) {
				return clampChatWidth(parsed)
			}
		} catch {
			// ignore storage errors
		}
	}
	return CHAT_WIDTH_DEFAULT
}

export type RenameSessionTarget = {
	id: string
	title: string
}

export const useUiStore = defineStore('ui', () => {
	const createWorkspaceOpen = ref(false)
	const changePasswordOpen = ref(false)
	const renamingSession = ref<RenameSessionTarget | null>(null)
	const chatWidth = ref<number>(loadInitialChatWidth())
	const isResizingChatWidth = ref(false)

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

	function setChatWidth(value: number, maxLimit?: number): void {
		chatWidth.value = clampChatWidth(value, maxLimit)
	}

	function setIsResizingChatWidth(value: boolean): void {
		isResizingChatWidth.value = value
	}

	function persistChatWidth(): void {
		if (typeof window === 'undefined') return
		try {
			window.localStorage.setItem(CHAT_WIDTH_STORAGE_KEY, String(chatWidth.value))
		} catch {
			// ignore storage errors
		}
	}

	function resetChatWidth(): void {
		chatWidth.value = CHAT_WIDTH_DEFAULT
		persistChatWidth()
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
		chatWidth,
		isResizingChatWidth,
		openCreateWorkspace,
		closeCreateWorkspace,
		openChangePassword,
		closeChangePassword,
		openRenameSession,
		closeRenameSession,
		setChatWidth,
		setIsResizingChatWidth,
		persistChatWidth,
		resetChatWidth,
		reset
	}
})

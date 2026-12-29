import { defineStore } from 'pinia'
import { ref } from 'vue'

const CHAT_WIDTH_STORAGE_KEY = 'xiaoli_chat_width'
const CHAT_WIDTH_DEFAULT = 896
export const CHAT_WIDTH_MIN = 560
export const CHAT_WIDTH_MAX = 1280

const SIDE_PANEL_WIDTH_STORAGE_KEY = 'xiaoli_side_panel_width'
const SIDE_PANEL_WIDTH_DEFAULT = 440
export const SIDE_PANEL_WIDTH_MIN = 320
export const SIDE_PANEL_WIDTH_MAX = 760

function clampWidth(value: number, min: number, max: number, maxLimit = max): number {
	const effectiveMax = Math.max(min, Math.min(max, maxLimit))
	return Math.round(Math.min(effectiveMax, Math.max(min, value)))
}

function loadStoredWidth(key: string, fallback: number, min: number, max: number): number {
	if (typeof window !== 'undefined') {
		try {
			const saved = window.localStorage.getItem(key)
			const parsed = saved ? Number.parseFloat(saved) : Number.NaN
			if (Number.isFinite(parsed)) {
				return clampWidth(parsed, min, max)
			}
		} catch {
			// ignore storage errors
		}
	}
	return fallback
}

function persistStoredWidth(key: string, value: number): void {
	if (typeof window === 'undefined') return
	try {
		window.localStorage.setItem(key, String(value))
	} catch {
		// ignore storage errors
	}
}

type RenameSessionTarget = {
	id: string
	title: string
}

export const useUiStore = defineStore('ui', () => {
	const createWorkspaceOpen = ref(false)
	const changePasswordOpen = ref(false)
	const adminPermissionOpen = ref(false)
	const renamingSession = ref<RenameSessionTarget | null>(null)
	const chatWidth = ref<number>(
		loadStoredWidth(CHAT_WIDTH_STORAGE_KEY, CHAT_WIDTH_DEFAULT, CHAT_WIDTH_MIN, CHAT_WIDTH_MAX)
	)
	const isResizingChatWidth = ref(false)
	const sidePanelOpen = ref(false)
	const sidePanelWidth = ref<number>(
		loadStoredWidth(
			SIDE_PANEL_WIDTH_STORAGE_KEY,
			SIDE_PANEL_WIDTH_DEFAULT,
			SIDE_PANEL_WIDTH_MIN,
			SIDE_PANEL_WIDTH_MAX
		)
	)
	const isResizingSidePanel = ref(false)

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

	function openAdminPermission(): void {
		adminPermissionOpen.value = true
	}

	function closeAdminPermission(): void {
		adminPermissionOpen.value = false
	}

	function openRenameSession(session: RenameSessionTarget): void {
		renamingSession.value = session
	}

	function closeRenameSession(): void {
		renamingSession.value = null
	}

	function setChatWidth(value: number, maxLimit?: number): void {
		chatWidth.value = clampWidth(value, CHAT_WIDTH_MIN, CHAT_WIDTH_MAX, maxLimit)
	}

	function setIsResizingChatWidth(value: boolean): void {
		isResizingChatWidth.value = value
	}

	function persistChatWidth(): void {
		persistStoredWidth(CHAT_WIDTH_STORAGE_KEY, chatWidth.value)
	}

	function resetChatWidth(): void {
		chatWidth.value = CHAT_WIDTH_DEFAULT
		persistChatWidth()
	}

	function openSidePanel(): void {
		sidePanelOpen.value = true
	}

	function closeSidePanel(): void {
		sidePanelOpen.value = false
	}

	function setSidePanelWidth(value: number, maxLimit?: number): void {
		sidePanelWidth.value = clampWidth(value, SIDE_PANEL_WIDTH_MIN, SIDE_PANEL_WIDTH_MAX, maxLimit)
	}

	function setIsResizingSidePanel(value: boolean): void {
		isResizingSidePanel.value = value
	}

	function persistSidePanelWidth(): void {
		persistStoredWidth(SIDE_PANEL_WIDTH_STORAGE_KEY, sidePanelWidth.value)
	}

	function resetSidePanelWidth(): void {
		sidePanelWidth.value = SIDE_PANEL_WIDTH_DEFAULT
		persistSidePanelWidth()
	}

	function reset(): void {
		createWorkspaceOpen.value = false
		changePasswordOpen.value = false
		adminPermissionOpen.value = false
		renamingSession.value = null
		sidePanelOpen.value = false
	}

	return {
		createWorkspaceOpen,
		changePasswordOpen,
		adminPermissionOpen,
		renamingSession,
		chatWidth,
		isResizingChatWidth,
		sidePanelOpen,
		sidePanelWidth,
		isResizingSidePanel,
		openCreateWorkspace,
		closeCreateWorkspace,
		openChangePassword,
		closeChangePassword,
		openAdminPermission,
		closeAdminPermission,
		openRenameSession,
		closeRenameSession,
		setChatWidth,
		setIsResizingChatWidth,
		persistChatWidth,
		resetChatWidth,
		openSidePanel,
		closeSidePanel,
		setSidePanelWidth,
		setIsResizingSidePanel,
		persistSidePanelWidth,
		resetSidePanelWidth,
		reset
	}
})

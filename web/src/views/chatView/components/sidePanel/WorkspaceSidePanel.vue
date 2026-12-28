<script lang="ts" setup>
import { computed, onUnmounted, useTemplateRef, watch } from 'vue'
import {
	SIDE_PANEL_WIDTH_MAX,
	SIDE_PANEL_WIDTH_MIN,
	useUiStore
} from '@/stores/ui.ts'
import { useWorkspaceFilesStore } from '@/stores/files/workspaceFilesStore.ts'
import { FILES_TAB_ID } from '@/stores/files/utils.ts'
import { useWorkspaceStore } from '@/stores/workspace.ts'
import FileExplorerPane from './FileExplorerPane.vue'
import FileViewerPane from './FileViewerPane.vue'
import SidePanelTabBar from './SidePanelTabBar.vue'

const uiStore = useUiStore()
const workspaceStore = useWorkspaceStore()
const filesStore = useWorkspaceFilesStore()
const panelRef = useTemplateRef<HTMLElement>('panel')

const activeWorkspaceId = computed(() => workspaceStore.activeWorkspaceId)
const activeWorkspaceName = computed(() => workspaceStore.activeWorkspace?.name || '工作区')

const wsState = computed(() => {
	const id = activeWorkspaceId.value
	if (!id) return null
	return filesStore.byWorkspace[id] ?? null
})

const openTabs = computed(() => wsState.value?.openTabs ?? [])
const activeTabId = computed(() => wsState.value?.activeTabId ?? FILES_TAB_ID)
const activeFileTab = computed(() => {
	if (activeTabId.value === FILES_TAB_ID) return null
	return openTabs.value.find((tab) => tab.id === activeTabId.value) ?? null
})

watch(
	[activeWorkspaceId, () => uiStore.sidePanelOpen],
	([workspaceId, isOpen]) => {
		if (workspaceId && isOpen) {
			void filesStore.ensureDirLoaded(workspaceId)
		}
	},
	{ immediate: true }
)

let cleanupResize: (() => void) | null = null
let prevCursor = ''
let prevUserSelect = ''

function getEffectiveMaxWidth(): number {
	const parentWidth = panelRef.value?.parentElement?.clientWidth ?? 0
	if (parentWidth <= 0) return SIDE_PANEL_WIDTH_MAX
	return Math.max(SIDE_PANEL_WIDTH_MIN, Math.min(SIDE_PANEL_WIDTH_MAX, Math.floor(parentWidth * 0.65)))
}

function stopResize(persist: boolean): void {
	if (cleanupResize) {
		cleanupResize()
		cleanupResize = null
	}
	document.body.style.cursor = prevCursor
	document.body.style.userSelect = prevUserSelect
	if (uiStore.isResizingSidePanel) {
		uiStore.setIsResizingSidePanel(false)
		if (persist) {
			uiStore.persistSidePanelWidth()
		}
	}
}

function onResizePointerDown(event: PointerEvent): void {
	if (event.button !== 0) return
	const startX = event.clientX
	const startWidth = Math.round(panelRef.value?.getBoundingClientRect().width ?? uiStore.sidePanelWidth)
	let dragging = false

	prevCursor = document.body.style.cursor
	prevUserSelect = document.body.style.userSelect

	const onPointerMove = (moveEvent: PointerEvent) => {
		const delta = startX - moveEvent.clientX
		if (!dragging && Math.abs(delta) < 2) return
		if (!dragging) {
			dragging = true
			uiStore.setIsResizingSidePanel(true)
			document.body.style.cursor = 'col-resize'
			document.body.style.userSelect = 'none'
		}
		uiStore.setSidePanelWidth(startWidth + delta, getEffectiveMaxWidth())
	}

	const onPointerUp = () => {
		stopResize(dragging)
	}

	window.addEventListener('pointermove', onPointerMove)
	window.addEventListener('pointerup', onPointerUp)
	window.addEventListener('pointercancel', onPointerUp)

	cleanupResize = () => {
		window.removeEventListener('pointermove', onPointerMove)
		window.removeEventListener('pointerup', onPointerUp)
		window.removeEventListener('pointercancel', onPointerUp)
	}
}

onUnmounted(() => {
	stopResize(false)
})

function handleSelectTab(tabId: string): void {
	const id = activeWorkspaceId.value
	if (!id) return
	filesStore.activateTab(id, tabId)
}

function handleCloseTab(tabId: string): void {
	const id = activeWorkspaceId.value
	if (!id) return
	filesStore.closeFileTab(id, tabId)
}

function handleNavigate(path: string): void {
	const id = activeWorkspaceId.value
	if (!id) return
	void filesStore.navigateToDir(id, path)
}

function handleOpenFile(path: string): void {
	const id = activeWorkspaceId.value
	if (!id) return
	void filesStore.openFileTab(id, path)
}

function handleRefreshDir(): void {
	const id = activeWorkspaceId.value
	if (!id) return
	void filesStore.refreshCurrentDir(id)
}

function handleToggleHidden(): void {
	const id = activeWorkspaceId.value
	if (!id) return
	void filesStore.toggleShowHidden(id)
}

function handleRefreshFileTab(): void {
	const id = activeWorkspaceId.value
	const tab = activeFileTab.value
	if (!id || !tab) return
	void filesStore.refreshFileTab(id, tab.id)
}
</script>

<template>
	<aside
		ref="panel"
		:style="{ '--side-panel-width': `${uiStore.sidePanelWidth}px` }"
		aria-label="工作区文件面板"
		class="fixed inset-0 z-40 h-full bg-background md:relative md:inset-auto md:z-auto md:w-(--side-panel-width) md:shrink-0"
	>
		<div
			:aria-valuemax="SIDE_PANEL_WIDTH_MAX"
			:aria-valuemin="SIDE_PANEL_WIDTH_MIN"
			:aria-valuenow="uiStore.sidePanelWidth"
			aria-label="拖动调整文件面板宽度（双击恢复默认）"
			aria-orientation="vertical"
			class="absolute inset-y-0 -left-1 z-20 hidden w-2 cursor-col-resize touch-none select-none hover:bg-primary/20 md:block"
			role="separator"
			title="拖动调整文件面板宽度（双击恢复默认）"
			@dblclick="uiStore.resetSidePanelWidth()"
			@pointerdown="onResizePointerDown"
		/>

		<div class="h-full w-full overflow-hidden">
			<div class="flex h-full w-full min-h-0 flex-col md:w-(--side-panel-width) md:border-l md:border-border/60">
				<SidePanelTabBar
					:active-tab-id="activeTabId"
					:open-tabs="openTabs"
					@close="handleCloseTab"
					@close-panel="uiStore.closeSidePanel()"
					@select="handleSelectTab"
				/>

				<FileExplorerPane
					v-if="!activeFileTab"
					:current-path="wsState?.currentPath ?? ''"
					:dir-error="wsState?.dirError ?? null"
					:dir-exists="wsState?.dirExists ?? true"
					:dir-status="wsState?.dirStatus ?? 'loading'"
					:entries="wsState?.entries ?? []"
					:show-hidden="wsState?.showHidden ?? false"
					:workspace-name="activeWorkspaceName"
					@navigate="handleNavigate"
					@open-file="handleOpenFile"
					@refresh="handleRefreshDir"
					@toggle-hidden="handleToggleHidden"
				/>

				<FileViewerPane
					v-else-if="activeWorkspaceId"
					:tab="activeFileTab"
					:workspace-id="activeWorkspaceId"
					@refresh="handleRefreshFileTab"
				/>
			</div>
		</div>
	</aside>
</template>

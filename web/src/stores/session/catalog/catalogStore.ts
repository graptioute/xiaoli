/**
 * 会话目录 Store（Pinia：`session-catalog`）。
 *
 * 负责侧边栏工作区会话列表、归档筛选、当前选中态 `activeSessionId`、CRUD 操作与工作区引导。
 * 对 `useSessionChatStore` 与 `composables/` 零依赖。
 */
import { defineStore } from 'pinia'
import { computed, ref } from 'vue'
import * as permissionsApi from '../../../api/permissions.ts'
import * as sessionsApi from '../../../api/sessions.ts'
import type {
	GlobalPermissionPolicy,
	PermissionPreset,
	SessionView,
	ThinkingLevel,
	WorkspaceView
} from '@/api/types.ts'
import { useWorkspaceStore } from '../../workspace.ts'
import { isRunningStatus } from '../utils.ts'

const LAST_PERMISSION_PRESET_KEY = 'xiaoli:last-permission-preset'
const DEFAULT_PERMISSION_PRESET: PermissionPreset = 'workspace-write'
const VALID_PERMISSION_PRESETS: readonly PermissionPreset[] = [
	'read-only',
	'workspace-write',
	'danger-full-access'
]

const DEFAULT_GLOBAL_POLICY: GlobalPermissionPolicy = {
	maxPreset: 'danger-full-access',
	defaultPreset: DEFAULT_PERMISSION_PRESET,
	allowedPresets: [...VALID_PERMISSION_PRESETS],
	updatedAt: null
}

function loadStoredPermissionPreset(): PermissionPreset {
	try {
		if (typeof window === 'undefined') return DEFAULT_PERMISSION_PRESET
		const raw = window.localStorage.getItem(LAST_PERMISSION_PRESET_KEY)
		if (raw && (VALID_PERMISSION_PRESETS as readonly string[]).includes(raw)) {
			return raw as PermissionPreset
		}
	} catch {
		// 忽略隐私模式或存储异常
	}
	return DEFAULT_PERMISSION_PRESET
}

function saveStoredPermissionPreset(preset: PermissionPreset): void {
	try {
		if (typeof window === 'undefined') return
		window.localStorage.setItem(LAST_PERMISSION_PRESET_KEY, preset)
	} catch {
		// 忽略隐私模式或存储异常
	}
}

type SessionLocation = {
	workspaceId: string
	index: number
	session: SessionView
}

export const useSessionCatalogStore = defineStore('session-catalog', () => {
	const workspaceStore = useWorkspaceStore()

	// ---- 状态 ----
	/** 按工作区 ID 分组的会话列表 */
	const sessionsByWorkspace = ref<Record<string, SessionView[]>>({})
	/** 当前选中的活跃会话 ID（新建会话草稿态为 null） */
	const activeSessionId = ref<string | null>(null)
	/** 是否在会话列表中包含已归档会话 */
	const showArchived = ref(false)
	const loadingSessions = ref(false)
	const loadingSessionsByWorkspace = ref<Record<string, boolean>>({})
	const creatingSession = ref(false)
	/** 新建会话草稿态选择的权限预设 */
	const draftPermissionPreset = ref<PermissionPreset>(loadStoredPermissionPreset())
	/** 全局权限策略上限与默认预设 */
	const globalPermissionPolicy = ref<GlobalPermissionPolicy>({
		...DEFAULT_GLOBAL_POLICY,
		allowedPresets: [...DEFAULT_GLOBAL_POLICY.allowedPresets]
	})
	/** 每次进入新建会话态时递增，用于触发新会话输入框自动聚焦 */
	const newSessionFocusTick = ref(0)
	/** 全局错误提示 */
	const error = ref<string | null>(null)

	// ---- 计算属性 ----

	/** 当前选中的活跃会话对象 */
	const activeSession = computed<SessionView | null>(() => {
		const wsId = workspaceStore.activeWorkspaceId
		const sid = activeSessionId.value
		if (!wsId || !sid) return null
		return sessionsByWorkspace.value[wsId]?.find((s) => s.id === sid) ?? null
	})

	/** 当前活跃会话是否正在执行（`running` 或 `starting`） */
	const isActiveSessionBusy = computed(() => isRunningStatus(activeSession.value?.status))

	// ---- 会话定位与列表原语 ----

	function findLocation(sessionId: string): SessionLocation | null {
		for (const [workspaceId, list] of Object.entries(sessionsByWorkspace.value)) {
			const index = list.findIndex((s) => s.id === sessionId)
			const session = list[index]
			if (index !== -1 && session) {
				return { workspaceId, index, session }
			}
		}
		return null
	}

	function prependSession(workspaceId: string, session: SessionView): void {
		const prev = sessionsByWorkspace.value[workspaceId] ?? []
		sessionsByWorkspace.value[workspaceId] = [session, ...prev]
	}

	function removeSession(sessionId: string): SessionView[] {
		const location = findLocation(sessionId)
		if (!location) return []
		const prev = sessionsByWorkspace.value[location.workspaceId] ?? []
		const next = prev.filter((s) => s.id !== sessionId)
		sessionsByWorkspace.value[location.workspaceId] = next
		return next
	}

	/** 在已加载工作区的会话列表中查找指定会话 */
	function findById(sessionId: string): SessionView | null {
		return findLocation(sessionId)?.session ?? null
	}

	/** 判断指定会话当前是否处于执行态（`running` 或 `starting`） */
	function isRunning(sessionId: string): boolean {
		return isRunningStatus(findById(sessionId)?.status)
	}

	/** 局部或完整更新指定会话字段 */
	function patchSession(sessionId: string, patch: Partial<SessionView>): void {
		const location = findLocation(sessionId)
		if (!location) return
		const list = sessionsByWorkspace.value[location.workspaceId]
		if (!list) return

		const nextList = [...list]
		nextList[location.index] = { ...location.session, ...patch }
		sessionsByWorkspace.value[location.workspaceId] = nextList
	}

	/** 选定初始默认工作区：优先保留当前工作区，其次首个有会话的工作区，最后首个工作区 */
	function pickInitialWorkspaceId(workspaces: WorkspaceView[]): string {
		const stillExists = workspaces.some((w) => w.id === workspaceStore.activeWorkspaceId)
		if (stillExists) {
			return workspaceStore.activeWorkspaceId!
		}
		const firstWithSessions = workspaces.find(
			(w) => (sessionsByWorkspace.value[w.id]?.length ?? 0) > 0
		)
		return firstWithSessions?.id ?? workspaces[0]!.id
	}

	/** 确保 `activeSessionId` 位于目标工作区内；否则回退到该工作区第一条会话或 `null` */
	function ensureActiveSessionInWorkspace(workspaceId: string): void {
		const wsSessions = sessionsByWorkspace.value[workspaceId] ?? []
		if (!wsSessions.some((s) => s.id === activeSessionId.value)) {
			activeSessionId.value = wsSessions[0]?.id ?? null
		}
	}

	// ---- 错误态与重置 ----

	function setError(message: string | null): void {
		error.value = message
	}

	function clearError(): void {
		error.value = null
	}

	function reset(): void {
		sessionsByWorkspace.value = {}
		activeSessionId.value = null
		showArchived.value = false
		loadingSessions.value = false
		loadingSessionsByWorkspace.value = {}
		creatingSession.value = false
		draftPermissionPreset.value = loadStoredPermissionPreset()
		globalPermissionPolicy.value = {
			...DEFAULT_GLOBAL_POLICY,
			allowedPresets: [...DEFAULT_GLOBAL_POLICY.allowedPresets]
		}
		newSessionFocusTick.value = 0
		error.value = null
	}

	function setGlobalPermissionPolicy(policy: GlobalPermissionPolicy): void {
		globalPermissionPolicy.value = policy
		if (!policy.allowedPresets.includes(draftPermissionPreset.value)) {
			draftPermissionPreset.value = policy.defaultPreset
			saveStoredPermissionPreset(policy.defaultPreset)
		}
	}

	async function loadPermissionPolicy(): Promise<GlobalPermissionPolicy> {
		try {
			const policy = await permissionsApi.getPermissionPolicy()
			setGlobalPermissionPolicy(policy)
			return policy
		} catch {
			return globalPermissionPolicy.value
		}
	}

	function rememberPermissionPreset(preset: PermissionPreset): void {
		saveStoredPermissionPreset(preset)
	}

	function setDraftPermissionPreset(preset: PermissionPreset): void {
		draftPermissionPreset.value = preset
		saveStoredPermissionPreset(preset)
	}

	// ---- 工作区与会话 CRUD ----

	async function loadSessionsForWorkspace(workspaceId: string): Promise<SessionView[]> {
		loadingSessionsByWorkspace.value[workspaceId] = true
		try {
			const sessions = await sessionsApi.listSessions(workspaceId, {
				archived: showArchived.value ? 'include' : 'exclude'
			})
			sessionsByWorkspace.value[workspaceId] = sessions
			return sessions
		} finally {
			loadingSessionsByWorkspace.value[workspaceId] = false
		}
	}

	/** 切换是否显示已归档会话，并刷新全部工作区的会话列表 */
	async function toggleShowArchived(): Promise<void> {
		showArchived.value = !showArchived.value
		const list = workspaceStore.workspaces
		if (list.length === 0) return

		await Promise.allSettled(list.map((w) => loadSessionsForWorkspace(w.id)))

		const activeId = activeSessionId.value
		if (activeId && !findLocation(activeId) && workspaceStore.activeWorkspaceId) {
			ensureActiveSessionInWorkspace(workspaceStore.activeWorkspaceId)
		}
	}

	/** 重命名指定会话；失败直接抛出，由弹窗局部捕获以免闪烁顶部全局错误提示 */
	async function renameSession(sessionId: string, title: string): Promise<void> {
		const trimmed = title.trim()
		if (!trimmed) return

		const current = findById(sessionId)
		if (current && current.title === trimmed) {
			return
		}

		const updated = await sessionsApi.updateSession(sessionId, { title: trimmed })
		patchSession(sessionId, updated)
	}

	/** 切换会话置顶状态（已归档会话不支持置顶） */
	async function togglePinSession(sessionId: string): Promise<void> {
		const current = findById(sessionId)
		if (!current || current.archivedAt) return

		error.value = null
		try {
			const updated = await sessionsApi.updateSession(sessionId, {
				pinned: !current.pinnedAt
			})
			patchSession(sessionId, updated)
		} catch (err) {
			error.value = err instanceof Error ? err.message : '更新置顶状态失败'
		}
	}

	/** 归档指定会话；未显示已归档时将其从列表移除，并在需要时自动切至下一条会话 */
	async function archiveSession(sessionId: string): Promise<void> {
		const current = findById(sessionId)
		if (!current) return

		error.value = null
		try {
			const updated = await sessionsApi.updateSession(sessionId, { archived: true })
			if (showArchived.value) {
				patchSession(sessionId, updated)
				return
			}

			const next = removeSession(sessionId)
			if (activeSessionId.value === sessionId) {
				activeSessionId.value = next[0]?.id ?? null
			}
		} catch (err) {
			error.value = err instanceof Error ? err.message : '归档会话失败'
		}
	}

	/** 取消归档指定会话，并同步更新或插回对应工作区列表头部 */
	async function unarchiveSession(sessionId: string): Promise<void> {
		const current = findById(sessionId)
		error.value = null
		try {
			const updated = await sessionsApi.updateSession(sessionId, { archived: false })
			if (current) {
				patchSession(sessionId, updated)
			} else {
				prependSession(updated.workspaceId, updated)
			}
		} catch (err) {
			error.value = err instanceof Error ? err.message : '取消归档失败'
		}
	}

	/** 用户级 SSE 断线重连后，刷新包含“运行中且未持有独立明细流”会话的工作区列表以校正状态 */
	async function refreshWorkspacesWithActiveRuns(
		isStreamOpen?: (sessionId: string) => boolean
	): Promise<void> {
		const wsIds = new Set<string>()
		for (const [wsId, list] of Object.entries(sessionsByWorkspace.value)) {
			if (
				list.some((s) => {
					if (!isRunningStatus(s.status)) return false
					return isStreamOpen ? !isStreamOpen(s.id) : s.id !== activeSessionId.value
				})
			) {
				wsIds.add(wsId)
			}
		}
		if (wsIds.size === 0) return
		await Promise.allSettled([...wsIds].map((wsId) => loadSessionsForWorkspace(wsId)))
	}

	// ---- 导航、创建与选择 ----

	/** 初始化加载所有工作区及其会话列表，并选定默认工作区与会话 */
	async function bootstrapWorkspaces(): Promise<void> {
		error.value = null
		try {
			const list = await workspaceStore.loadWorkspaces()
			if (list.length === 0) {
				activeSessionId.value = null
				return
			}

			loadingSessions.value = true
			await Promise.allSettled(list.map((w) => loadSessionsForWorkspace(w.id)))
			const targetWsId = pickInitialWorkspaceId(list)
			workspaceStore.setActiveWorkspace(targetWsId)
			ensureActiveSessionInWorkspace(targetWsId)
		} catch (err) {
			error.value = err instanceof Error ? err.message : '加载工作区失败'
		} finally {
			loadingSessions.value = false
		}
	}

	/** 切换当前工作区，刷新其会话列表并按需切换活跃会话 */
	async function selectWorkspace(workspaceId: string): Promise<void> {
		workspaceStore.setActiveWorkspace(workspaceId)
		loadingSessions.value = true
		error.value = null
		try {
			await loadSessionsForWorkspace(workspaceId)
			ensureActiveSessionInWorkspace(workspaceId)
		} catch (err) {
			error.value = err instanceof Error ? err.message : '加载会话列表失败'
		} finally {
			loadingSessions.value = false
		}
	}

	/** 切换到指定会话（历史重载与 `stale` 处理由 `useSessionChatStore` 同步响应） */
	function selectSession(sessionId: string, workspaceId?: string): void {
		const resolvedWsId = workspaceId ?? findLocation(sessionId)?.workspaceId ?? null
		if (resolvedWsId && resolvedWsId !== workspaceStore.activeWorkspaceId) {
			workspaceStore.setActiveWorkspace(resolvedWsId)
		}
		activeSessionId.value = sessionId
		error.value = null
	}

	/** 进入新建会话草稿态，并递增 `newSessionFocusTick` 触发输入框聚焦 */
	function startNewSession(workspaceId?: string): void {
		if (workspaceId) {
			workspaceStore.setActiveWorkspace(workspaceId)
		} else if (!workspaceStore.activeWorkspaceId && workspaceStore.workspaces.length > 0) {
			workspaceStore.setActiveWorkspace(workspaceStore.workspaces[0]!.id)
		}
		activeSessionId.value = null
		error.value = null
		newSessionFocusTick.value += 1
	}

	/**
	 * 在指定（或当前）工作区创建新会话（期间通过 `creatingSession` 防止重复提交）。
	 * 传入 `options.activate = false` 时仅写入列表，由调用方先初始化空运行时再激活。
	 */
	async function createSession(
		title?: string,
		workspaceId?: string,
		options?: {
			activate?: boolean
			modelId?: string
			thinking?: ThinkingLevel | null
			permissionPreset?: PermissionPreset
		}
	): Promise<SessionView | null> {
		const wsId = workspaceId ?? workspaceStore.activeWorkspaceId
		if (!wsId || creatingSession.value) return null

		creatingSession.value = true
		error.value = null
		try {
			const session = await sessionsApi.createSession(wsId, {
				title,
				modelId: options?.modelId,
				thinking: options?.thinking,
				permissionPreset: options?.permissionPreset
			})
			prependSession(wsId, session)
			if (options?.activate !== false) {
				workspaceStore.setActiveWorkspace(wsId)
				activeSessionId.value = session.id
				error.value = null
			}
			return session
		} catch (err) {
			error.value = err instanceof Error ? err.message : '创建会话失败'
			throw err
		} finally {
			creatingSession.value = false
		}
	}

	/** 切换指定会话的模型和思考级别 */
	async function updateSessionModel(
		sessionId: string,
		modelId: string,
		thinking?: ThinkingLevel | null
	): Promise<SessionView> {
		error.value = null
		try {
			const updated = await sessionsApi.updateSessionModel(sessionId, {
				modelId,
				thinking
			})
			patchSession(sessionId, {
				modelId: updated.modelId,
				model: updated.model,
				thinking: updated.thinking,
				updatedAt: updated.updatedAt
			})
			return updated
		} catch (err) {
			error.value = err instanceof Error ? err.message : '切换模型失败'
			throw err
		}
	}

	/** 切换指定会话的权限模式预设 */
	async function updateSessionPermission(
		sessionId: string,
		preset: PermissionPreset
	): Promise<SessionView> {
		error.value = null
		try {
			const updated = await sessionsApi.updateSessionPermission(sessionId, { preset })
			patchSession(sessionId, {
				permissionPreset: updated.permissionPreset,
				sandboxMode: updated.sandboxMode,
				approvalPolicy: updated.approvalPolicy,
				effectivePermissionPreset: updated.effectivePermissionPreset,
				updatedAt: updated.updatedAt
			})
			return updated
		} catch (err) {
			error.value = err instanceof Error ? err.message : '切换权限模式失败'
			throw err
		}
	}

	return {
		sessionsByWorkspace,
		activeSessionId,
		activeSession,
		isActiveSessionBusy,
		showArchived,
		loadingSessions,
		loadingSessionsByWorkspace,
		creatingSession,
		draftPermissionPreset,
		globalPermissionPolicy,
		newSessionFocusTick,
		error,
		findById,
		isRunning,
		patchSession,
		setError,
		clearError,
		reset,
		rememberPermissionPreset,
		setDraftPermissionPreset,
		setGlobalPermissionPolicy,
		loadPermissionPolicy,
		toggleShowArchived,
		renameSession,
		togglePinSession,
		archiveSession,
		unarchiveSession,
		updateSessionModel,
		updateSessionPermission,
		refreshWorkspacesWithActiveRuns,
		bootstrapWorkspaces,
		selectWorkspace,
		selectSession,
		startNewSession,
		createSession
	}
})

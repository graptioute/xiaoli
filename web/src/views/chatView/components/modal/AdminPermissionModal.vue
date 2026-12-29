<script lang="ts" setup>
import { computed, ref, watch } from 'vue'
import { RotateCwIcon, ShieldCheckIcon } from '@lucide/vue'
import * as permissionsApi from '@/api/permissions.ts'
import type { ApprovalAuditItem, ApprovalAuditOutcome, PermissionPreset } from '@/api/types.ts'
import { Alert, AlertDescription } from '@/components/ui/alert'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import {
	Dialog,
	DialogContent,
	DialogDescription,
	DialogHeader,
	DialogTitle
} from '@/components/ui/dialog'
import { Input } from '@/components/ui/input'
import { Spinner } from '@/components/ui/spinner'
import { useSessionCatalogStore, useUiStore } from '@/stores'

const uiStore = useUiStore()
const catalogStore = useSessionCatalogStore()

const activeTab = ref<'policy' | 'audit'>('policy')

const PRESET_RANK: Readonly<Record<PermissionPreset, number>> = {
	'read-only': 0,
	'workspace-write': 1,
	'danger-full-access': 2
}

const PRESET_OPTIONS: readonly { value: PermissionPreset; label: string; desc: string }[] = [
	{ value: 'read-only', label: '只读模式', desc: '仅允许读取，写操作与命令需受控或审批' },
	{ value: 'workspace-write', label: '工作区读写', desc: '工作区内自动放行，越界写操作需审批' },
	{ value: 'danger-full-access', label: '完全放行', desc: '无工具级拦截，仅保留 OS 账号隔离' }
]

const OUTCOME_LABELS: Readonly<Record<ApprovalAuditOutcome, { label: string; className: string }>> = {
	pending: { label: '待审批', className: 'border-amber-300 bg-amber-50 text-amber-800 dark:border-amber-800 dark:bg-amber-950/50 dark:text-amber-300' },
	'allowed-once': { label: '已允许', className: 'border-emerald-300 bg-emerald-50 text-emerald-800 dark:border-emerald-800 dark:bg-emerald-950/50 dark:text-emerald-300' },
	rejected: { label: '已拒绝', className: 'border-destructive/40 bg-destructive/10 text-destructive' },
	cancelled: { label: '已取消', className: 'border-border bg-muted text-muted-foreground' },
	unavailable: { label: '超时/不可用', className: 'border-border bg-muted text-muted-foreground' }
}

const maxPreset = ref<PermissionPreset>('danger-full-access')
const defaultPreset = ref<PermissionPreset>('workspace-write')
const savingPolicy = ref(false)
const policyNotice = ref<string | null>(null)
const policyError = ref<string | null>(null)

const auditItems = ref<ApprovalAuditItem[]>([])
const auditTotal = ref(0)
const auditLimit = 15
const auditOffset = ref(0)
const auditOutcome = ref<ApprovalAuditOutcome | 'all'>('all')
const auditToolName = ref('')
const loadingAudit = ref(false)
const auditError = ref<string | null>(null)

const canGoPrev = computed(() => auditOffset.value > 0)
const canGoNext = computed(() => auditOffset.value + auditLimit < auditTotal.value)
const pageLabel = computed(() => {
	if (auditTotal.value === 0) return '0 / 0'
	const current = Math.floor(auditOffset.value / auditLimit) + 1
	const pages = Math.max(1, Math.ceil(auditTotal.value / auditLimit))
	return `第 ${current} / ${pages} 页（共 ${auditTotal.value} 条）`
})

function syncDraftFromStore(): void {
	maxPreset.value = catalogStore.globalPermissionPolicy.maxPreset
	defaultPreset.value = catalogStore.globalPermissionPolicy.defaultPreset
}

function handleSelectMaxPreset(next: PermissionPreset): void {
	maxPreset.value = next
	if (PRESET_RANK[defaultPreset.value] > PRESET_RANK[next]) {
		defaultPreset.value = next
	}
	policyNotice.value = null
	policyError.value = null
}

function handleSelectDefaultPreset(next: PermissionPreset): void {
	if (PRESET_RANK[next] > PRESET_RANK[maxPreset.value]) return
	defaultPreset.value = next
	policyNotice.value = null
	policyError.value = null
}

async function savePolicy(): Promise<void> {
	savingPolicy.value = true
	policyNotice.value = null
	policyError.value = null
	try {
		const updated = await permissionsApi.updateAdminPermissionPolicy({
			maxPreset: maxPreset.value,
			defaultPreset: defaultPreset.value
		})
		catalogStore.setGlobalPermissionPolicy(updated)
		syncDraftFromStore()
		policyNotice.value = '全局权限策略已保存并生效'
	} catch (err) {
		policyError.value = err instanceof Error ? err.message : '保存全局权限策略失败'
	} finally {
		savingPolicy.value = false
	}
}

async function loadAuditEvents(): Promise<void> {
	loadingAudit.value = true
	auditError.value = null
	try {
		const page = await permissionsApi.listAdminApprovalEvents({
			outcome: auditOutcome.value === 'all' ? undefined : auditOutcome.value,
			toolName: auditToolName.value.trim() || undefined,
			limit: auditLimit,
			offset: auditOffset.value
		})
		auditItems.value = page.items
		auditTotal.value = page.total
	} catch (err) {
		auditError.value = err instanceof Error ? err.message : '加载审批审计日志失败'
	} finally {
		loadingAudit.value = false
	}
}

function applyAuditFilter(): void {
	auditOffset.value = 0
	void loadAuditEvents()
}

function prevPage(): void {
	if (!canGoPrev.value) return
	auditOffset.value = Math.max(0, auditOffset.value - auditLimit)
	void loadAuditEvents()
}

function nextPage(): void {
	if (!canGoNext.value) return
	auditOffset.value += auditLimit
	void loadAuditEvents()
}

function formatTime(iso: string | null): string {
	if (!iso) return '-'
	const d = new Date(iso)
	if (Number.isNaN(d.getTime())) return iso
	return d.toLocaleString('zh-CN', { hour12: false })
}

function formatSummary(summary: unknown): string {
	if (summary === null || summary === undefined) return ''
	if (typeof summary === 'string') return summary
	try {
		return JSON.stringify(summary)
	} catch {
		return String(summary)
	}
}

watch(
	() => uiStore.adminPermissionOpen,
	(isOpen) => {
		if (!isOpen) return
		policyNotice.value = null
		policyError.value = null
		void catalogStore.loadPermissionPolicy().then(() => syncDraftFromStore())
		if (activeTab.value === 'audit') {
			void loadAuditEvents()
		}
	}
)

watch(activeTab, (tab) => {
	if (tab === 'audit' && uiStore.adminPermissionOpen) {
		void loadAuditEvents()
	}
})
</script>

<template>
	<Dialog
		:open="uiStore.adminPermissionOpen"
		@update:open="(val) => (val ? uiStore.openAdminPermission() : uiStore.closeAdminPermission())"
	>
		<DialogContent class="flex max-h-[85vh] max-w-4xl flex-col gap-4 overflow-hidden">
			<DialogHeader>
				<DialogTitle class="flex items-center gap-2">
					<ShieldCheckIcon class="size-4 text-primary"/>
					<span>权限治理与审批审计</span>
				</DialogTitle>
				<DialogDescription>
					配置全局最高权限上限与新会话默认预设，并检索全平台单次审批审计记录。
				</DialogDescription>
			</DialogHeader>

			<div class="flex items-center gap-1 rounded-lg border border-border/70 bg-muted/40 p-1 w-fit">
				<Button
					:variant="activeTab === 'policy' ? 'default' : 'ghost'"
					class="h-7 px-3 text-xs"
					size="xs"
					type="button"
					@click="activeTab = 'policy'"
				>
					全局策略上限
				</Button>
				<Button
					:variant="activeTab === 'audit' ? 'default' : 'ghost'"
					class="h-7 px-3 text-xs"
					size="xs"
					type="button"
					@click="activeTab = 'audit'"
				>
					审批审计日志
				</Button>
			</div>

			<div v-if="activeTab === 'policy'" class="space-y-4 overflow-y-auto pr-1">
				<Alert v-if="policyError" variant="destructive">
					<AlertDescription>{{ policyError }}</AlertDescription>
				</Alert>
				<Alert v-if="policyNotice">
					<AlertDescription>{{ policyNotice }}</AlertDescription>
				</Alert>

				<div class="space-y-2">
					<h3 class="text-sm font-medium text-foreground">最高允许权限上限（Ceiling）</h3>
					<p class="text-xs text-muted-foreground">
						超出上限的模式在创建或切换会话时将被拒绝；存量会话在下次发送消息时会自动收敛至上限内。
					</p>
					<div class="grid gap-2 sm:grid-cols-3">
						<button
							v-for="opt in PRESET_OPTIONS"
							:key="`max-${opt.value}`"
							:class="[
								'rounded-xl border p-3 text-left transition-colors',
								maxPreset === opt.value
									? 'border-primary bg-primary/5'
									: 'border-border/70 bg-background hover:bg-muted/50'
							]"
							type="button"
							@click="handleSelectMaxPreset(opt.value)"
						>
							<div class="text-sm font-medium text-foreground">{{ opt.label }}</div>
							<p class="mt-1 text-xs leading-snug text-muted-foreground">{{ opt.desc }}</p>
						</button>
					</div>
				</div>

				<div class="space-y-2">
					<h3 class="text-sm font-medium text-foreground">新会话默认权限模式</h3>
					<div class="grid gap-2 sm:grid-cols-3">
						<button
							v-for="opt in PRESET_OPTIONS"
							:key="`def-${opt.value}`"
							:class="[
								'rounded-xl border p-3 text-left transition-colors',
								PRESET_RANK[opt.value] > PRESET_RANK[maxPreset]
									? 'cursor-not-allowed border-border/50 bg-muted/30 opacity-50'
									: defaultPreset === opt.value
										? 'border-primary bg-primary/5'
										: 'border-border/70 bg-background hover:bg-muted/50'
							]"
							:disabled="PRESET_RANK[opt.value] > PRESET_RANK[maxPreset]"
							type="button"
							@click="handleSelectDefaultPreset(opt.value)"
						>
							<div class="text-sm font-medium text-foreground">{{ opt.label }}</div>
							<p class="mt-1 text-xs leading-snug text-muted-foreground">{{ opt.desc }}</p>
						</button>
					</div>
				</div>

				<div class="flex items-center justify-between border-t border-border/60 pt-3">
					<span class="text-xs text-muted-foreground">
						最近更新：{{ formatTime(catalogStore.globalPermissionPolicy.updatedAt) }}
					</span>
					<Button :disabled="savingPolicy" size="sm" type="button" @click="savePolicy">
						<Spinner v-if="savingPolicy"/>
						<span>保存策略</span>
					</Button>
				</div>
			</div>

			<div v-else class="flex min-h-0 flex-1 flex-col gap-3 overflow-hidden">
				<div class="flex flex-wrap items-center gap-2">
					<select
						v-model="auditOutcome"
						class="h-8 rounded-md border border-input bg-background px-2.5 text-xs text-foreground"
						@change="applyAuditFilter"
					>
						<option value="all">全部结果</option>
						<option value="pending">待审批</option>
						<option value="allowed-once">已允许</option>
						<option value="rejected">已拒绝</option>
						<option value="cancelled">已取消</option>
						<option value="unavailable">超时/不可用</option>
					</select>
					<Input
						v-model="auditToolName"
						class="h-8 w-40 text-xs"
						placeholder="按工具名筛选（如 bash）"
						@keydown.enter="applyAuditFilter"
					/>
					<Button class="h-8 text-xs" size="xs" type="button" variant="outline" @click="applyAuditFilter">
						筛选
					</Button>
					<Button
						:disabled="loadingAudit"
						class="h-8 gap-1 text-xs"
						size="xs"
						type="button"
						variant="ghost"
						@click="loadAuditEvents"
					>
						<RotateCwIcon :class="loadingAudit ? 'animate-spin' : ''" class="size-3.5"/>
						<span>刷新</span>
					</Button>
				</div>

				<Alert v-if="auditError" variant="destructive">
					<AlertDescription>{{ auditError }}</AlertDescription>
				</Alert>

				<div class="min-h-0 flex-1 overflow-auto rounded-lg border border-border/70">
					<div v-if="loadingAudit && auditItems.length === 0" class="flex items-center justify-center p-10 text-xs text-muted-foreground">
						<Spinner class="mr-2"/>加载中…
					</div>
					<div v-else-if="auditItems.length === 0" class="p-10 text-center text-xs text-muted-foreground">
						暂无匹配的审批审计记录
					</div>
					<table v-else class="w-full text-left text-xs">
						<thead class="sticky top-0 border-b border-border/70 bg-muted/60 text-muted-foreground">
							<tr>
								<th class="px-3 py-2 font-medium">时间</th>
								<th class="px-3 py-2 font-medium">用户</th>
								<th class="px-3 py-2 font-medium">工具 / 目标</th>
								<th class="px-3 py-2 font-medium">理由与摘要</th>
								<th class="px-3 py-2 font-medium">结果</th>
							</tr>
						</thead>
						<tbody class="divide-y divide-border/50">
							<tr v-for="item in auditItems" :key="item.id" class="align-top">
								<td class="whitespace-nowrap px-3 py-2 tabular-nums text-muted-foreground">
									{{ formatTime(item.createdAt) }}
								</td>
								<td class="px-3 py-2">
									<div class="font-medium text-foreground">
										{{ item.displayName || item.username || item.userId }}
									</div>
									<div class="truncate text-[11px] text-muted-foreground max-w-36">
										{{ item.sessionTitle || item.sessionId }}
									</div>
								</td>
								<td class="px-3 py-2">
									<Badge class="font-mono text-[10px]" variant="outline">{{ item.toolName }}</Badge>
									<div v-if="item.requestedMode" class="mt-1 text-[11px] text-muted-foreground">
										→ {{ item.requestedMode }}
									</div>
								</td>
								<td class="max-w-sm px-3 py-2">
									<div class="text-foreground break-words">{{ item.reason || '-' }}</div>
									<div
										v-if="formatSummary(item.argsSummary)"
										class="mt-1 truncate font-mono text-[11px] text-muted-foreground"
									>
										{{ formatSummary(item.argsSummary) }}
									</div>
								</td>
								<td class="whitespace-nowrap px-3 py-2">
									<Badge
										:class="OUTCOME_LABELS[item.outcome]?.className"
										class="text-[10px] font-normal"
										variant="outline"
									>
										{{ OUTCOME_LABELS[item.outcome]?.label ?? item.outcome }}
									</Badge>
								</td>
							</tr>
						</tbody>
					</table>
				</div>

				<div class="flex items-center justify-between text-xs text-muted-foreground">
					<span>{{ pageLabel }}</span>
					<div class="flex items-center gap-2">
						<Button :disabled="!canGoPrev || loadingAudit" size="xs" type="button" variant="outline" @click="prevPage">
							上一页
						</Button>
						<Button :disabled="!canGoNext || loadingAudit" size="xs" type="button" variant="outline" @click="nextPage">
							下一页
						</Button>
					</div>
				</div>
			</div>
		</DialogContent>
	</Dialog>
</template>

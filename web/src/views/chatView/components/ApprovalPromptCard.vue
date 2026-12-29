<script lang="ts" setup>
import { ShieldAlertIcon } from '@lucide/vue'
import type { ApprovalDecision, PendingApprovalItem, SandboxMode } from '@/api/types.ts'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Spinner } from '@/components/ui/spinner'
import { useSessionCatalogStore, useSessionChatStore } from '@/stores'

const catalogStore = useSessionCatalogStore()
const chatStore = useSessionChatStore()

const TARGET_MODE_LABELS: Readonly<Record<SandboxMode, string>> = {
	'read-only': '只读',
	'workspace-write': '工作区读写',
	'danger-full-access': '完全放行'
}

function isResolving(approvalId: string): boolean {
	return chatStore.activeResolvingApprovalIds.includes(approvalId)
}

function formatArgsSummary(summary: unknown): string {
	if (summary === null || summary === undefined) return ''
	if (typeof summary === 'string') return summary
	if (typeof summary === 'object') {
		const record = summary as Record<string, unknown>
		if (typeof record.command === 'string') return record.command
		if (typeof record.path === 'string') return record.path
	}
	try {
		return JSON.stringify(summary, null, 2)
	} catch {
		return String(summary)
	}
}

function respond(item: PendingApprovalItem, decision: ApprovalDecision): void {
	const sessionId = catalogStore.activeSessionId
	if (!sessionId || isResolving(item.approvalId)) return
	void chatStore.respondApproval(sessionId, item.approvalId, decision).catch(() => {
		// 错误已写入 catalogStore.error
	})
}
</script>

<template>
	<section
		v-if="chatStore.activePendingApprovals.length > 0"
		aria-label="待审批请求"
		class="mx-auto w-full max-w-[var(--chat-max-width,56rem)] overflow-hidden rounded-[20px] border border-amber-300/80 bg-amber-50/65 shadow-[0_2px_12px_-4px_rgba(0,0,0,0.06)] dark:border-amber-800/70 dark:bg-amber-950/35"
	>
		<div class="flex items-center justify-between gap-2 border-b border-amber-200/80 px-4 py-2.5 dark:border-amber-900/70">
			<div class="flex min-w-0 items-center gap-2">
				<ShieldAlertIcon class="size-4 shrink-0 text-amber-600 dark:text-amber-400"/>
				<span class="shrink-0 text-sm font-medium text-amber-950 dark:text-amber-100">
					需要你的授权
				</span>
				<span
					class="inline-flex h-5 min-w-5 shrink-0 items-center justify-center rounded-full bg-amber-200/80 px-1.5 text-xs font-medium text-amber-900 tabular-nums dark:bg-amber-900/80 dark:text-amber-200"
				>
					{{ chatStore.activePendingApprovals.length }}
				</span>
			</div>
			<span class="truncate text-xs text-amber-800/80 dark:text-amber-300/80">
				授权仅对本次调用生效
			</span>
		</div>

		<div class="divide-y divide-amber-200/70 dark:divide-amber-900/60">
			<div
				v-for="item in chatStore.activePendingApprovals"
				:key="item.approvalId"
				class="space-y-2.5 px-4 py-3"
			>
				<div class="flex flex-wrap items-center gap-2">
					<Badge
						class="border-amber-300/90 bg-background/80 font-mono text-[11px] font-medium text-foreground dark:border-amber-800"
						variant="outline"
					>
						{{ item.toolName }}
					</Badge>
					<Badge
						v-if="item.targetMode"
						class="border-amber-300/70 bg-amber-100/80 text-[11px] font-normal text-amber-900 dark:border-amber-800/70 dark:bg-amber-900/50 dark:text-amber-200"
						variant="outline"
					>
						请求提权至：{{ TARGET_MODE_LABELS[item.targetMode] }}
					</Badge>
				</div>

				<p class="text-sm leading-relaxed text-amber-950/95 dark:text-amber-100/95">
					{{ item.reason }}
				</p>

				<pre
					v-if="formatArgsSummary(item.argsSummary)"
					class="max-h-32 overflow-auto rounded-lg border border-amber-200/80 bg-background/90 px-3 py-2 font-mono text-xs whitespace-pre-wrap break-all text-foreground dark:border-amber-900/70 dark:bg-background/60"
				>{{ formatArgsSummary(item.argsSummary) }}</pre>

				<div class="flex items-center justify-end gap-2 pt-0.5">
					<Button
						:disabled="isResolving(item.approvalId)"
						size="sm"
						type="button"
						variant="outline"
						@click="respond(item, 'reject')"
					>
						拒绝
					</Button>
					<Button
						:disabled="isResolving(item.approvalId)"
						size="sm"
						type="button"
						variant="default"
						@click="respond(item, 'allow_once')"
					>
						<Spinner v-if="isResolving(item.approvalId)"/>
						<span>仅本次允许</span>
					</Button>
				</div>
			</div>
		</div>
	</section>
</template>

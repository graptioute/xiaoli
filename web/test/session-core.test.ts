import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import type { ChatMessage } from '../src/api/types.ts'
import {
	acceptDetailSeq,
	claimDoneKey,
	consumeReloadOnDone,
	createEmptySyncFields,
	decideSnapshotHistorySync,
	getResumeCursorFromSync,
	markReloadOnDone,
	markStaleAtBoundary,
	resolveSnapshotStatus,
	syncSnapshotCursor
} from '../src/composables/realtime/streamSync.ts'
import { createDeltaBuffer, type DeltaScheduler } from '../src/stores/session/chat/deltaBuffer.ts'
import {
	appendChunksToMessages,
	appendErrorAndStopStreaming,
	appendOptimisticUserMessage,
	appendToolStartPart,
	applyToolEndPart,
	endStreamingTail,
	mergeLatestHistoryPage,
	prependOlderHistoryPage
} from '../src/stores/session/chat/messageOps.ts'
import type { DeltaChunk } from '../src/stores/session/types.ts'

describe('streamSync', () => {
	it('enforces monotonic seq within the same epoch and resets on epoch change', () => {
		const sync = createEmptySyncFields()
		assert.equal(acceptDetailSeq(sync, 1, 'e1'), true)
		assert.equal(acceptDetailSeq(sync, 1, 'e1'), false)
		assert.equal(acceptDetailSeq(sync, 0, 'e1'), false)
		assert.equal(acceptDetailSeq(sync, 2, 'e1'), true)
		assert.deepEqual(sync.cursor, { epoch: 'e1', seq: 2 })

		// 切换 epoch 时即使 seq 归零也应重置接受
		assert.equal(acceptDetailSeq(sync, 1, 'e2'), true)
		assert.deepEqual(sync.cursor, { epoch: 'e2', seq: 1 })
	})

	it('syncs snapshot cursor, detects epoch change, and clears cursor when unresumed without epoch', () => {
		const sync = createEmptySyncFields()
		acceptDetailSeq(sync, 5, 'e1')

		const r1 = syncSnapshotCursor(sync, { epoch: 'e2', latestSeq: 3, resumed: false })
		assert.equal(r1.epochChanged, true)
		assert.deepEqual(r1.prevCursor, { epoch: 'e1', seq: 5 })
		assert.deepEqual(sync.cursor, { epoch: 'e2', seq: 3 })

		const r2 = syncSnapshotCursor(sync, { epoch: null, latestSeq: 0, resumed: false })
		assert.equal(r2.epochChanged, false)
		assert.equal(sync.cursor, null)
	})

	it('deduplicates done keys across channels and handles missing seq safely', () => {
		const sync = createEmptySyncFields()
		assert.deepEqual(claimDoneKey(sync, undefined, 'e1'), { alreadyClaimed: false })
		assert.deepEqual(claimDoneKey(sync, 10, 'e1'), { alreadyClaimed: false })
		assert.deepEqual(claimDoneKey(sync, 10, 'e1'), { alreadyClaimed: true })
		assert.deepEqual(claimDoneKey(sync, 10, 'e2'), { alreadyClaimed: false })
		assert.deepEqual(claimDoneKey(sync, 12, null), { alreadyClaimed: false })
		assert.deepEqual(claimDoneKey(sync, 12, null), { alreadyClaimed: true })
	})

	it('manages explicit CacheSyncState transitions without downgrading stale to reload_on_done', () => {
		const sync = createEmptySyncFields()
		sync.cursor = { epoch: 'e1', seq: 5 }

		assert.deepEqual(getResumeCursorFromSync(sync, false), { epoch: 'e1', seq: 5 })
		assert.equal(consumeReloadOnDone(sync), false)

		markReloadOnDone(sync)
		assert.equal(sync.cacheState, 'reload_on_done')
		assert.equal(consumeReloadOnDone(sync), true)
		assert.equal(sync.cacheState, 'fresh')

		sync.cacheState = 'fresh'
		markStaleAtBoundary(sync, 'e1', 42)
		assert.equal(sync.cacheState, 'stale')
		assert.deepEqual(sync.cursor, { epoch: 'e1', seq: 42 })

		markStaleAtBoundary(sync, null, undefined)
		assert.equal(sync.cacheState, 'stale')
		assert.equal(sync.cursor, null)

		markReloadOnDone(sync)
		assert.equal(sync.cacheState, 'stale')
		assert.equal(getResumeCursorFromSync(sync, false), null)
		sync.cursor = { epoch: 'e1', seq: 5 }
		assert.deepEqual(getResumeCursorFromSync(sync, true), { epoch: 'e1', seq: 5 })
	})

	it('resolves snapshot status while preserving optimistic starting during send', () => {
		assert.equal(resolveSnapshotStatus({ status: 'idle', latestSeq: 0 }, true), 'starting')
		assert.equal(resolveSnapshotStatus({ status: 'idle', latestSeq: 1 }, true), 'idle')
		assert.equal(resolveSnapshotStatus({ status: 'running', latestSeq: 0 }, true), 'running')
		assert.equal(resolveSnapshotStatus({ status: 'idle', latestSeq: 0 }, false), 'idle')
	})

	it('decides snapshot history sync strategy clearly', () => {
		const base = {
			resumed: false,
			historyLoaded: true,
			isRunning: false,
			epochChanged: false,
			prevSeq: 4,
			latestSeq: 4,
			hadActiveStreaming: false,
			wasBusyLocally: false
		}
		assert.equal(decideSnapshotHistorySync({ ...base, resumed: true, epochChanged: true }), 'none')
		assert.equal(decideSnapshotHistorySync({ ...base, historyLoaded: false, epochChanged: true }), 'none')
		assert.equal(decideSnapshotHistorySync(base), 'none')
		assert.equal(decideSnapshotHistorySync({ ...base, latestSeq: 5 }), 'reload_now')
		assert.equal(decideSnapshotHistorySync({ ...base, epochChanged: true }), 'reload_now')
		assert.equal(decideSnapshotHistorySync({ ...base, hadActiveStreaming: true }), 'reload_now')
		assert.equal(decideSnapshotHistorySync({ ...base, wasBusyLocally: true }), 'reload_now')

		assert.equal(decideSnapshotHistorySync({ ...base, isRunning: true }), 'none')
		assert.equal(decideSnapshotHistorySync({ ...base, isRunning: true, latestSeq: 5 }), 'reload_on_done')
		assert.equal(decideSnapshotHistorySync({ ...base, isRunning: true, epochChanged: true }), 'reload_on_done')
		assert.equal(decideSnapshotHistorySync({ ...base, isRunning: true, hadActiveStreaming: true }), 'reload_on_done')
		assert.equal(decideSnapshotHistorySync({ ...base, isRunning: true, wasBusyLocally: true, latestSeq: 1 }), 'reload_on_done')
	})
})

describe('deltaBuffer', () => {
	function createFakeScheduler() {
		let nextId = 1
		const queue = new Map<number, () => void>()
		const scheduler: DeltaScheduler = {
			requestFrame(cb) {
				const id = nextId++
				queue.set(id, cb)
				return id
			},
			cancelFrame(handle) {
				queue.delete(handle)
			}
		}
		function runFrame() {
			const callbacks = [...queue.values()]
			queue.clear()
			for (const cb of callbacks) cb()
		}
		return { scheduler, runFrame, pendingFrames: () => queue.size }
	}

	it('coalesces adjacent same-kind chunks and preserves kind switches within one frame', () => {
		const fake = createFakeScheduler()
		const flushed: Array<{ sessionId: string; chunks: DeltaChunk[] }> = []
		const buffer = createDeltaBuffer((sessionId, chunks) => {
			flushed.push({ sessionId, chunks })
		}, fake.scheduler)

		buffer.push('s1', 'thinking', 'A')
		buffer.push('s1', 'thinking', 'B')
		buffer.push('s1', 'text', 'Hello ')
		buffer.push('s1', 'text', 'World')
		buffer.push('s1', 'thinking', '!')
		assert.equal(flushed.length, 0)
		assert.equal(fake.pendingFrames(), 1)

		fake.runFrame()
		assert.deepEqual(flushed, [
			{
				sessionId: 's1',
				chunks: [
					{ kind: 'thinking', text: 'AB' },
					{ kind: 'text', text: 'Hello World' },
					{ kind: 'thinking', text: '!' }
				]
			}
		])
	})

	it('isolates concurrent sessions and supports flushSession, flushAll, and clear', () => {
		const fake = createFakeScheduler()
		const flushed: Array<{ sessionId: string; chunks: DeltaChunk[] }> = []
		const buffer = createDeltaBuffer((sessionId, chunks) => {
			flushed.push({ sessionId, chunks })
		}, fake.scheduler)

		buffer.push('s1', 'text', 'one')
		buffer.push('s2', 'text', 'two')
		buffer.flushSession('s1')
		assert.deepEqual(flushed, [{ sessionId: 's1', chunks: [{ kind: 'text', text: 'one' }] }])
		assert.equal(fake.pendingFrames(), 1)

		buffer.flushAll()
		assert.deepEqual(flushed, [
			{ sessionId: 's1', chunks: [{ kind: 'text', text: 'one' }] },
			{ sessionId: 's2', chunks: [{ kind: 'text', text: 'two' }] }
		])
		assert.equal(fake.pendingFrames(), 0)

		buffer.push('s3', 'text', 'dropped')
		buffer.clear()
		fake.runFrame()
		assert.equal(flushed.length, 2)
		assert.equal(fake.pendingFrames(), 0)
	})
})

describe('messageOps', () => {
	it('appends user messages, chunks, tool calls, findLast results, and errors cleanly', () => {
		const messages: ChatMessage[] = []
		appendOptimisticUserMessage(messages, 'hi', 'new', () => 'u1', '2026-01-01T00:00:00Z')
		assert.equal(messages.length, 1)

		appendChunksToMessages(messages, [
			{ kind: 'thinking', text: 'let me ' },
			{ kind: 'thinking', text: 'check' },
			{ kind: 'text', text: 'ok' }
		])
		appendToolStartPart(messages, { call_id: 'c1', name: 'read', args: { path: 'a.ts' } })
		appendToolStartPart(messages, { call_id: 'c1', name: 'read', args: { path: 'b.ts' } })
		applyToolEndPart(messages, {
			call_id: 'c1',
			name: 'read',
			is_error: false,
			duration_ms: 12,
			result: 'done-b'
		})
		applyToolEndPart(messages, {
			call_id: 'c2',
			name: 'write',
			is_error: true,
			duration_ms: 5,
			result: 'err'
		})

		const assistant = messages[1]
		assert.equal(assistant?.role, 'assistant')
		assert.equal(assistant?.streaming, true)
		assert.equal(assistant?.parts?.length, 5)
		assert.deepEqual(assistant?.parts?.[0], { type: 'thinking', text: 'let me check' })
		assert.deepEqual(assistant?.parts?.[1], { type: 'text', text: 'ok' })
		// findLast 应命中第二条同 callId 工具卡片
		assert.equal(assistant?.parts?.[2]?.type === 'tool' && assistant.parts[2].status, 'running')
		assert.equal(assistant?.parts?.[3]?.type === 'tool' && assistant.parts[3].status, 'done')
		assert.equal(assistant?.parts?.[3]?.type === 'tool' && assistant.parts[3].result, 'done-b')
		// 未命中的 callId 应兜底追加
		assert.equal(assistant?.parts?.[4]?.type === 'tool' && assistant.parts[4].status, 'error')

		appendErrorAndStopStreaming(messages, 'boom')
		assert.equal(assistant?.streaming, false)
		assert.deepEqual(assistant?.parts?.[5], { type: 'error', message: 'boom' })
	})

	it('ends streaming tail, records provider/model, and marks aborted even if streaming was already false', () => {
		const messages: ChatMessage[] = [
			{ id: 'a1', role: 'assistant', createdAt: 't', parts: [], streaming: true }
		]
		endStreamingTail(messages, { provider: 'deepseek', model: 'deepseek-chat' })
		assert.equal(messages[0]?.streaming, false)
		assert.equal(messages[0]?.aborted, undefined)
		assert.equal(messages[0]?.provider, 'deepseek')
		assert.equal(messages[0]?.model, 'deepseek-chat')

		endStreamingTail(messages, { aborted: true })
		assert.equal(messages[0]?.aborted, true)
	})

	it('merges latest history page while guarding ghost streaming bubbles', () => {
		const tail: ChatMessage = {
			id: 'stream-1',
			role: 'assistant',
			createdAt: 't2',
			parts: [{ type: 'text', text: 'partial' }],
			streaming: true
		}
		const page: ChatMessage[] = [{ id: 'm1', role: 'user', createdAt: 't1', text: 'q' }]

		assert.deepEqual(mergeLatestHistoryPage([tail], page, true), [...page, tail])
		assert.deepEqual(mergeLatestHistoryPage([], page, true), page)
		assert.deepEqual(mergeLatestHistoryPage([tail], page, false), page)
	})

	it('prepends older history page while deduplicating overlapping ids', () => {
		const existing: ChatMessage[] = [
			{ id: 'm2', role: 'user', createdAt: 't2', text: '2' },
			{ id: 'm3', role: 'assistant', createdAt: 't3', parts: [] }
		]
		const olderPage: ChatMessage[] = [
			{ id: 'm1', role: 'user', createdAt: 't1', text: '1' },
			{ id: 'm2', role: 'user', createdAt: 't2', text: '2-dup' }
		]
		const merged = prependOlderHistoryPage(existing, olderPage)
		assert.deepEqual(
			merged.map((m) => m.id),
			['m1', 'm2', 'm3']
		)
	})

	it('attaches metadata to optimistic user messages when provided', () => {
		const messages: ChatMessage[] = []
		const att = {
			id: 'att-1',
			name: 'doc.md',
			path: '.xiaoli/uploads/att-1/doc.md',
			mime: 'text/markdown; charset=utf-8',
			size: 42,
			kind: 'file' as const
		}
		appendOptimisticUserMessage(messages, '', 'new', () => 'u-att', '2026-01-01T00:00:00Z', [att])
		assert.deepEqual(messages[0], {
			id: 'u-att',
			role: 'user',
			createdAt: '2026-01-01T00:00:00Z',
			text: '',
			attachments: [att],
			behavior: 'new'
		})
	})
})

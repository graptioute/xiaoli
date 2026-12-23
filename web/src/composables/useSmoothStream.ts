import { type MaybeRefOrGetter, onScopeDispose, ref, type Ref, toValue, watch } from 'vue'

export type UseSmoothStreamOptions = {
	source: MaybeRefOrGetter<string>
	streaming: MaybeRefOrGetter<boolean>
}

const FRAME_MS = 16.67
const BASE_CHARS_PER_FRAME = 2
const CATCH_UP_RATIO = 0.14
const SNAP_BACKLOG_THRESHOLD = 2

export function useSmoothStream(options: UseSmoothStreamOptions): Readonly<Ref<string>> {
	const prefersReducedMotion =
		typeof window !== 'undefined' &&
		Boolean(window.matchMedia?.('(prefers-reduced-motion: reduce)').matches)

	const displayed = ref(toValue(options.source))
	let cursor = displayed.value.length
	let rafId: number | null = null
	let lastFrameTime: number | null = null

	function cancelFrame(): void {
		if (rafId !== null && typeof window !== 'undefined') {
			window.cancelAnimationFrame(rafId)
		}
		rafId = null
		lastFrameTime = null
	}

	function syncImmediate(target: string): void {
		cancelFrame()
		cursor = target.length
		if (displayed.value !== target) {
			displayed.value = target
		}
	}

	function tick(now: number): void {
		rafId = null
		const target = toValue(options.source)
		const isStreaming = toValue(options.streaming)

		if (!isStreaming || prefersReducedMotion || !target.startsWith(displayed.value)) {
			syncImmediate(target)
			return
		}

		const backlog = target.length - cursor
		if (backlog <= 0) {
			lastFrameTime = null
			return
		}

		if (backlog <= SNAP_BACKLOG_THRESHOLD) {
			syncImmediate(target)
			return
		}

		const dt =
			lastFrameTime !== null ? Math.min(64, Math.max(8, now - lastFrameTime)) : FRAME_MS
		lastFrameTime = now

		const catchUp = backlog * CATCH_UP_RATIO
		const step = Math.max(1, Math.round(Math.max(BASE_CHARS_PER_FRAME, catchUp) * (dt / FRAME_MS)))
		let nextCursor = Math.min(target.length, cursor + step)

		// Avoid splitting UTF-16 surrogate pairs (e.g. emojis) mid-stream.
		if (nextCursor < target.length) {
			const code = target.charCodeAt(nextCursor - 1)
			if (code >= 0xd800 && code <= 0xdbff) {
				nextCursor += 1
			}
		}

		cursor = nextCursor
		displayed.value = target.slice(0, cursor)

		if (cursor < target.length) {
			rafId = window.requestAnimationFrame(tick)
		} else {
			lastFrameTime = null
		}
	}

	function ensureLoop(): void {
		if (rafId !== null || typeof window === 'undefined') return
		rafId = window.requestAnimationFrame(tick)
	}

	watch(
		() => [toValue(options.source), toValue(options.streaming)] as const,
		([target, isStreaming]) => {
			if (!isStreaming || prefersReducedMotion) {
				syncImmediate(target)
				return
			}

			if (!target.startsWith(displayed.value)) {
				syncImmediate(target)
				return
			}

			if (target.length > cursor) {
				ensureLoop()
			}
		}
	)

	onScopeDispose(() => {
		cancelFrame()
	})

	return displayed
}

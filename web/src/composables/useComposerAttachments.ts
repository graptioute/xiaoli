import { computed, onUnmounted, ref, type Ref } from 'vue'
import type { MessageAttachment } from '../api/types.ts'
import { deleteWorkspaceUpload, uploadWorkspaceFile } from '../api/uploads.ts'

export const MAX_ATTACHMENTS_PER_MESSAGE = 10
export const MAX_IMAGES_PER_MESSAGE = 5
export const MAX_UPLOAD_FILE_BYTES = 20 * 1024 * 1024
export const MAX_UPLOAD_IMAGE_BYTES = 10 * 1024 * 1024
const MAX_CONCURRENT_UPLOADS = 3

export type ComposerAttachmentState =
	| { status: 'uploading'; progress: number }
	| { status: 'ready'; attachment: MessageAttachment }
	| { status: 'error'; message: string }

export type ComposerAttachmentItem = {
	localId: string
	file: File
	name: string
	size: number
	isImageCandidate: boolean
	previewUrl: string | null
	state: ComposerAttachmentState
}

function createLocalId(): string {
	if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
		return crypto.randomUUID()
	}
	return `att-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`
}

function isSafePreviewImageFile(file: File): boolean {
	const mime = file.type.toLowerCase()
	return mime.startsWith('image/') && mime !== 'image/svg+xml'
}

export function formatAttachmentSize(bytes: number): string {
	if (bytes < 1024) return `${bytes} B`
	if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1).replace(/\.0$/, '')} KB`
	return `${(bytes / (1024 * 1024)).toFixed(1).replace(/\.0$/, '')} MB`
}

function isAbortError(error: unknown): boolean {
	return error instanceof DOMException && error.name === 'AbortError'
}

export function useComposerAttachments(workspaceId: Ref<string | null>) {
	const items = ref<ComposerAttachmentItem[]>([])
	const validationError = ref<string | null>(null)

	const controllers = new Map<string, AbortController>()
	const pendingQueue: string[] = []
	let activeUploads = 0
	let disposed = false

	const hasUploading = computed(() =>
		items.value.some((item) => item.state.status === 'uploading')
	)
	const hasError = computed(() => items.value.some((item) => item.state.status === 'error'))
	const readyAttachments = computed<MessageAttachment[]>(() =>
		items.value.flatMap((item) =>
			item.state.status === 'ready' ? [item.state.attachment] : []
		)
	)
	const hasImageAttachment = computed(() =>
		items.value.some((item) =>
			item.state.status === 'ready'
				? item.state.attachment.kind === 'image'
				: item.isImageCandidate
		)
	)

	function revokePreviewUrl(url: string | null): void {
		if (url && typeof URL !== 'undefined' && typeof URL.revokeObjectURL === 'function') {
			URL.revokeObjectURL(url)
		}
	}

	function findItem(localId: string): ComposerAttachmentItem | undefined {
		return items.value.find((item) => item.localId === localId)
	}

	function removeFromPendingQueue(localId: string): void {
		const idx = pendingQueue.indexOf(localId)
		if (idx !== -1) {
			pendingQueue.splice(idx, 1)
		}
	}

	function pumpUploadQueue(): void {
		const activeWorkspaceId = workspaceId.value
		if (disposed || !activeWorkspaceId) {
			return
		}
		while (activeUploads < MAX_CONCURRENT_UPLOADS && pendingQueue.length > 0) {
			const nextLocalId = pendingQueue.shift()
			if (!nextLocalId) continue
			const target = findItem(nextLocalId)
			if (!target || target.state.status !== 'uploading') {
				continue
			}
			void startUpload(nextLocalId, activeWorkspaceId)
		}
	}

	async function startUpload(localId: string, targetWorkspaceId: string): Promise<void> {
		const item = findItem(localId)
		if (!item) return

		const controller = new AbortController()
		controllers.set(localId, controller)
		activeUploads += 1

		try {
			const uploaded = await uploadWorkspaceFile(targetWorkspaceId, item.file, {
				signal: controller.signal,
				onProgress: (percent) => {
					const current = findItem(localId)
					if (current && current.state.status === 'uploading') {
						current.state = { status: 'uploading', progress: percent }
					}
				}
			})

			if (disposed || workspaceId.value !== targetWorkspaceId || !findItem(localId)) {
				void deleteWorkspaceUpload(targetWorkspaceId, uploaded.id).catch(() => undefined)
				return
			}

			const current = findItem(localId)
			if (current) {
				current.state = { status: 'ready', attachment: uploaded }
			}
		} catch (err) {
			if (isAbortError(err) || disposed || workspaceId.value !== targetWorkspaceId) {
				return
			}
			const current = findItem(localId)
			if (current) {
				current.state = {
					status: 'error',
					message: err instanceof Error ? err.message : '上传失败'
				}
			}
		} finally {
			if (controllers.get(localId) === controller) {
				controllers.delete(localId)
			}
			activeUploads = Math.max(0, activeUploads - 1)
			pumpUploadQueue()
		}
	}

	function validateCandidateFile(file: File, currentCount: number, currentImageCount: number): string | null {
		if (currentCount >= MAX_ATTACHMENTS_PER_MESSAGE) {
			return `单条消息最多添加 ${MAX_ATTACHMENTS_PER_MESSAGE} 个附件`
		}
		const isImg = isSafePreviewImageFile(file)
		if (isImg && currentImageCount >= MAX_IMAGES_PER_MESSAGE) {
			return `单条消息最多添加 ${MAX_IMAGES_PER_MESSAGE} 张图片`
		}
		if (file.size > MAX_UPLOAD_FILE_BYTES) {
			return `文件「${file.name}」超过 ${formatAttachmentSize(MAX_UPLOAD_FILE_BYTES)} 上限`
		}
		if (isImg && file.size > MAX_UPLOAD_IMAGE_BYTES) {
			return `图片「${file.name}」超过 ${formatAttachmentSize(MAX_UPLOAD_IMAGE_BYTES)} 上限`
		}
		return null
	}

	function addFiles(input: FileList | File[]): void {
		const activeWorkspaceId = workspaceId.value
		if (!activeWorkspaceId) {
			validationError.value = '请先选择工作区后再上传文件'
			return
		}

		const files = Array.from(input)
		if (files.length === 0) return

		validationError.value = null
		const warnings: string[] = []
		let nextCount = items.value.length
		let nextImageCount = items.value.filter((item) =>
			item.state.status === 'ready'
				? item.state.attachment.kind === 'image'
				: item.isImageCandidate
		).length

		for (const file of files) {
			const error = validateCandidateFile(file, nextCount, nextImageCount)
			if (error) {
				warnings.push(error)
				continue
			}

			const isImg = isSafePreviewImageFile(file)
			const localId = createLocalId()
			const previewUrl =
				isImg && typeof URL !== 'undefined' && typeof URL.createObjectURL === 'function'
					? URL.createObjectURL(file)
					: null

			items.value.push({
				localId,
				file,
				name: file.name || '未命名文件',
				size: file.size,
				isImageCandidate: isImg,
				previewUrl,
				state: { status: 'uploading', progress: 0 }
			})
			pendingQueue.push(localId)
			nextCount += 1
			if (isImg) {
				nextImageCount += 1
			}
		}

		if (warnings.length > 0) {
			validationError.value = warnings[0] ?? null
		}
		pumpUploadQueue()
	}

	function retryAttachment(localId: string): void {
		const item = findItem(localId)
		if (!item || item.state.status !== 'error') return
		validationError.value = null
		item.state = { status: 'uploading', progress: 0 }
		removeFromPendingQueue(localId)
		pendingQueue.push(localId)
		pumpUploadQueue()
	}

	function removeAttachment(localId: string): void {
		const item = findItem(localId)
		if (!item) return

		removeFromPendingQueue(localId)
		const controller = controllers.get(localId)
		if (controller) {
			controller.abort()
			controllers.delete(localId)
		}

		revokePreviewUrl(item.previewUrl)
		items.value = items.value.filter((entry) => entry.localId !== localId)

		const activeWorkspaceId = workspaceId.value
		if (item.state.status === 'ready' && activeWorkspaceId) {
			void deleteWorkspaceUpload(activeWorkspaceId, item.state.attachment.id).catch(() => undefined)
		}
	}

	function clearAll(options?: { deleteRemote?: boolean }): void {
		const shouldDelete = options?.deleteRemote ?? false
		const activeWorkspaceId = workspaceId.value
		const snapshot = items.value

		pendingQueue.length = 0
		for (const controller of controllers.values()) {
			controller.abort()
		}
		controllers.clear()

		for (const item of snapshot) {
			revokePreviewUrl(item.previewUrl)
			if (shouldDelete && item.state.status === 'ready' && activeWorkspaceId) {
				void deleteWorkspaceUpload(activeWorkspaceId, item.state.attachment.id).catch(() => undefined)
			}
		}

		items.value = []
		validationError.value = null
	}

	function consumeReadyAttachments(): MessageAttachment[] {
		const attachments = readyAttachments.value.slice()
		clearAll({ deleteRemote: false })
		return attachments
	}

	onUnmounted(() => {
		disposed = true
		clearAll({ deleteRemote: false })
	})

	return {
		items,
		validationError,
		hasUploading,
		hasError,
		readyAttachments,
		hasImageAttachment,
		addFiles,
		retryAttachment,
		removeAttachment,
		clearAll,
		consumeReadyAttachments
	}
}

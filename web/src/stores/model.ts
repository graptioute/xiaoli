import { defineStore } from 'pinia'
import { computed, ref } from 'vue'
import * as modelsApi from '../api/models.ts'
import type { PublicModelView, ThinkingLevel } from '@/api/types.ts'

const LAST_MODEL_STORAGE_KEY = 'xiaoli:last-model-id'
const LAST_THINKING_STORAGE_KEY = 'xiaoli:last-thinking'

const VALID_THINKING_LEVELS: readonly ThinkingLevel[] = [
	'off',
	'minimal',
	'low',
	'medium',
	'high',
	'xhigh',
	'max'
]

function readStorage(key: string): string | null {
	try {
		return typeof window === 'undefined' ? null : window.localStorage.getItem(key)
	} catch {
		return null
	}
}

function writeStorage(key: string, value: string | null): void {
	try {
		if (typeof window === 'undefined') return
		if (value === null) {
			window.localStorage.removeItem(key)
		} else {
			window.localStorage.setItem(key, value)
		}
	} catch {
		// 忽略隐私模式或配额异常
	}
}

function parseThinkingLevel(raw: string | null | undefined): ThinkingLevel | null {
	if (!raw) return null
	return (VALID_THINKING_LEVELS as readonly string[]).includes(raw)
		? (raw as ThinkingLevel)
		: null
}

function normalizeThinkingForModel(
	model: PublicModelView | undefined,
	requested: ThinkingLevel | null | undefined
): ThinkingLevel | null {
	if (!model || !model.reasoning) {
		return null
	}
	return requested ?? model.defaultThinking ?? 'medium'
}

export const useModelStore = defineStore('model', () => {
	const models = ref<PublicModelView[]>([])
	const loading = ref(false)
	const loaded = ref(false)
	const error = ref<string | null>(null)
	const draftModelId = ref<string | null>(null)
	const draftThinking = ref<ThinkingLevel | null>(null)

	const defaultModel = computed<PublicModelView | null>(() => {
		return models.value.find((m) => m.isDefault) ?? models.value[0] ?? null
	})

	const activeDraftModel = computed<PublicModelView | null>(() => {
		if (!draftModelId.value) return null
		return models.value.find((m) => m.id === draftModelId.value) ?? null
	})

	function findById(id: string | null | undefined): PublicModelView | undefined {
		if (!id) return undefined
		return models.value.find((m) => m.id === id)
	}

	function resolveDisplayName(provider?: string | null, modelId?: string | null): string | null {
		if (!modelId) return null
		const exact = provider
			? models.value.find((m) => m.providerCode === provider && m.modelId === modelId)
			: models.value.find((m) => `${m.providerCode}/${m.modelId}` === modelId || m.modelId === modelId)
		return exact?.displayName ?? modelId
	}

	function syncDraftSelection(): void {
		const storedId = readStorage(LAST_MODEL_STORAGE_KEY)
		const storedThinking = parseThinkingLevel(readStorage(LAST_THINKING_STORAGE_KEY))
		const candidate =
			findById(draftModelId.value) ??
			findById(storedId) ??
			defaultModel.value ??
			undefined

		draftModelId.value = candidate?.id ?? null
		draftThinking.value = normalizeThinkingForModel(candidate, draftThinking.value ?? storedThinking)
	}

	function rememberModelSelection(modelId: string, thinking: ThinkingLevel | null): void {
		writeStorage(LAST_MODEL_STORAGE_KEY, modelId)
		writeStorage(LAST_THINKING_STORAGE_KEY, thinking)
	}

	function setDraftSelection(modelId: string, thinking?: ThinkingLevel | null): void {
		const target = findById(modelId)
		if (!target) return
		draftModelId.value = target.id
		draftThinking.value = normalizeThinkingForModel(
			target,
			thinking === undefined ? draftThinking.value : thinking
		)
		rememberModelSelection(target.id, draftThinking.value)
	}

	async function loadModels(force = false): Promise<PublicModelView[]> {
		if (loaded.value && !force) {
			return models.value
		}
		loading.value = true
		error.value = null
		try {
			models.value = await modelsApi.listModels()
			loaded.value = true
			syncDraftSelection()
			return models.value
		} catch (err) {
			error.value = err instanceof Error ? err.message : '加载模型列表失败'
			return models.value
		} finally {
			loading.value = false
		}
	}

	function reset(): void {
		models.value = []
		loading.value = false
		loaded.value = false
		error.value = null
		draftModelId.value = null
		draftThinking.value = null
	}

	return {
		models,
		loading,
		loaded,
		error,
		draftModelId,
		draftThinking,
		defaultModel,
		activeDraftModel,
		findById,
		resolveDisplayName,
		rememberModelSelection,
		setDraftSelection,
		loadModels,
		reset
	}
})

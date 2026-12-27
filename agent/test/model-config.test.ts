import { ModelRuntime } from '@earendil-works/pi-coding-agent'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, it } from 'node:test'
import {
	createModelRegistryState,
	extractInitModelConfig,
	resolveAndRegisterModel,
	resolveEffectiveThinkingLevel
} from '../src/session/runtime/model-config.ts'

describe('agent runtime model-config', () => {
	const dirs: string[] = []

	afterEach(() => {
		while (dirs.length > 0) {
			const dir = dirs.pop()
			if (dir) {
				rmSync(dir, { recursive: true, force: true })
			}
		}
	})

	it('accumulates multiple models under the same custom provider without overwriting', async () => {
		const dir = mkdtempSync(join(tmpdir(), 'xiaoli-model-cfg-'))
		dirs.push(dir)

		const runtime = await ModelRuntime.create({
			authPath: join(dir, 'auth.json'),
			modelsPath: join(dir, 'models.json'),
		})
		const state = createModelRegistryState()

		const m1 = await resolveAndRegisterModel(runtime, state, {
			provider: 'internal-gw',
			model: 'model-alpha',
			display_name: 'Model Alpha',
			api: 'openai-completions',
			base_url: 'https://gw.example.com/v1',
			api_key: 'sk-alpha',
			reasoning: true,
			context_window: 64_000,
			max_tokens: 4_096,
			thinking_level: 'high',
		})

		const m2 = await resolveAndRegisterModel(runtime, state, {
			provider: 'internal-gw',
			model: 'model-beta',
			display_name: 'Model Beta',
			api: 'openai-completions',
			base_url: 'https://gw.example.com/v1',
			api_key: 'sk-alpha',
			reasoning: false,
			context_window: 128_000,
			max_tokens: 8_192,
		})

		assert.equal(m1.id, 'model-alpha')
		assert.equal(m1.reasoning, true)
		assert.equal(m1.contextWindow, 64_000)
		assert.equal(m2.id, 'model-beta')
		assert.equal(m2.reasoning, false)
		assert.equal(m2.maxTokens, 8_192)

		// 注册 model-beta 后 model-alpha 仍必须可检索到
		assert.equal(runtime.getModel('internal-gw', 'model-alpha')?.id, 'model-alpha')
		assert.equal(runtime.getModel('internal-gw', 'model-beta')?.id, 'model-beta')
		const auth = await runtime.checkAuth('internal-gw')
		assert.ok(auth)
		assert.equal(auth.type, 'api_key')
	})

	it('normalizes effective thinking level based on reasoning flag', () => {
		assert.equal(
			resolveEffectiveThinkingLevel({ provider: 'p', model: 'm', thinking_level: 'high' }, false),
			'off',
		)
		assert.equal(
			resolveEffectiveThinkingLevel({ provider: 'p', model: 'm', thinking_level: 'high' }, true),
			'high',
		)
		assert.equal(
			resolveEffectiveThinkingLevel({ provider: 'p', model: 'm' }, true),
			undefined,
		)
	})

	it('extracts structured model_config first, falls back to flat fields, and returns null when incomplete', () => {
		const base = { cwd: '/w', agent_dir: '/a', session_dir: '/s', session_file: null }
		assert.deepEqual(
			extractInitModelConfig({
				...base,
				provider: 'flat-p',
				model: 'flat-m',
				model_config: { provider: 'struct-p', model: 'struct-m', thinking_level: 'medium' },
			}),
			{ provider: 'struct-p', model: 'struct-m', thinking_level: 'medium' },
		)
		assert.deepEqual(
			extractInitModelConfig({
				...base,
				provider: 'deepseek',
				model: 'deepseek-chat',
				api_key: 'sk-test',
				max_tokens: 4096,
			}),
			{ provider: 'deepseek', model: 'deepseek-chat', api_key: 'sk-test', max_tokens: 4096 },
		)
		assert.equal(extractInitModelConfig({ ...base, provider: 'deepseek' }), null)
	})
})

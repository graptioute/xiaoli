import assert from 'node:assert/strict'
import { mkdtemp, mkdir, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { after, before, describe, it } from 'node:test'
import { FileServiceError } from '../src/files/errors.ts'
import {
	listWorkspaceDir,
	MAX_TEXT_PREVIEW_BYTES,
	readWorkspaceFile,
} from '../src/files/workspace-files.service.ts'
import { normalizeWorkspaceRelativePath } from '../src/files/workspace-path.ts'
import { createAgentService } from '../src/http/server.ts'

describe('workspace path normalization', () => {
	it('normalizes root and relative POSIX paths', () => {
		assert.equal(normalizeWorkspaceRelativePath(), '')
		assert.equal(normalizeWorkspaceRelativePath(''), '')
		assert.equal(normalizeWorkspaceRelativePath('.'), '')
		assert.equal(normalizeWorkspaceRelativePath('/'), '')
		assert.equal(normalizeWorkspaceRelativePath('src//components\\App.vue'), 'src/components/App.vue')
		assert.equal(normalizeWorkspaceRelativePath('./docs/README.md'), 'docs/README.md')
	})

	it('rejects absolute paths, null bytes, and parent traversal', () => {
		assert.throws(() => normalizeWorkspaceRelativePath('/etc/passwd'), FileServiceError)
		assert.throws(() => normalizeWorkspaceRelativePath('C:\\Windows\\win.ini'), FileServiceError)
		assert.throws(() => normalizeWorkspaceRelativePath('../other'), FileServiceError)
		assert.throws(() => normalizeWorkspaceRelativePath('src/../../secret'), FileServiceError)
		assert.throws(() => normalizeWorkspaceRelativePath('a\0b.txt'), FileServiceError)
	})
})

describe('workspace files service & routes', () => {
	let usersRoot = ''
	const userId = 'u-test-1'
	const workspaceId = 'ws-main'
	let wsDir = ''
	let secretFile = ''

	before(async () => {
		usersRoot = await mkdtemp(join(tmpdir(), 'xiaoli-ws-files-'))
		wsDir = join(usersRoot, userId, 'workspaces', workspaceId)
		const agentDir = join(usersRoot, userId, 'agent')
		await mkdir(join(wsDir, 'src'), { recursive: true })
		await mkdir(join(wsDir, '.pi'), { recursive: true })
		await mkdir(agentDir, { recursive: true })

		secretFile = join(agentDir, 'auth.json')
		await writeFile(secretFile, '{"key":"secret"}', 'utf8')
		await writeFile(join(wsDir, 'README.md'), '# Hello Xiaoli\n', 'utf8')
		await writeFile(join(wsDir, 'alpha.txt'), 'alpha', 'utf8')
		await writeFile(join(wsDir, '.env'), 'FOO=bar\n', 'utf8')
		await writeFile(join(wsDir, 'src', 'index.ts'), 'export const a = 1\n', 'utf8')
		await writeFile(join(wsDir, 'logo.png'), Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))
		await writeFile(join(wsDir, 'app.bin'), Buffer.from([0x01, 0x02, 0x00, 0x03]))
		await writeFile(join(wsDir, 'huge.log'), Buffer.alloc(MAX_TEXT_PREVIEW_BYTES + 16, 0x61))

		try {
			await symlink(secretFile, join(wsDir, 'escape-auth.json'))
		} catch {
			// On Windows without symlink privilege, symlink test will skip below
		}
	})

	after(async () => {
		await rm(usersRoot, { recursive: true, force: true })
	})

	it('returns exists=false for uninitialized workspace root', async () => {
		const listing = await listWorkspaceDir({
			usersRoot,
			userId,
			workspaceId: 'ws-missing',
			includeHidden: false,
		})
		assert.deepEqual(listing, { path: '', exists: false, entries: [] })
	})

	it('lists directories before files and respects hidden toggle', async () => {
		const defaultListing = await listWorkspaceDir({
			usersRoot,
			userId,
			workspaceId,
			includeHidden: false,
		})
		assert.equal(defaultListing.exists, true)
		assert.equal(defaultListing.entries[0]?.name, 'src')
		assert.equal(defaultListing.entries[0]?.kind, 'dir')
		assert.equal(defaultListing.entries.some((e) => e.name === '.env'), false)
		assert.equal(defaultListing.entries.some((e) => e.name === '.pi'), false)
		// Escaping symlink must never be exposed in directory listing
		assert.equal(defaultListing.entries.some((e) => e.name === 'escape-auth.json'), false)

		const hiddenListing = await listWorkspaceDir({
			usersRoot,
			userId,
			workspaceId,
			includeHidden: true,
		})
		assert.equal(hiddenListing.entries.some((e) => e.name === '.env'), true)
		assert.equal(hiddenListing.entries.some((e) => e.name === '.pi'), true)
	})

	it('classifies text, image, binary, too_large, and rejects directories', async () => {
		const text = await readWorkspaceFile({ usersRoot, userId, workspaceId, path: 'README.md' })
		assert.equal(text.kind, 'text')
		if (text.kind === 'text') {
			assert.equal(text.content, '# Hello Xiaoli\n')
			assert.equal(text.truncated, false)
		}

		const image = await readWorkspaceFile({ usersRoot, userId, workspaceId, path: 'logo.png' })
		assert.equal(image.kind, 'image')
		assert.equal(image.mime, 'image/png')

		const bin = await readWorkspaceFile({ usersRoot, userId, workspaceId, path: 'app.bin' })
		assert.equal(bin.kind, 'binary')

		const large = await readWorkspaceFile({ usersRoot, userId, workspaceId, path: 'huge.log' })
		assert.equal(large.kind, 'too_large')

		await assert.rejects(
			() => readWorkspaceFile({ usersRoot, userId, workspaceId, path: 'src' }),
			(err: unknown) => err instanceof FileServiceError && err.code === 'NOT_A_FILE',
		)
	})

	it('maps HTTP statuses cleanly via Fastify routes', async () => {
		const service = await createAgentService({
			listen: '127.0.0.1:0',
			maxUploadBytes: 20 * 1024 * 1024,
			usersRoot,
			sharedRoot: usersRoot,
			advertise: '127.0.0.1:7000',
			joinToken: null,
			maxSessions: 2,
			defaultModel: { provider: 'deepseek', model: 'deepseek-chat', api: null, baseUrl: null, apiKey: null, maxTokens: null },
		})
		try {
			const okRes = await service.app.inject({
				method: 'GET',
				url: `/workspaces/${workspaceId}/files?user_id=${userId}`,
			})
			assert.equal(okRes.statusCode, 200)
			assert.equal(okRes.json().exists, true)

			const badRes = await service.app.inject({
				method: 'GET',
				url: `/workspaces/${workspaceId}/files/content?user_id=${userId}&path=../agent/auth.json`,
			})
			assert.equal(badRes.statusCode, 400)
			assert.equal(badRes.json().code, 'INVALID_PATH')

			const notFoundRes = await service.app.inject({
				method: 'GET',
				url: `/workspaces/${workspaceId}/files/content?user_id=${userId}&path=nope.txt`,
			})
			assert.equal(notFoundRes.statusCode, 404)
			assert.equal(notFoundRes.json().code, 'NOT_FOUND')

			const rawImgRes = await service.app.inject({
				method: 'GET',
				url: `/workspaces/${workspaceId}/files/raw?user_id=${userId}&path=logo.png`,
			})
			assert.equal(rawImgRes.statusCode, 200)
			assert.equal(rawImgRes.headers['content-type'], 'image/png')
			assert.equal(rawImgRes.headers['x-content-type-options'], 'nosniff')
			assert.equal(rawImgRes.headers['content-disposition'], undefined)

			const dlRes = await service.app.inject({
				method: 'GET',
				url: `/workspaces/${workspaceId}/files/raw?user_id=${userId}&path=README.md&download=1`,
			})
			assert.equal(dlRes.statusCode, 200)
			assert.match(String(dlRes.headers['content-disposition']), /^attachment;/)
		} finally {
			await service.close()
		}
	})
})

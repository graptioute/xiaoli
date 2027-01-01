// Workspace 附件流式上传、魔数嗅探、路径/符号链接防护与草稿删除测试
import Fastify from 'fastify'
import assert from 'node:assert/strict'
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, symlinkSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Readable } from 'node:stream'
import { afterEach, describe, it } from 'node:test'
import type { AgentConfig } from '../src/config.ts'
import { FileServiceError } from '../src/files/errors.ts'
import { sanitizeUploadFileName } from '../src/files/workspace-path.ts'
import {
	deleteWorkspaceUpload,
	detectSafeImageMime,
	saveWorkspaceUpload,
} from '../src/files/workspace-uploads.service.ts'
import { registerFileRoutes } from '../src/routes/files.routes.ts'
import type { RouteContext } from '../src/routes/types.ts'
import type { SessionManager } from '../src/session/manager.ts'

const PNG_HEADER = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00, 0x00, 0x0d])
const JPEG_HEADER = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10])
const GIF_HEADER = Buffer.from('GIF89a\x01\x00\x01\x00', 'binary')
const WEBP_HEADER = Buffer.concat([Buffer.from('RIFF'), Buffer.alloc(4), Buffer.from('WEBP')])

describe('workspace uploads helpers', () => {
	it('sanitizes unsafe filenames while preserving CJK characters and extensions', () => {
		assert.equal(sanitizeUploadFileName('../../etc/passwd'), 'passwd')
		assert.equal(sanitizeUploadFileName('a\\b\\设计稿.png'), '设计稿.png')
		assert.equal(sanitizeUploadFileName('.hidden\u202Etxt.exe'), 'hiddentxt.exe')
		assert.equal(sanitizeUploadFileName('...'), 'file')

		const longName = sanitizeUploadFileName(`${'a'.repeat(160)}.markdown`)
		assert.ok(longName.length <= 120)
		assert.ok(longName.endsWith('.markdown'))
	})

	it('detects only safe raster image magic numbers and excludes SVG', () => {
		assert.equal(detectSafeImageMime(PNG_HEADER), 'image/png')
		assert.equal(detectSafeImageMime(JPEG_HEADER), 'image/jpeg')
		assert.equal(detectSafeImageMime(GIF_HEADER), 'image/gif')
		assert.equal(detectSafeImageMime(WEBP_HEADER), 'image/webp')
		assert.equal(detectSafeImageMime(Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"></svg>')), null)
		assert.equal(detectSafeImageMime(Buffer.from('plain text')), null)
	})
})

describe('workspace uploads service & routes', () => {
	const dirs: string[] = []

	afterEach(() => {
		while (dirs.length > 0) {
			const dir = dirs.pop()
			if (dir) {
				rmSync(dir, { recursive: true, force: true })
			}
		}
	})

	function setupWorkspace(): { usersRoot: string; wsDir: string } {
		const usersRoot = mkdtempSync(join(tmpdir(), 'xiaoli-uploads-test-'))
		dirs.push(usersRoot)
		const wsDir = join(usersRoot, 'u-1', 'workspaces', 'ws-1')
		mkdirSync(wsDir, { recursive: true })
		return { usersRoot, wsDir }
	}

	it('saves text, raster images, and classifies SVG as file', async () => {
		const { usersRoot, wsDir } = setupWorkspace()

		const txt = await saveWorkspaceUpload({
			usersRoot,
			userId: 'u-1',
			workspaceId: 'ws-1',
			attachmentId: 'att-1',
			fileName: '说明文档.md',
			stream: Readable.from([Buffer.from('# hello\n')]),
			maxBytes: 1024,
		})
		assert.equal(txt.kind, 'file')
		assert.equal(txt.mime, 'text/markdown; charset=utf-8')
		assert.equal(txt.path, '.xiaoli/uploads/att-1/说明文档.md')
		assert.equal(readFileSync(join(wsDir, txt.path), 'utf8'), '# hello\n')

		const png = await saveWorkspaceUpload({
			usersRoot,
			userId: 'u-1',
			workspaceId: 'ws-1',
			attachmentId: 'att-2',
			fileName: 'not-really-txt.txt',
			stream: Readable.from([PNG_HEADER]),
			maxBytes: 1024,
		})
		assert.equal(png.kind, 'image')
		assert.equal(png.mime, 'image/png')

		const svg = await saveWorkspaceUpload({
			usersRoot,
			userId: 'u-1',
			workspaceId: 'ws-1',
			attachmentId: 'att-3',
			fileName: 'evil.svg',
			stream: Readable.from([Buffer.from('<svg><script>alert(1)</script></svg>')]),
			maxBytes: 1024,
		})
		assert.equal(svg.kind, 'file')
		assert.equal(svg.mime, 'image/svg+xml')
	})

	it('enforces maxBytes and cleans up temporary directory on overflow', async () => {
		const { usersRoot, wsDir } = setupWorkspace()

		await assert.rejects(
			() =>
				saveWorkspaceUpload({
					usersRoot,
					userId: 'u-1',
					workspaceId: 'ws-1',
					attachmentId: 'att-big',
					fileName: 'big.bin',
					stream: Readable.from([Buffer.alloc(1024), Buffer.alloc(1024)]),
					maxBytes: 1500,
				}),
			(err: unknown) => err instanceof FileServiceError && err.code === 'FILE_TOO_LARGE' && err.statusCode === 413,
		)

		const uploadsDir = join(wsDir, '.xiaoli', 'uploads')
		assert.equal(existsSync(join(uploadsDir, 'att-big')), false)
		assert.deepEqual(readdirSync(uploadsDir), [])
	})

	it('rejects symlink escape for .xiaoli and .xiaoli/uploads', async () => {
		const { usersRoot, wsDir } = setupWorkspace()
		const outside = mkdtempSync(join(tmpdir(), 'xiaoli-outside-'))
		dirs.push(outside)
		symlinkSync(outside, join(wsDir, '.xiaoli'))

		await assert.rejects(
			() =>
				saveWorkspaceUpload({
					usersRoot,
					userId: 'u-1',
					workspaceId: 'ws-1',
					attachmentId: 'att-esc',
					fileName: 'escape.txt',
					stream: Readable.from([Buffer.from('no')]),
					maxBytes: 1024,
				}),
			(err: unknown) => err instanceof FileServiceError && err.code === 'PATH_ESCAPED' && err.statusCode === 403,
		)
	})

	it('deletes draft upload directory and rejects invalid attachment id', async () => {
		const { usersRoot, wsDir } = setupWorkspace()
		const saved = await saveWorkspaceUpload({
			usersRoot,
			userId: 'u-1',
			workspaceId: 'ws-1',
			attachmentId: 'att-del',
			fileName: 'tmp.txt',
			stream: Readable.from([Buffer.from('bye')]),
			maxBytes: 1024,
		})
		assert.equal(existsSync(join(wsDir, saved.path)), true)

		assert.equal(
			await deleteWorkspaceUpload({ usersRoot, userId: 'u-1', workspaceId: 'ws-1', attachmentId: 'att-del' }),
			true,
		)
		assert.equal(existsSync(join(wsDir, '.xiaoli', 'uploads', 'att-del')), false)
		assert.equal(
			await deleteWorkspaceUpload({ usersRoot, userId: 'u-1', workspaceId: 'ws-1', attachmentId: 'att-del' }),
			false,
		)
		await assert.rejects(
			() =>
				deleteWorkspaceUpload({ usersRoot, userId: 'u-1', workspaceId: 'ws-1', attachmentId: '../escape' }),
			(err: unknown) => err instanceof FileServiceError && err.code === 'INVALID_PATH',
		)
	})

	it('handles PUT and DELETE upload HTTP routes with raw octet-stream body', async () => {
		const { usersRoot } = setupWorkspace()
		const app = Fastify({ logger: false })
		app.setErrorHandler(async (error: Error, _req, reply) => {
			if (error instanceof FileServiceError) {
				await reply.code(error.statusCode).send({ code: error.code, error: error.message })
				return
			}
			await reply.code(500).send({ error: error.message })
		})
		const config: AgentConfig = {
			listen: '127.0.0.1:0',
			maxUploadBytes: 2048,
			maxSessions: 2,
			joinToken: null,
			usersRoot,
			sharedRoot: usersRoot,
			advertise: '127.0.0.1:7000',
			defaultModel: { provider: 'deepseek', model: 'deepseek-chat', api: null, baseUrl: null, apiKey: null, maxTokens: null },
		}
		const ctx: RouteContext = {
			config,
			manager: {} as SessionManager,
			log: app.log,
		}
		await registerFileRoutes(app, ctx)

		const putRes = await app.inject({
			method: 'PUT',
			url: '/workspaces/ws-1/uploads/att-http?user_id=u-1&filename=hello.txt',
			headers: { 'content-type': 'application/octet-stream' },
			payload: Buffer.from('streamed content'),
		})
		assert.equal(putRes.statusCode, 201)
		const body = putRes.json() as { id: string; path: string; size: number; kind: string; sha256: string }
		assert.equal(body.id, 'att-http')
		assert.equal(body.path, '.xiaoli/uploads/att-http/hello.txt')
		assert.equal(body.size, 16)
		assert.equal(body.kind, 'file')
		assert.equal(body.sha256.length, 64)

		const delRes = await app.inject({
			method: 'DELETE',
			url: '/workspaces/ws-1/uploads/att-http?user_id=u-1',
		})
		assert.equal(delRes.statusCode, 200)
		assert.deepEqual(delRes.json(), { deleted: true })

		await app.close()
	})
})

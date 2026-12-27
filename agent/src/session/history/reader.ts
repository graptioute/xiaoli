// 安全读取用户 sessions 目录下的会话 JSONL 并交由 parser 归并分页
// 对应 docs/design.md §6.2 与 §13.3
import { readFile, realpath, stat } from 'node:fs/promises'
import { sep } from 'node:path'
import { PathError, resolveSessionFilePath } from '../../paths.ts'
import type { SessionMessagesResponse } from '../../protocol/protocol.ts'
import { parseHistoryMessages } from './parser.ts'

/** 历史文件最大读取限制，防止异常超大文件撑爆 Agent 内存 */
const MAX_HISTORY_FILE_BYTES = 50 * 1024 * 1024

/** 读取会话历史消息所需的定位与分页参数 */
export type ReadSessionMessagesParams = {
	usersRoot: string;
	userId: string;
	workspaceId: string;
	sessionId: string;
	sessionFile?: string | null;
	limit?: number;
	before?: string;
	isLiveRunning?: boolean;
};

/** 读取用户 sessions 目录下的会话 JSONL（含 realpath 符号链接越界与大小校验）并解析分页返回 */
export async function readSessionMessages(
	params: ReadSessionMessagesParams,
): Promise<SessionMessagesResponse> {
	// 第 1 层防护：词法校验 userId/workspaceId/sessionId、.jsonl 后缀与路径不越出 sessions/
	const { absolute, sessionsRoot } = resolveSessionFilePath(
		params.usersRoot,
		params.userId,
		params.workspaceId,
		params.sessionId,
		params.sessionFile,
	)

	let resolved: string
	try {
		resolved = await realpath(absolute)
	} catch (error) {
		if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
			return { messages: [], has_more: false, next_before: null }
		}
		throw error
	}

	let sessionsRootReal: string
	try {
		sessionsRootReal = await realpath(sessionsRoot)
	} catch (error) {
		if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
			throw new PathError('symlink escapes the sessions directory')
		}
		throw error
	}

	// 第 2 层防护：按 realpath 校验真实目标仍位于用户 sessions 目录下，防止符号链接逃逸
	if (!resolved.startsWith(sessionsRootReal + sep)) {
		throw new PathError('symlink escapes the sessions directory')
	}

	// 第 3 层防护：仅允许常规文件且不超过 50 MiB 上限
	const info = await stat(resolved)
	if (!info.isFile()) {
		throw new PathError('not a regular file')
	}
	if (info.size > MAX_HISTORY_FILE_BYTES) {
		throw new Error(`session history file exceeds ${MAX_HISTORY_FILE_BYTES} bytes`)
	}

	const content = await readFile(resolved, 'utf8')
	return parseHistoryMessages(content, {
		limit: params.limit,
		before: params.before,
		isLiveRunning: params.isLiveRunning,
	})
}

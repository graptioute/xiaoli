export const FILE_ICON_BASE_URL = '/icons/simple'
export const OFFICE_ICON_BASE_URL = '/icons/office'

const OFFICE_ICON_BY_EXT: Readonly<Record<string, string>> = {
	'.doc': 'word',
	'.docx': 'word',
	'.docm': 'word',
	'.dot': 'word',
	'.dotx': 'word',
	'.wps': 'word',
	'.odt': 'word',
	'.rtf': 'word',
	'.pages': 'word',
	'.xls': 'excel',
	'.xlsx': 'excel',
	'.xlsm': 'excel',
	'.xlsb': 'excel',
	'.et': 'excel',
	'.ods': 'excel',
	'.numbers': 'excel',
	'.csv': 'csv',
	'.tsv': 'csv',
	'.ppt': 'powerpoint',
	'.pptx': 'powerpoint',
	'.pptm': 'powerpoint',
	'.dps': 'powerpoint',
	'.odp': 'powerpoint',
	'.pdf': 'pdf',
}

const FILE_ICON_BY_EXACT_NAME: Readonly<Record<string, string>> = {
	'package.json': 'nodedotjs',
	'package-lock.json': 'npm',
	'pnpm-lock.yaml': 'pnpm',
	'yarn.lock': 'yarn',
	'tsconfig.json': 'typescript',
	'tsconfig.web.json': 'typescript',
	'tsconfig.node.json': 'typescript',
	'tsconfig.app.json': 'typescript',
	'vite.config.ts': 'vite',
	'vite.config.js': 'vite',
	'vite.config.mts': 'vite',
	'vite.config.mjs': 'vite',
	'vitest.config.ts': 'vitest',
	'vitest.config.js': 'vitest',
	'vitest.config.mts': 'vitest',
	'vitest.config.mjs': 'vitest',
	'jest.config.ts': 'jest',
	'jest.config.js': 'jest',
	'webpack.config.js': 'webpack',
	'webpack.config.cjs': 'webpack',
	'rollup.config.js': 'rollupdotjs',
	'rollup.config.mjs': 'rollupdotjs',
	'dockerfile': 'docker',
	'docker-compose.yml': 'docker',
	'docker-compose.yaml': 'docker',
	'compose.yml': 'docker',
	'compose.yaml': 'docker',
	'.dockerignore': 'docker',
	'.gitignore': 'git',
	'.gitattributes': 'git',
	'.gitmodules': 'git',
	'.editorconfig': 'editorconfig',
	'.npmrc': 'npm',
	'.env': 'dotenv',
	'.prettierrc': 'prettier',
	'.prettierrc.json': 'prettier',
	'.prettierrc.js': 'prettier',
	'.eslintrc': 'eslint',
	'.eslintrc.json': 'eslint',
	'.eslintrc.js': 'eslint',
	'eslint.config.js': 'eslint',
	'eslint.config.mjs': 'eslint',
	'pom.xml': 'apachemaven',
	'build.gradle': 'gradle',
	'build.gradle.kts': 'gradle',
	'jenkinsfile': 'jenkins',
	'nginx.conf': 'nginx',
	'readme.md': 'markdown',
	'agents.md': 'markdown',
	'claude.md': 'markdown',
	'components.json': 'json',
}

const FILE_ICON_BY_EXT: Readonly<Record<string, string>> = {
	'.ts': 'typescript',
	'.mts': 'typescript',
	'.cts': 'typescript',
	'.tsx': 'react',
	'.js': 'javascript',
	'.mjs': 'javascript',
	'.cjs': 'javascript',
	'.jsx': 'react',
	'.vue': 'vuedotjs',
	'.html': 'html5',
	'.htm': 'html5',
	'.css': 'css',
	'.scss': 'sass',
	'.sass': 'sass',
	'.less': 'less',
	'.json': 'json',
	'.jsonc': 'json',
	'.jsonl': 'json',
	'.md': 'markdown',
	'.markdown': 'markdown',
	'.yml': 'yaml',
	'.yaml': 'yaml',
	'.toml': 'toml',
	'.xml': 'xml',
	'.svg': 'svg',
	'.sh': 'gnubash',
	'.bash': 'gnubash',
	'.zsh': 'gnubash',
	'.py': 'python',
	'.java': 'openjdk',
	'.kt': 'kotlin',
	'.go': 'go',
	'.rs': 'rust',
	'.c': 'c',
	'.h': 'c',
	'.cpp': 'cplusplus',
	'.hpp': 'cplusplus',
	'.cs': 'dotnet',
	'.php': 'php',
	'.rb': 'ruby',
	'.swift': 'swift',
	'.sql': 'mysql',
	'.graphql': 'graphql',
	'.gql': 'graphql',
	'.prisma': 'prisma',
	'.env': 'dotenv',
}

function getBaseName(fileName: string): string {
	const normalized = fileName.trim().replaceAll('\\', '/')
	const index = normalized.lastIndexOf('/')
	return (index === -1 ? normalized : normalized.slice(index + 1)).toLowerCase()
}

export function resolveFileIconSlug(fileName: string): string | null {
	const base = getBaseName(fileName)
	if (!base) {
		return null
	}

	const exact = FILE_ICON_BY_EXACT_NAME[base]
	if (exact) {
		return exact
	}
	if (base.startsWith('.env.')) {
		return 'dotenv'
	}
	if (base.startsWith('dockerfile.')) {
		return 'docker'
	}

	const dotIndex = base.lastIndexOf('.')
	if (dotIndex !== -1) {
		const ext = base.slice(dotIndex)
		const byExt = FILE_ICON_BY_EXT[ext]
		if (byExt) {
			return byExt
		}
	}

	return null
}

export function resolveOfficeIconName(fileName: string): string | null {
	const base = getBaseName(fileName)
	if (!base) {
		return null
	}
	const dotIndex = base.lastIndexOf('.')
	if (dotIndex === -1) {
		return null
	}
	const ext = base.slice(dotIndex)
	return OFFICE_ICON_BY_EXT[ext] ?? null
}

export function getSimpleIconUrl(slug: string): string {
	return `${FILE_ICON_BASE_URL}/${slug}.svg`
}

export function resolveFileIconUrl(fileName: string): string | null {
	const office = resolveOfficeIconName(fileName)
	if (office) {
		return `${OFFICE_ICON_BASE_URL}/${office}.svg`
	}
	const slug = resolveFileIconSlug(fileName)
	if (slug) {
		return getSimpleIconUrl(slug)
	}
	return null
}

/** 返回本模块可能引用的全部静态办公文件图标名称，供单测校验 */
export function getUsedOfficeIconNames(): string[] {
	return [...new Set(Object.values(OFFICE_ICON_BY_EXT))].sort()
}

/** 返回本模块可能引用的全部 simple-icons slug，供静态资源同步脚本与单测使用 */
export function getUsedSimpleIconSlugs(): string[] {
	const slugs = new Set<string>()
	for (const slug of Object.values(FILE_ICON_BY_EXACT_NAME)) {
		slugs.add(slug)
	}
	for (const slug of Object.values(FILE_ICON_BY_EXT)) {
		slugs.add(slug)
	}
	return [...slugs].sort()
}

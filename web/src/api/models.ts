import { apiRequest } from './http.ts'
import type { PublicModelView } from './types.ts'

export async function listModels(): Promise<PublicModelView[]> {
	const res = await apiRequest<{ models: PublicModelView[] }>('/api/models')
	return res.models
}

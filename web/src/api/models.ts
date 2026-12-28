import { apiRequest } from './http.ts'
import type { ApiListData, PublicModelView } from './types.ts'

export async function listModels(): Promise<PublicModelView[]> {
	const data = await apiRequest<ApiListData<PublicModelView>>('/api/models')
	return data.items
}

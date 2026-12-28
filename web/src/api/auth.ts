import { apiRequest } from './http.ts'
import type { PublicUser } from './types.ts'

export function login(username: string, password: string): Promise<PublicUser> {
	return apiRequest<PublicUser>('/api/auth/login', {
		method: 'POST',
		data: { username, password },
		skipAuthRefresh: true
	})
}

export async function logout(): Promise<void> {
	await apiRequest<null>('/api/auth/logout', {
		method: 'POST',
		skipAuthRefresh: true
	})
}

export function getMe(): Promise<PublicUser> {
	return apiRequest<PublicUser>('/api/me')
}

export function changePassword(
	currentPassword: string,
	newPassword: string
): Promise<PublicUser> {
	return apiRequest<PublicUser>('/api/me/password', {
		method: 'POST',
		data: { currentPassword, newPassword }
	})
}

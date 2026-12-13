import { apiRequest } from './http.ts'
import type { PublicUser } from './types.ts'

export async function login(username: string, password: string): Promise<PublicUser> {
  const res = await apiRequest<{ user: PublicUser }>('/api/auth/login', {
    method: 'POST',
    data: { username, password },
    skipAuthRefresh: true,
  })
  return res.user
}

export async function logout(): Promise<void> {
  await apiRequest<{ ok: boolean }>('/api/auth/logout', {
    method: 'POST',
    skipAuthRefresh: true,
  })
}

export async function getMe(): Promise<PublicUser> {
  const res = await apiRequest<{ user: PublicUser }>('/api/me')
  return res.user
}

export async function changePassword(
  currentPassword: string,
  newPassword: string,
): Promise<PublicUser> {
  const res = await apiRequest<{ user: PublicUser }>('/api/me/password', {
    method: 'POST',
    data: { currentPassword, newPassword },
  })
  return res.user
}

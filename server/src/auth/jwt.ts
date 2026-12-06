import type {UserRole} from '../store/schema.ts'
import {jwtVerify, SignJWT} from 'jose'

const ISSUER = "xiaoli";

export type AccessClaims = {
  sub: string,
  role: UserRole,
  ver: number,
  sid: string,
  jti: string,
  exp: number
}

export type SignAccessInput = {
  userId: string,
  role: UserRole,
  tokenVersion: number,
  familyId: string,
  jti: string,
  ttlSec: number
}

export async function signAccessToken(input: SignAccessInput, secret: string): Promise<string> {
  const key = new TextEncoder().encode(secret)
  return new SignJWT({
    role: input.role,
    ver: input.tokenVersion,
    sid: input.familyId
  }).setProtectedHeader({ alg: 'HS256' })
    .setIssuer(ISSUER)
    .setSubject(input.userId)
    .setJti(input.jti)
    .setIssuedAt()
    .setExpirationTime(`${input.ttlSec}s`)
    .sign(key)
}

export async function verifyAccessToken(token: string, secret: string): Promise<AccessClaims | null> {
  try {
    const key = new TextEncoder().encode(secret)
    const { payload } = await jwtVerify(token, key, {
      issuer: ISSUER,
      algorithms: ['HS256'],
    })

    if (
      typeof payload.sub !== 'string' ||
      (payload.role !== 'admin' && payload.role !== 'member') ||
      typeof payload.ver !== 'number' ||
      typeof payload.sid !== 'string' ||
      typeof payload.jti !== 'string' ||
      typeof payload.exp !== 'number'
    ) {
      return null
    }

    return {
      sub: payload.sub,
      role: payload.role,
      ver: payload.ver,
      sid: payload.sid,
      jti: payload.jti,
      exp: payload.exp
    }
  } catch {
    return null
  }
}

import {createHash, randomBytes, timingSafeEqual} from 'node:crypto'

export function sha256(input: string): Buffer {
  return createHash('sha256').update(input, 'utf8').digest()
}

export function randomToken(bytes= 32): string {
  return randomBytes(bytes).toString('base64url')
}

export function constantTimeEqual(a: Buffer, b: Buffer): boolean {
  if (a.length !== b.length) {
    return false
  }

  return timingSafeEqual(a, b)
}

export function sha256Hex(input: string) {
  return createHash('sha256').update(input, 'utf8').digest('hex')
}

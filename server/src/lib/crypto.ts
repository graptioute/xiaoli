import { createCipheriv, createDecipheriv, createHash, randomBytes, timingSafeEqual } from 'node:crypto'

const SECRET_VERSION = 1
const GCM_IV_BYTES = 12
const GCM_TAG_BYTES = 16
const MIN_ENCRYPTED_BYTES = 1 + GCM_IV_BYTES + GCM_TAG_BYTES

export function sha256(input: string): Buffer {
	return createHash('sha256').update(input, 'utf8').digest()
}

export function randomToken(bytes = 32): string {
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

export function deriveMasterKey(raw: string): Buffer {
	const trimmed = raw.trim()
	if (/^[0-9a-fA-F]{64}$/.test(trimmed)) {
		return Buffer.from(trimmed, 'hex')
	}
	if (/^[A-Za-z0-9+/]+={0,2}$/.test(trimmed)) {
		const decoded = Buffer.from(trimmed, 'base64')
		if (decoded.length === 32) {
			return decoded
		}
	}
	return sha256(trimmed)
}

export function encryptSecret(plaintext: string, masterKey: Buffer): Buffer {
	if (masterKey.length !== 32) {
		throw new Error('masterKey must be 32 bytes')
	}
	const iv = randomBytes(GCM_IV_BYTES)
	const cipher = createCipheriv('aes-256-gcm', masterKey, iv)
	const ciphertext = Buffer.concat([cipher.update(plaintext, 'utf8'), cipher.final()])
	const authTag = cipher.getAuthTag()
	return Buffer.concat([Buffer.from([SECRET_VERSION]), iv, authTag, ciphertext])
}

export function decryptSecret(payload: Buffer, masterKey: Buffer): string {
	if (masterKey.length !== 32) {
		throw new Error('masterKey must be 32 bytes')
	}
	if (payload.length < MIN_ENCRYPTED_BYTES) {
		throw new Error('encrypted secret payload is too short')
	}
	if (payload[0] !== SECRET_VERSION) {
		throw new Error(`unsupported encrypted secret version: ${String(payload[0])}`)
	}
	const iv = payload.subarray(1, 1 + GCM_IV_BYTES)
	const authTag = payload.subarray(1 + GCM_IV_BYTES, MIN_ENCRYPTED_BYTES)
	const ciphertext = payload.subarray(MIN_ENCRYPTED_BYTES)
	const decipher = createDecipheriv('aes-256-gcm', masterKey, iv)
	decipher.setAuthTag(authTag)
	return Buffer.concat([decipher.update(ciphertext), decipher.final()]).toString('utf8')
}

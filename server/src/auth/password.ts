import {randomBytes, scrypt} from 'node:crypto'
import {Errors} from '../lib/errors.ts'
import {constantTimeEqual} from '../lib/crypto.ts'

const SCRYPT_N = 32768
const SCRYPT_R  = 8
const SCRYPT_P  = 1
const KEY_LEN  = 64
const MAX_MEM  = 64 * 1024 * 1024

const WEAK_PASSWORDS = new Set([
  "123456789012",
  "password1234",
  "qwertyuiop12",
  "admin1234567",
  "xiaoli123456"
])


function scryptAsync(
  password: string,
  salt: Buffer,
  keyLen: number,
  options: { N: number, r: number, p: number, maxmem: number }
): Promise<Buffer> {

  return new Promise<Buffer>((resolve, reject) => {
    scrypt(password, salt, keyLen, options, (err, derived) => {
      if (err) {
        reject(err)
        return
      }
      resolve(derived)
    })
  })
}

export function validatePasswordPolicy(password: string): void {
  if (password.length < 12) {
    throw Errors.unprocessable("Password must be at least 12 characters")
  }

  if (WEAK_PASSWORDS.has(password.toLowerCase())) {
    throw Errors.unprocessable("Password is too common")
  }
}

export async function hashPassword(password: string) {
  const salt = randomBytes(16)
  const derived = await scryptAsync(password, salt, KEY_LEN, {
    N: SCRYPT_N,
    r: SCRYPT_R,
    p: SCRYPT_P,
    maxmem: MAX_MEM
  })

  return `scrypt$N=${SCRYPT_N},r=${SCRYPT_R},p=${SCRYPT_P}$${salt.toString('base64')}$${derived.toString('base64')}`
}


export async function verifyPassword(password: string, stored: string): Promise<boolean> {
  const parts = stored.split("$")
  if (parts.length !== 4 || parts[0] !== 'scrypt') {
    return false
  }

  const paramStr = parts[1]
  const salB64 = parts[2]
  const hashB64 = parts[3]

  if (!paramStr || !salB64 || !hashB64) {
    return false
  }

  const params = Object.fromEntries(paramStr.split(",").map((pair) => {
    const [k, v] = pair.split("=")
    return [k, Number(v)]
  }))

  const N = params['N']
  const r = params['r']
  const p = params['p']

  if (!N || !r || !p) {
    return false
  }

  const salt = Buffer.from(salB64, 'base64')
  const expected = Buffer.from(hashB64, 'base64')
  const actual = await scryptAsync(password, salt, expected.length, {
    N,
    r,
    p,
    maxmem: MAX_MEM
  })

  return constantTimeEqual(actual, expected)
}

export function isAllowedOrigin(
  originHeader: string | undefined,
  hostHeader: string | undefined,
  allowOrigins: readonly string[]
): boolean {
  if (!originHeader) {
    return true
  }

  if(allowOrigins.includes(originHeader)) {
    return true
  }

  if (!hostHeader) {
    return false
  }

  try {
    return new URL(originHeader).host === hostHeader
  } catch {
    return false
  }
}

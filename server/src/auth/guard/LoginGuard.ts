
export interface LoginGuard {
  assertAllowed(ip: string, username: string): Promise<void>
  recordFailure(ip: string, username: string): Promise<void>
  reset(ip: string, username: string): Promise<void>
}

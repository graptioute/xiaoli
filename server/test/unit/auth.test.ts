import { describe, expect, it } from "vitest";
import { signAccessToken, verifyAccessToken } from "../../src/auth/jwt.ts";
import { isAllowedOrigin } from "../../src/auth/origin.ts";
import { hashPassword, validatePasswordPolicy, verifyPassword } from "../../src/auth/password.ts";
import { AppError } from "../../src/lib/errors.ts";
import {MemoryLoginGuard} from '../../src/auth/guard/MemoryLoginGuard.ts'

const SECRET = "test-jwt-secret-at-least-32-characters-long!";

describe("password primitives", () => {
  it("hashes and verifies a valid password", async () => {
    const hash = await hashPassword("CorrectHorseBatteryStaple1!");
    expect(hash.startsWith("scrypt$N=32768,r=8,p=1$")).toBe(true);
    expect(await verifyPassword("CorrectHorseBatteryStaple1!", hash)).toBe(true);
    expect(await verifyPassword("WrongPassword1234!", hash)).toBe(false);
  });

  it("enforces minimum length and rejects common weak passwords case-insensitively", () => {
    expect(() => validatePasswordPolicy("short")).toThrow(AppError);
    expect(() => validatePasswordPolicy("Password1234")).toThrow(AppError);
    expect(() => validatePasswordPolicy("ValidPassphrase123!")).not.toThrow();
  });
});

describe("jwt primitives", () => {
  it("signs and verifies access tokens", async () => {
    const token = await signAccessToken(
      {
        userId: "user-1",
        role: "admin",
        tokenVersion: 3,
        familyId: "fam-1",
        jti: "jti-1",
        ttlSec: 900,
      },
      SECRET,
    );

    const claims = await verifyAccessToken(token, SECRET);
    expect(claims).not.toBeNull();
    expect(claims?.sub).toBe("user-1");
    expect(claims?.role).toBe("admin");
    expect(claims?.ver).toBe(3);
    expect(claims?.sid).toBe("fam-1");
    expect(claims?.jti).toBe("jti-1");
  });

  it("rejects tokens signed with wrong secret or expired", async () => {
    const token = await signAccessToken(
      {
        userId: "user-1",
        role: "member",
        tokenVersion: 0,
        familyId: "fam-1",
        jti: "jti-1",
        ttlSec: 900,
      },
      SECRET,
    );
    expect(await verifyAccessToken(token, "wrong-secret-at-least-32-characters-long!")).toBeNull();

    const expired = await signAccessToken(
      {
        userId: "user-1",
        role: "member",
        tokenVersion: 0,
        familyId: "fam-1",
        jti: "jti-2",
        ttlSec: -10,
      },
      SECRET,
    );
    expect(await verifyAccessToken(expired, SECRET)).toBeNull();
  });
});

describe("origin check", () => {
  it("allows missing origin, allowlisted origin, and matching host", () => {
    expect(isAllowedOrigin(undefined, "localhost:3000", [])).toBe(true);
    expect(isAllowedOrigin("http://localhost:5173", "localhost:3000", ["http://localhost:5173"])).toBe(true);
    expect(isAllowedOrigin("http://localhost:3000", "localhost:3000", [])).toBe(true);
  });

  it("rejects mismatched or malformed origin", () => {
    expect(isAllowedOrigin("https://evil.example", "localhost:3000", ["http://localhost:5173"])).toBe(false);
    expect(isAllowedOrigin("not-a-url", "localhost:3000", [])).toBe(false);
    expect(isAllowedOrigin("http://localhost:3000", undefined, [])).toBe(false);
  });
});

describe("login guard", () => {
  it("locks after 5 failures and clears on reset", async () => {
    const guard = new MemoryLoginGuard();
    for (let i = 0; i < 5; i++) {
      await guard.assertAllowed("127.0.0.1", "alice");
      await guard.recordFailure("127.0.0.1", "alice");
    }
    await expect(guard.assertAllowed("127.0.0.1", "alice")).rejects.toThrow(AppError);

    await guard.reset("127.0.0.1", "alice");
    await expect(guard.assertAllowed("127.0.0.1", "alice")).resolves.toBeUndefined();
  });
});

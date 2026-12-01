// 用户路径解析与穿越防护
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { resolve } from "node:path";
import { assertUserId, osUser, PathError, userPath } from "../src/paths.ts";

describe("osUser", () => {
  it("把 user_id 转成固定格式的系统账号", () => {
    assert.equal(osUser("01H8ABCD-1234-5678"), "xiaoli-u-01h8abcd");
  });

  it("拒绝无法转换的 user_id", () => {
    assert.throws(() => osUser("x"), PathError);
  });
});

describe("userPath", () => {
  it("相对路径解析到用户根目录下", () => {
    const usersRoot = resolve("/srv/xiaoli/users");
    const result = userPath(usersRoot, "u-1", "workspaces/w1/a.md");
    assert.equal(result, resolve(usersRoot, "u-1/workspaces/w1/a.md"));
  });

  it("拒绝 .. 逃逸", () => {
    assert.throws(() => userPath("/srv/xiaoli/users", "u-1", "../../etc/passwd"), PathError);
  });

  it("拒绝绝对路径", () => {
    assert.throws(() => userPath("/srv/xiaoli/users", "u-1", "/etc/passwd"), PathError);
  });
});

describe("assertUserId", () => {
  it("接受安全字符", () => {
    assert.doesNotThrow(() => assertUserId("u-01H8_abc"));
  });

  it("拒绝路径分隔符", () => {
    assert.throws(() => assertUserId("../x"), PathError);
  });
});

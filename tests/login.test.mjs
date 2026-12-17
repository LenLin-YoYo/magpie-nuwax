import test, { afterEach } from "node:test"
import assert from "node:assert/strict"

import { importAccounts, methods } from "../src/login.mjs"

const JWT = "eyJhbGciOiJIUzI1NiJ9.eyJ1aWQiOiIxNzk3MjM1NDMxIn0.c2lnbmF0dXJl"
const originalFetch = globalThis.fetch

afterEach(() => {
  globalThis.fetch = originalFetch
})

function stubLoginInfo(payload = { code: "0000", data: { uid: "1797235431", userName: "Johorion", nickName: "Johorion" } }) {
  const calls = []
  globalThis.fetch = async (input, init = {}) => {
    const request = new Request(input, init)
    calls.push({ path: new URL(request.url).pathname, headers: Object.fromEntries(request.headers) })
    return new Response(JSON.stringify(payload), { status: 200, headers: { "content-type": "application/json" } })
  }
  return calls
}

test("三种粘贴形态都能解析出 ticket", async () => {
  for (const text of [JWT, `ticket=${JWT}`, `theme=dark; ticket=${JWT}`, JSON.stringify({ access: JWT }), JSON.stringify({ ticket: JWT })]) {
    const calls = stubLoginInfo()
    const accounts = await importAccounts([text])
    assert.equal(accounts.length, 1, `输入 ${text}`)
    assert.deepEqual(accounts[0], {
      type: "success",
      access: JWT,
      refresh: "",
      expires: 0,
      accountId: "Johorion",
      uid: "1797235431",
    })
    assert.equal(calls.length, 1)
    assert.equal(calls[0].path, "/api/user/getLoginInfo")
    assert.equal(calls[0].headers.cookie, `ticket=${JWT}`)
    assert.equal(calls[0].headers["x-client-type"], "nuwax")
  }
})

test("同一 ticket 的多种写法去重成一个账号", async () => {
  const calls = stubLoginInfo()
  const accounts = await importAccounts([JWT, `ticket=${JWT}`, `a=b; ticket=${JWT}`, JSON.stringify({ token: JWT })])
  assert.equal(accounts.length, 1)
  assert.equal(calls.length, 1)
})

test("不同 ticket 各导入一次", async () => {
  const other = "eyJhbGciOiJIUzI1NiJ9.eyJ1aWQiOiIyIn0.b3RoZXI"
  const calls = stubLoginInfo()
  const accounts = await importAccounts([JWT, other])
  assert.equal(accounts.length, 2)
  assert.equal(calls.length, 2)
})

test("非法 ticket 返回 failed，文案取自上游", async () => {
  stubLoginInfo({ code: "4010", message: "Not signed in or session expired." })
  const accounts = await importAccounts([JWT])
  assert.deepEqual(accounts, [{ type: "failed", error: "Not signed in or session expired." }])
})

test("上游无文案时给出带状态码的失败文案", async () => {
  globalThis.fetch = async () => new Response(JSON.stringify({ code: "5000" }), { status: 200 })
  const accounts = await importAccounts([JWT])
  assert.equal(accounts[0].type, "failed")
  assert.match(accounts[0].error, /登录信息校验失败（HTTP 200）/)
})

test("文本里没有 ticket 时返回格式失败文案且不发请求", async () => {
  let called = 0
  globalThis.fetch = async () => {
    called += 1
    throw new Error("不该发请求")
  }
  const accounts = await importAccounts(["随便一段文本"])
  assert.equal(accounts.length, 1)
  assert.equal(accounts[0].type, "failed")
  assert.match(accounts[0].error, /没有可用 ticket/)
  assert.equal(called, 0)
})

test("登录方式为浏览器登录、粘贴 ticket、本机导入", () => {
  assert.deepEqual(
    methods.map((method) => method.label),
    ["浏览器登录", "粘贴 ticket", "从本机导入"],
  )
  assert.equal(methods[0].type, "oauth")
  assert.equal(methods[1].type, "api")
  assert.equal(methods[2].type, "api")
  assert.equal(methods[2].keyless, true)
  // 粘贴 ticket 必须声明 prompts，否则 magpie 传给 authorize 的 inputs 是空对象
  assert.equal(Array.isArray(methods[1].prompts), true)
  assert.equal(methods[1].prompts[0].key, "key")
  for (const method of methods) assert.equal(Object.hasOwn(method, "placeholder"), false, `${method.label} 带 placeholder`)
  assert.equal(Object.hasOwn(methods[0], "prompts"), false)
  assert.equal(Object.hasOwn(methods[2], "prompts"), false)
  for (const method of methods) {
    assert.equal(typeof method.labels?.en, "string")
    assert.equal(typeof method.labels?.zh, "string")
    assert.equal(typeof method.authorize, "function")
  }
})

test("粘贴 ticket：JWT 与 ticket=xxx 都能识别，空输入报错", async () => {
  const JWT = "eyJhbGciOiJIUzI1NiJ9.eyJ1aWQiOiIxNzk3MjM1NDMxIn0.c2lnbmF0dXJl"
  const original = globalThis.fetch
  globalThis.fetch = async (url) => {
    assert.match(String(url), /\/api\/user\/getLoginInfo$/)
    return Response.json({
      code: "0000",
      data: { uid: "1797235431", nickName: "tg-y" },
    })
  }
  try {
    const paste = methods[1]
    const fromJwt = await paste.authorize({ key: JWT })
    assert.equal(fromJwt.type, "success")
    assert.equal(fromJwt.access, JWT)
    assert.equal(fromJwt.accountId, "tg-y")

    const fromCookie = await paste.authorize({ key: `a=1; ticket=${JWT}; b=2` })
    assert.equal(fromCookie.type, "success")
    assert.equal(fromCookie.access, JWT)

    const empty = await paste.authorize({})
    assert.equal(empty.type, "failed")
    assert.match(empty.error, /没有粘贴 ticket/)

    const junk = await paste.authorize({ key: "hello" })
    assert.equal(junk.type, "failed")
    assert.match(junk.error, /没有可用 ticket/)
  } finally {
    globalThis.fetch = original
  }
})

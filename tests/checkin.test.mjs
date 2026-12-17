import test, { afterEach } from "node:test"
import assert from "node:assert/strict"

import { beijingDayKey, checkin, dayKeyOfTimestamp, giftOfDay } from "../src/checkin.mjs"

const ORIGINAL_FETCH = globalThis.fetch
const AUTH = { access: "eyJhbGciOiJIUzI1NiJ9.eyJ1aWQiOiIxNzk3MjM1NDMxIn0.c2lnbmF0dXJl" }

afterEach(() => {
  globalThis.fetch = ORIGINAL_FETCH
})

function summaryBody(total = 3927.8, activity = 3927.8) {
  return {
    code: "0000",
    message: "success",
    data: { totalCredit: total, activityCredit: activity, dailyGiftCredit: 1000 },
  }
}

function flowsBody(rows) {
  return { code: "0000", message: "success", data: rows }
}

function giftRow(created, amount = 1000) {
  return {
    id: 5591099,
    creditType: "ACTIVITY",
    creditTypeName: "活动积分",
    amount,
    created,
    remark: "每日赠积分（当天有效）",
  }
}

/** 用假的 fetch 依次返回 summary 与 flows，记录请求过的路径。 */
function stubFetch({ summary, flows }) {
  const calls = []
  globalThis.fetch = async (url, init = {}) => {
    const text = String(url)
    calls.push({ url: text, method: String(init.method ?? "GET").toUpperCase() })
    if (text.includes("/api/credit/summary")) {
      if (summary instanceof Error) throw summary
      return Response.json(summary)
    }
    if (text.includes("/api/credit/flows")) {
      assert.match(text, /creditType=ACTIVITY/)
      assert.match(text, /pageSize=30/)
      const body = Array.isArray(flows) ? flows.shift() : flows
      return Response.json(body)
    }
    return new Response("not found", { status: 404 })
  }
  return calls
}

test("北京日键：UTC 16:10 属于次日", () => {
  assert.equal(beijingDayKey(new Date("2026-12-16T16:10:04Z")), "2026-12-17")
  assert.equal(beijingDayKey(new Date("2026-12-16T15:59:59Z")), "2026-12-16")
  assert.equal(dayKeyOfTimestamp("2026-12-16T16:10:04.000+00:00"), "2026-12-17")
  assert.equal(dayKeyOfTimestamp(""), "")
})

test("giftOfDay 只认当天、正 1000 的活动积分", () => {
  const rows = [
    giftRow("2026-12-15T16:10:04Z"),
    giftRow("2026-12-16T16:10:04Z"),
    { ...giftRow("2026-12-16T16:20:00Z"), amount: 3000 },
    { ...giftRow("2026-12-16T16:30:00Z"), creditType: "MODEL_CALL", amount: 12 },
  ]
  const hit = giftOfDay(rows, "2026-12-17")
  assert.equal(hit?.created, "2026-12-16T16:10:04Z")
  assert.equal(giftOfDay(rows, "2026-12-18"), null)
})

test("当天已到账 → claimed，附余额", async () => {
  const created = new Date(Date.now() - 60_000).toISOString()
  const calls = stubFetch({
    summary: summaryBody(3927.8),
    flows: flowsBody([giftRow(created)]),
  })
  const day = beijingDayKey()
  const result = await checkin({ auth: AUTH, settleMs: 0 })
  assert.equal(result.outcome, "claimed")
  assert.equal(result.credit, 1000)
  assert.match(result.message, /今日 \+1000 已到账/)
  assert.match(result.message, /余额 3927.8/)
  assert.equal(result.day, day)
  assert.equal(calls.length, 2)
})

test("当天没有赠分 → 等一次再查，仍没有就 failed", async () => {
  const calls = stubFetch({
    summary: summaryBody(2000),
    flows: [flowsBody([giftRow("2026-12-15T16:10:04Z")]), flowsBody([giftRow("2026-12-15T16:10:04Z")])],
  })
  let slept = 0
  const result = await checkin({ auth: AUTH, settleMs: 1500, sleepFn: async (ms) => { slept += ms } })
  assert.equal(result.outcome, "failed")
  assert.equal(slept, 1500)
  assert.match(result.message, /还没看到 \+1000 入账/)
  assert.equal(result.balance, 2000)
  // summary + flows + flows
  assert.equal(calls.length, 3)
})

test("summary 失败（如登录态过期）→ failed 且带原因", async () => {
  stubFetch({
    summary: { code: "4010", message: "登录已过期" },
    flows: flowsBody([]),
  })
  const result = await checkin({ auth: AUTH, settleMs: 0 })
  assert.equal(result.outcome, "failed")
  assert.match(result.message, /读取积分失败/)
  assert.match(result.message, /登录已过期/)
})

test("网络异常也包成 failed，不抛给 magpie", async () => {
  stubFetch({ summary: new Error("boom"), flows: flowsBody([]) })
  const result = await checkin({ auth: AUTH, settleMs: 0 })
  assert.equal(result.outcome, "failed")
  assert.match(result.message, /读取积分失败/)
})

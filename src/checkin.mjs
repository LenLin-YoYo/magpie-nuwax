// 每日 1000 积分：核对到账（必要时触发），交给 magpie 的 auth.checkin 钩子调度。
//
// 平台规则（2026-12 实测）：
//   · 每个账号每天 1000「每日赠积分」，当天有效、不累计（漏一天就没了）；
//   · 平台按天在后端发放，实测到账时间集中在 16:10 UTC 前后（= 北京 00:10）；
//   · 登录接口现在要阿里云验证码（passwordLogin 回 0001「校验参数异常」），
//     所以这里**不做登录**：用已保存的 ticket 发一次鉴权请求（summary），
//     再用 /api/credit/flows 核对今天有没有 +1000 入账。
//
// 为什么放在 auth.checkin：magpie 会按北京时间、每账号每天调一次，失败当天还会再调，
// 插件不需要常驻进程、不需要外部 cron，也不消耗模型 token（只有两次 GET）。

import { PATHS } from "./config.mjs"
import { request, responseData } from "./http.mjs"

export const GIFT_AMOUNT = 1000
export const CHECKIN_TIME_ZONE = "Asia/Shanghai"

const DEFAULT_PAGES = 3
const DEFAULT_PAGE_SIZE = 30
const DEFAULT_SETTLE_MS = 1500

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))

/** 北京时间日期键（YYYY-MM-DD）。magpie 的签到口径就是北京时间。 */
export function beijingDayKey(date = new Date()) {
  const parts = new Intl.DateTimeFormat("en-CA", {
    timeZone: CHECKIN_TIME_ZONE,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).formatToParts(date instanceof Date ? date : new Date(date))
  const pick = (type) => parts.find((part) => part.type === type)?.value ?? ""
  return `${pick("year")}-${pick("month")}-${pick("day")}`
}

/** 把流水里的 created（UTC 时间串）换算成北京时间日期键。 */
export function dayKeyOfTimestamp(value) {
  const date = new Date(value)
  if (Number.isNaN(date.getTime())) return ""
  return beijingDayKey(date)
}

/** /api/credit/summary：余额、今日额度等。 */
export async function creditSummary({ auth, signal } = {}) {
  return responseData(await request({ auth, path: PATHS.creditSummary, method: "GET", signal }))
}

/**
 * /api/credit/flows：游标分页（lastId + pageSize，不是 page），只取活动积分。
 * 只看前几页——每日赠积分是最新一条，正常第一页就能命中。
 */
export async function activityFlows({ auth, signal, pages = DEFAULT_PAGES, pageSize = DEFAULT_PAGE_SIZE } = {}) {
  const rows = []
  let lastId = null
  for (let index = 0; index < pages; index += 1) {
    const query = new URLSearchParams({ creditType: "ACTIVITY", pageSize: String(pageSize) })
    if (lastId !== null && lastId !== undefined && lastId !== "") query.set("lastId", String(lastId))
    const data = await responseData(
      await request({ auth, path: `${PATHS.creditFlows}?${query.toString()}`, method: "GET", signal }),
    )
    const list = Array.isArray(data) ? data : []
    if (list.length === 0) break
    rows.push(...list)
    // 这一页没排满 = 没有更早的记录了，不必再翻
    if (list.length < pageSize) break
    const last = list[list.length - 1]
    if (!last || last.id === undefined || last.id === null || last.id === "") break
    lastId = last.id
  }
  return rows
}

/** 在流水里找「指定北京日的 +1000 每日赠积分」。 */
export function giftOfDay(rows, dayKey = beijingDayKey()) {
  for (const row of rows ?? []) {
    if (String(row?.creditType ?? "") !== "ACTIVITY") continue
    if (Math.abs(Number(row?.amount) - GIFT_AMOUNT) >= 0.005) continue
    if (dayKeyOfTimestamp(row?.created) !== dayKey) continue
    return row
  }
  return null
}

function balanceOf(summary) {
  const total = Number(summary?.totalCredit)
  if (Number.isFinite(total)) return total
  const activity = Number(summary?.activityCredit)
  return Number.isFinite(activity) ? activity : null
}

function clockOf(iso) {
  const date = new Date(iso)
  if (Number.isNaN(date.getTime())) return ""
  return new Intl.DateTimeFormat("zh-CN", {
    timeZone: CHECKIN_TIME_ZONE,
    hour: "2-digit",
    minute: "2-digit",
    hour12: false,
  }).format(date)
}

/**
 * 一次签到核对：
 *   1. GET summary（同时也是当天的一次鉴权请求）
 *   2. GET activity flows，看今天有没有 +1000
 *   3. 没有就等一会儿再查一次（平台入账有几十秒延迟）
 *
 * 返回 magpie auth.checkin 认识的结构；401 之类也包成 failed，不抛异常。
 */
export async function checkin({
  auth,
  signal,
  settleMs = DEFAULT_SETTLE_MS,
  pages = DEFAULT_PAGES,
  pageSize = DEFAULT_PAGE_SIZE,
  sleepFn = sleep,
} = {}) {
  const day = beijingDayKey()
  let summary
  try {
    summary = await creditSummary({ auth, signal })
  } catch (error) {
    const text = String(error?.message ?? error ?? "").replace(/\s+/g, " ").trim()
    return {
      outcome: "failed",
      message: `读取积分失败（今日 ${day}）：${text || "未知错误"}`,
      balance: null,
    }
  }

  const balance = balanceOf(summary)
  const suffix = balance === null ? "" : `，余额 ${balance} 积分`

  let gift = null
  try {
    gift = giftOfDay(await activityFlows({ auth, signal, pages, pageSize }), day)
    if (!gift && settleMs > 0) {
      await sleepFn(settleMs)
      gift = giftOfDay(await activityFlows({ auth, signal, pages, pageSize }), day)
    }
  } catch (error) {
    const text = String(error?.message ?? error ?? "").replace(/\s+/g, " ").trim()
    return { outcome: "failed", message: `读取积分流水失败（今日 ${day}）：${text || "未知错误"}`, balance }
  }

  if (gift) {
    const at = clockOf(gift.created)
    return {
      outcome: "claimed",
      credit: GIFT_AMOUNT,
      message: `今日 +${GIFT_AMOUNT} 已到账${at ? `（${at} 北京）` : ""}${suffix}`,
      balance,
      day,
      creditedAt: gift.created,
    }
  }

  return {
    outcome: "failed",
    message: `今日（${day}）还没看到 +${GIFT_AMOUNT} 入账${suffix}；平台按北京时间每天自动发放，稍后会自动重试`,
    balance,
    day,
  }
}

export const _internal = { DEFAULT_PAGES, DEFAULT_PAGE_SIZE, DEFAULT_SETTLE_MS, balanceOf, clockOf }

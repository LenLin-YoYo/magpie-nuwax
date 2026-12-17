#!/usr/bin/env node
// 手动跑一次「每日 1000 积分」核对（正常不需要——magpie 的 auth.checkin 每天会自动跑）。
//
// 用法：
//   node scripts/checkin.mjs          # 每个 nuwax 账号各查一次，人看
//   node scripts/checkin.mjs --json   # 机器可读
//
// 只读本机的 plugin-auth.json，不发登录请求（平台登录已要验证码），
// 每个账号两次 GET：/api/credit/summary 与 /api/credit/flows。

import { existsSync, readFileSync } from "node:fs"
import { homedir } from "node:os"
import { join } from "node:path"

import { checkin } from "../src/checkin.mjs"

const jsonMode = process.argv.includes("--json")

function configDir() {
  return process.env.MAGPIE_CONFIG || join(homedir(), ".config", "magpie")
}

function accounts() {
  const file = join(configDir(), "plugin-auth.json")
  if (!existsSync(file)) return { file, list: [] }
  let store
  try {
    store = JSON.parse(readFileSync(file, "utf8"))
  } catch {
    return { file, list: [] }
  }
  const list = []
  for (const [key, value] of Object.entries(store ?? {})) {
    if (key !== "nuwax" && !key.startsWith("nuwax#")) continue
    if (!value || typeof value !== "object") continue
    list.push({
      key,
      accountId: value.accountId || value.uid || key,
      auth: { access: value.access, refresh: value.refresh, expires: value.expires },
    })
  }
  return { file, list }
}

const { file, list } = accounts()
if (list.length === 0) {
  console.error(`没有找到 nuwax 账号：${file}`)
  console.error("先在 magpie 里登录（magpie plugin login nuwax），或把 MAGPIE_CONFIG 指到配置目录。")
  process.exit(1)
}

const results = []
for (const account of list) {
  let result
  try {
    result = await checkin({ auth: account.auth })
  } catch (error) {
    result = { outcome: "failed", message: String(error?.message ?? error) }
  }
  results.push({ account: account.accountId, key: account.key, ...result })
}

if (jsonMode) {
  console.log(JSON.stringify({ file, results }, null, 2))
} else {
  for (const result of results) {
    const mark = result.outcome === "claimed" ? "✓" : "✗"
    console.log(`${mark} ${result.account}（${result.key}）：${result.message}`)
  }
}

process.exit(results.every((result) => result.outcome === "claimed") ? 0 : 2)

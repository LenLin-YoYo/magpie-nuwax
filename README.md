# magpie-nuwax

女娲 Nuwax 的 magpie 渠道插件，运行期纯 HTTP。

## 安装

```bash
magpie plugin add github:LenLin-YoYo/magpie-nuwax
```

## 能力

- 三种登录：浏览器登录、**粘贴 ticket**（无头 VPS / 容器用）、从本机导入。
- 云端智能体会话聊天，流式/非流式；图片与视频输入；模型目录实时刷新。
- 积分额度卡片、导出账号。
- **每日 1000 积分自动核对**（走 magpie 的 `auth.checkin`，见下）。

## 每日 1000 积分

平台按北京时间每天给每个账号发 1000「每日赠积分」，**当天有效、不累计**。

插件把它交给 magpie 的 `auth.checkin` 钩子，不自己起定时器：

| 项 | 行为 |
|---|---|
| 调度 | magpie 每账号每天（北京时间）调一次；当天失败还会再调 |
| 请求 | 每个账号两次 GET：`/api/credit/summary` + `/api/credit/flows?creditType=ACTIVITY` |
| 登录 | **不发登录请求**——平台登录已要阿里云验证码，插件只用已保存的 ticket |
| 成本 | 不消耗模型 token，不常驻进程，不需要外部 cron |
| 结果 | `claimed`（今日 +1000 已到账）/ `failed`（没看到入账，附余额与原因） |

手动核对一次（正常不需要，magpie 会自己跑）：

```bash
node scripts/checkin.mjs          # 每个 nuwax 账号一行结论
node scripts/checkin.mjs --json   # 机器可读
```

它读 `$MAGPIE_CONFIG`（默认 `~/.config/magpie`）里的 `plugin-auth.json`，只读不发登录。

## ticket 从哪来

在自己浏览器打开 <https://agent.nuwax.com> 登录，复制 Cookie 里的 `ticket`（或整串 `ticket=eyJ…`），
在 magpie 里选「粘贴 ticket」贴进去即可。ticket 是 7 天有效的 JWT，没有 refresh，过期重复一次。
重复粘贴同一个号会覆盖旧条目，不会新增。

## 已知限制

- 上游不支持客户端工具调用；音频输入不支持。
- 同一个号不要在浏览器里反复「重新登录」——登录动作可能让旧 ticket 失效。
- 每日赠积分由平台发放，插件只负责核对；平台改规则时以平台到账为准。
- 细节见 `docs/protocol.md`。

## 许可

MIT

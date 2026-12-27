# 刻答清单（KedaDo）

**简体中文** | [English](./README_EN.md)

开源自托管的 AI 原生待办与纪念日清单（类滴答清单体验），支持每日待办、公/农历纪念日、调休日历及 MCP / OpenAPI 接入。

<p align="center">
  <img src="./docs/images/showcase/hero-showcase.png" alt="刻答清单 KedaDo Windows 桌面端、快速录入、悬浮微件与 Android 4×4 月历小组件总览" width="100%" />
</p>

## 核心特性

- **每日 Todo 清单（滴答清单风格逾期流转 + 自定义重复）**：支持 **每日、工作日（自动避开法定节假日并含调休补班）、每周指定星期、每月指定日期** 4 种重复规则；前一日未完成在次日以单条逾期呈现，勾选后自动补记日志并立刻刷新为今日或下个重复日；今日勾完后自动等待下次刷新。
- **非每日待办提醒**：支持截止日期/时刻、全天任务、优先级、标签以及多级提前提醒（到点、提前 xx 分钟、提前 xx 小时、提前 xx 天）。
- **纪念日 & 生日**：支持公历与农历（含闰月策略与大小月自动适配）；生日支持倒数日；纪念日支持**同时开启**倒数日（如「还有 10 天是恋爱 2 周年」）与累计日（如「已经在一起 100 天」+ 周期/自定义里程碑），两者提醒独立配置。
- **AI Agent 原生接入**：开箱提供标准 **MCP Streamable HTTP** (`/mcp`)、本地 **stdio MCP 桥接器** (`@kedado/mcp-stdio-bridge`) 与 **OpenAPI 3.1** (`/api/v1/openapi.json`)，兼容 Antigravity、Codex、Hermes、DeepSeek Harness 等主流 Agent；桌面端内置 **AI / MCP 联动中心**，支持配置模板复制、连通性诊断与本机客户端一键预览写入。
- **月视图日历引擎**：生成 42 格月历快照，包含中国大陆法定节假日「休/班」调休角标、国内外常用节日、农历、二十四节气，以及当日非每日清单以外的所有提醒。
- **Android + Windows 桌面端（离线优先 & 多主题）**：
  - **Android 客户端（Flutter）**：本地 SQLite 离线优先与云端双向同步、精确闹钟多级提醒调度、4×4 月视图桌面日历小组件；
  - **Windows 桌面端（Tauri 2 + React）**：本地 SQLite 离线优先与云端双向同步、开机静默启动到托盘、全局快捷键唤起快速录入小窗、桌面悬浮微件（今日清单 / 月历双视图）、Windows 云母（Mica）/ 亚克力（Acrylic）窗口材质；
  - **外观与体验**：双端均支持浅色 / 深色 / 跟随系统，内置 **3 套视觉风格**（极简高效、Material You 动态取色、柔和手账风），并提供新手教程与 GitHub Releases 自动版本更新检测。
- **双模式轻量化部署**：默认自托管 **Docker + SQLite (WAL)**，同仓库保留 **Cloudflare Workers + D1** 部署配置。

## 界面与交互预览

### AI / MCP 自然语言联动

直接用自然语言向任意支持 MCP / OpenAPI 的 AI 客户端（如 DeepSeek、Antigravity、Codex 等）下达提醒，任务实时写入并同步至 Windows 桌面端与 Android 客户端：

<p align="center">
  <img src="./docs/images/showcase/mcp-workflow.png" alt="在其他 AI 中通过 MCP 调用刻答清单创建提醒，以及桌面端内置 AI / MCP 联动中心" width="100%" />
</p>

### 核心交互演示（每日逾期流转 & 移动端多皮肤切换）

<table>
  <tr>
    <td align="center" width="72%">
      <img src="./docs/images/showcase/demo-rollover.gif" alt="Windows 桌面端勾选逾期每日任务后自动补记并立刻刷新为今日待打卡" width="100%" /><br />
      <sub><b>Windows 桌面端</b>：点击勾选「逾期 1 天」每日任务，自动补记日志并瞬间刷新为今日待打卡</sub>
    </td>
    <td align="center" width="28%">
      <img src="./docs/images/showcase/demo-mobile-themes.gif" alt="Android 端页面切换与深色/浅色极简/柔和手账风实时换肤演示" width="100%" /><br />
      <sub><b>Android 客户端</b>：每日 / 待办 / 纪念日 / 月历浏览，以及 3 套视觉风格实时切换</sub>
    </td>
  </tr>
</table>

### 桌面端核心视图一览

<p align="center">
  <img src="./docs/images/showcase/features-grid.png" alt="刻答清单桌面端每日待办、42 格月历、纪念日与生日、全局快捷录入与桌面悬浮微件" width="100%" />
</p>

## 快速开始

### 方式一：Docker + SQLite 自托管（推荐默认）

```bash
cp .env.example .env
# 编辑 .env 设置强随机 KEDADO_API_KEY
docker compose up -d --build
```

> **数据卷与升级说明**：`docker-compose.yml` 默认使用 Docker 命名卷 `kedado_data:/app/data`（自动匹配容器内非 root `node` 用户权限）。若你此前使用旧版宿主机绑定挂载 `./data`，升级前请先 `docker compose down` 备份 `./data/kedado.db`，然后选择继续在 `docker-compose.yml` 中使用 `- ./data:/app/data`（Linux 上先执行 `chown -R 1000:1000 ./data`），或将备份复制到 `kedado_data` 卷后再启动。

#### 后续无损升级（推荐）

仓库根目录内置了 [`update.sh`](./update.sh) 一键升级脚本，会自动拉取最新代码、重新构建镜像并重启容器，完整保留 `.env` 配置（API Key）与 `kedado_data` 历史数据（服务启动时自动幂等补齐数据库新字段）：

```bash
bash /path/to/KedaDo/update.sh
```

验证服务：

```bash
curl http://127.0.0.1:8787/health
```

### 方式二：Cloudflare Workers + D1

```bash
npm install
npm run build
cd apps/server
cp wrangler.toml.example wrangler.toml
npx wrangler d1 create kedado-db
# 将生成的 database_id 填入 wrangler.toml
npx wrangler d1 migrations apply kedado-db --remote
npx wrangler secret put KEDADO_API_KEY
npx wrangler deploy
```

> **D1 迁移说明**：正式迁移按顺序包含 `0001_init.sql`（基础表）、`0002_sync_seq.sql`（新增同步游标与日志规范化）、`0003_sanitize_legacy_dates.sql`（历史非法日期清洗并推进游标）、`0004_daily_task_repeat.sql`（每日清单自定义重复规则字段）。若你此前曾部署过内测中间版本（其 `0001_init.sql` 已提前包含 `sync_seq` 列），升级时请勿重复执行 `0002_sync_seq.sql`，直接按序执行后续迁移即可。

### 本地开发与测试（Node.js >= 22.13 / 推荐 Node 24）

```bash
npm install
npm run build
npm test
KEDADO_API_KEY=dev-secret-strong-key npm run dev:server
# 启动 Tauri 桌面端开发模式（需提前安装 Rust 工具链）
npm run dev:desktop
```

## AI Agent 接入配置示例

### 1. 支持远程 Streamable HTTP MCP 的客户端（Antigravity / Codex / Claude 等）

```json
{
  "mcpServers": {
    "kedado": {
      "url": "https://your-kedado-host/mcp",
      "headers": {
        "Authorization": "Bearer YOUR_KEDADO_API_KEY"
      }
    }
  }
}
```

### 2. 仅支持本地 stdio MCP 的客户端（使用内置桥接器）

```json
{
  "mcpServers": {
    "kedado": {
      "command": "node",
      "args": ["/path/to/KedaDo/packages/mcp-stdio-bridge/dist/index.js"],
      "env": {
        "KEDADO_SERVER_URL": "http://127.0.0.1:8787",
        "KEDADO_API_KEY": "YOUR_KEDADO_API_KEY"
      }
    }
  }
}
```

### 3. OpenAPI / REST 接入（DeepSeek Harness / 自定义脚本）

- OpenAPI 3.1 规范地址：`GET /api/v1/openapi.json`
- 鉴权请求头：`Authorization: Bearer YOUR_KEDADO_API_KEY`

## 路线图

- [x] **Phase 1**：开源 Monorepo、SQLite/D1 双适配器、每日逾期状态机与自定义重复规则（每日 / 法定工作日 / 每周 / 每月）、农历/倒数+累计日引擎、中国法定节假日调休数据、REST 同步接口、标准 MCP Server 与 stdio 桥接
- [x] **Phase 2**：Flutter Android 客户端（离线优先本地 SQLite 与云端双向同步、可扩展 Theme Tokens、新手引导与版本更新检测）
- [x] **Phase 3**：Android 精确闹钟多级提醒调度 + 4×4 月视图桌面日历小组件（休/班调休、国内外节日、农历、节气、非每日提醒）
- [x] **Phase 4**：深色模式与多风格皮肤（极简高效 / Material You 动态取色 / 柔和手账风）+ Tauri 2 Windows 桌面端（托盘自启、全局快捷录入、桌面悬浮微件、Mica/Acrylic 材质、内置 MCP 配置中心与自动更新检测）
- [ ] **Phase 5**：macOS / Linux 桌面端打包适配与 iOS 客户端支持

## 许可证

本项目采用 **[MIT + NO CLAUDE License (MITNC-1.0)](./LICENSE)**（`SPDX-License-Identifier: LicenseRef-MITNC-1.0`）。详见根目录 [LICENSE](./LICENSE)。

## 支持项目

如果刻答清单对你有帮助，欢迎 Star 本仓库，也可以请作者喝杯咖啡：

<table>
  <tr>
    <td align="center">
      <img src="./docs/images/wechat-pay.png" width="200" alt="微信支付收款码" /><br />
      <sub><b>微信支付</b></sub>
    </td>
    <td align="center">
      <img src="./docs/images/alipay.png" width="200" alt="支付宝收款码" /><br />
      <sub><b>支付宝</b></sub>
    </td>
  </tr>
</table>

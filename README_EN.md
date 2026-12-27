# KedaDo (刻答清单)

[简体中文](./README.md) | **English**

Self-hosted, AI-native Todo & Calendar (TickTick alternative) with daily rollover tasks, Gregorian/Lunar anniversaries, Chinese holiday calendar, and native MCP / OpenAPI integration.

<p align="center">
  <img src="./docs/images/showcase/hero-showcase.png" alt="KedaDo Windows Desktop Dashboard, Quick-Add Popup, Floating Widget & Android 4x4 Calendar Widget Overview" width="100%" />
</p>

## Core Features

- **Daily Todo List (TickTick-style overdue rollover & custom repeat)**: Supports **4 repeat rules**—daily (default), workdays (automatically skipping Mainland China statutory holidays while including adjusted working weekends), custom days of the week, and specific days of the month. Unfinished items from previous days surface as a single overdue task the next day; checking it off logs completion and immediately refreshes today's or the next scheduled occurrence.
- **Non-Daily Tasks & Reminders**: Supports due dates/times, all-day tasks, priorities, tags, and multi-stage advance reminders (on time, X minutes/hours/days in advance).
- **Anniversaries & Birthdays**: Supports both Gregorian and Lunar calendars (including leap-month policies and automatic 29/30-day month handling). Birthdays support countdowns; anniversaries can enable **both** countdowns (e.g., "10 days until our 2nd anniversary") and count-ups (e.g., "100 days together" + recurring/custom milestones) with independently configurable reminders.
- **Native AI Agent Integration**: Out-of-the-box standard **MCP Streamable HTTP** (`/mcp`), local **stdio MCP bridge** (`@kedado/mcp-stdio-bridge`), and **OpenAPI 3.1** (`/api/v1/openapi.json`), compatible with mainstream agents such as Antigravity, Codex, Hermes, and DeepSeek Harness. The desktop app also includes a built-in **AI / MCP Center** for template copying, connectivity diagnostics, and one-click previewed config writing for local clients.
- **Month-View Calendar Engine**: Generates 42-cell monthly calendar snapshots including Mainland China statutory holiday "Off / Work" (休/班) badges, domestic and international holidays, Lunar dates, 24 solar terms, and all non-daily reminders for each day.
- **Android & Windows Desktop Apps (Offline-First & Multi-Theme)**:
  - **Android Client (Flutter)**: Offline-first local SQLite with two-way cloud sync, exact-alarm multi-stage reminder scheduling, and a 4×4 month-view home-screen calendar widget.
  - **Windows Desktop Client (Tauri 2 + React)**: Offline-first local SQLite with two-way cloud sync, silent tray autostart, global hotkey quick-add popup, floating desktop widget (Today / Month views), and Windows Mica / Acrylic window materials.
  - **Appearance & Updates**: Both clients support Light / Dark / System modes, **3 built-in visual themes** (Minimalist, Material You dynamic color, Soft Journal), interactive onboarding tutorials, and automatic GitHub Releases update checks.
- **Dual-Mode Lightweight Deployment**: Defaults to self-hosted **Docker + SQLite (WAL)**, while retaining **Cloudflare Workers + D1** deployment configuration in the same repository.

## Screenshots & Interactive Demos

### AI-Native MCP Workflow

Create and schedule reminders naturally from any MCP / OpenAPI-compatible AI client (DeepSeek, Antigravity, Codex, etc.), synced instantaneously across Windows Desktop and Android:

<p align="center">
  <img src="./docs/images/showcase/mcp-workflow.png" alt="Creating a KedaDo reminder via MCP inside an AI chat client alongside the built-in Desktop AI / MCP Center" width="100%" />
</p>

### Interactive Highlights (Overdue Rollover & Multi-Theme Switching)

<table>
  <tr>
    <td align="center" width="72%">
      <img src="./docs/images/showcase/demo-rollover.gif" alt="Checking off an overdue daily task on Windows Desktop logs completion and immediately refreshes today's occurrence" width="100%" /><br />
      <sub><b>Windows Desktop</b>: Checking off an overdue daily task automatically logs completion and refreshes today's item</sub>
    </td>
    <td align="center" width="28%">
      <img src="./docs/images/showcase/demo-mobile-themes.gif" alt="Android app navigation and real-time switching between Dark, Minimalist Light, and Soft Journal themes" width="100%" /><br />
      <sub><b>Android Client</b>: Smooth navigation across Daily, Todos, Anniversaries, Calendar & real-time theme switching</sub>
    </td>
  </tr>
</table>

### Desktop Feature Gallery

<p align="center">
  <img src="./docs/images/showcase/features-grid.png" alt="KedaDo Desktop Daily Tasks, 42-cell Chinese Calendar, Anniversaries & Birthdays, Quick-Add and Floating Widget" width="100%" />
</p>

## Quick Start

### Option 1: Docker + SQLite Self-Hosted (Recommended Default)

```bash
cp .env.example .env
# Edit .env and set a strong random KEDADO_API_KEY
docker compose up -d --build
```

> **Data Volume & Upgrade Notes**: `docker-compose.yml` uses the Docker named volume `kedado_data:/app/data` by default (automatically matching the container's non-root `node` user permissions). If you previously used a host bind mount `./data`, run `docker compose down` and back up `./data/kedado.db` before upgrading. You can then either keep `- ./data:/app/data` in `docker-compose.yml` (run `chown -R 1000:1000 ./data` on Linux first) or copy your backup into the `kedado_data` volume before starting.

#### Seamless Subsequent Upgrades (Recommended)

The repository root includes a one-command upgrade script [`update.sh`](./update.sh) that pulls the latest code, rebuilds the image, and restarts the container while fully preserving your `.env` configuration (API Key) and `kedado_data` history (new database columns are applied idempotently on startup):

```bash
bash /path/to/KedaDo/update.sh
```

Verify the service:

```bash
curl http://127.0.0.1:8787/health
```

### Option 2: Cloudflare Workers + D1

```bash
npm install
npm run build
cd apps/server
cp wrangler.toml.example wrangler.toml
npx wrangler d1 create kedado-db
# Fill the generated database_id into wrangler.toml
npx wrangler d1 migrations apply kedado-db --remote
npx wrangler secret put KEDADO_API_KEY
npx wrangler deploy
```

> **D1 Migration Notes**: Official migrations run in order: `0001_init.sql` (base tables), `0002_sync_seq.sql` (sync cursor and log normalization), `0003_sanitize_legacy_dates.sql` (sanitizing legacy invalid dates and advancing the cursor), and `0004_daily_task_repeat.sql` (custom repeat rules for daily tasks). If you previously deployed an intermediate beta build whose `0001_init.sql` already included the `sync_seq` column, do not re-run `0002_sync_seq.sql`—apply only the subsequent migrations in order.

### Local Development & Testing (Node.js >= 22.13 / Node 24 Recommended)

```bash
npm install
npm run build
npm test
KEDADO_API_KEY=dev-secret-strong-key npm run dev:server
# Start Tauri desktop dev mode (requires Rust toolchain)
npm run dev:desktop
```

## AI Agent Integration Examples

### 1. Remote Streamable HTTP MCP Clients (Antigravity / Codex / Claude, etc.)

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

### 2. Local stdio-Only MCP Clients (Using Built-in Bridge)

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

### 3. OpenAPI / REST Integration (DeepSeek Harness / Custom Scripts)

- OpenAPI 3.1 specification: `GET /api/v1/openapi.json`
- Auth header: `Authorization: Bearer YOUR_KEDADO_API_KEY`

## Roadmap

- [x] **Phase 1**: Open-source monorepo, SQLite/D1 dual adapters, daily overdue state machine & custom repeat rules (daily / statutory workdays / weekly / monthly), Lunar & countdown/count-up engine, Chinese statutory holiday adjustment data, REST sync API, standard MCP Server & stdio bridge
- [x] **Phase 2**: Flutter Android client (offline-first local SQLite & two-way cloud sync, extensible Theme Tokens, onboarding tutorial & update checks)
- [x] **Phase 3**: Android exact-alarm multi-stage reminder scheduling + 4×4 month-view home-screen calendar widget (Off/Work badges, domestic/international holidays, Lunar dates, solar terms, non-daily reminders)
- [x] **Phase 4**: Dark mode & multi-style themes (Minimalist / Material You dynamic color / Soft Journal) + Tauri 2 Windows desktop client (tray autostart, global quick-add hotkey, floating desktop widget, Mica/Acrylic materials, built-in MCP center & auto update checks)
- [ ] **Phase 5**: macOS / Linux desktop packaging & iOS client support

## License

This project is licensed under the **[MIT + NO CLAUDE License (MITNC-1.0)](./LICENSE)** (`SPDX-License-Identifier: LicenseRef-MITNC-1.0`). See [LICENSE](./LICENSE) for details.

## Support

If KedaDo is helpful to you, consider starring this repository or buying the author a coffee:

<table>
  <tr>
    <td align="center">
      <img src="./docs/images/wechat-pay.png" width="200" alt="WeChat Pay QR Code" /><br />
      <sub><b>WeChat Pay</b></sub>
    </td>
    <td align="center">
      <img src="./docs/images/alipay.png" width="200" alt="Alipay QR Code" /><br />
      <sub><b>Alipay</b></sub>
    </td>
  </tr>
</table>

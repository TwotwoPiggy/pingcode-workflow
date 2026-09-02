# 📋 门下省任务看板 (TASK.md)

## 任务执行清单

- [x] `[TASK-01]` 初始化工程骨架与 TypeScript 配置 (`package.json`, `tsconfig.json`, `.gitignore`)
- [x] `[TASK-02]` 实现数据类型定义与配置管理模块 (`src/core/types.ts`, `src/core/config.ts`)
- [x] `[TASK-03]` 实现 PingCode OpenAPI 客户端与 Mock 模式 (`src/core/pingcode-api.ts`)
- [x] `[TASK-04]` 实现 HTML 转 Markdown 引擎与 AI 结构化模版生成器 (`src/core/markdown-engine.ts`)
- [x] `[TASK-05]` 实现本地四态状态机存储与流转引擎 (`src/core/task-store.ts`)
- [x] `[TASK-06]` 实现定时轮询调度器与 Release Notes 生成器 (`src/core/scheduler.ts`, `src/core/release-notes.ts`)
- [x] `[TASK-07]` 构建轻量嵌入式 API 服务与系统唤醒能力 (`src/server/app.ts`, `src/server/routes.ts`)
- [x] `[TASK-08]` 构建 MCP Server 适配层与 Agent Skill 规范 (`src/mcp/pingcode-mcp.ts`, `src/skills/pingcode/SKILL.md`)
- [x] `[TASK-09]` 构建现代高集成度 Web UI 看板 (`src/ui/index.html`, `src/ui/style.css`, `src/ui/app.js`)
- [x] `[TASK-10]` 编写完备的自动化单测与流程验证 (`test/`)

## 质量门禁 (Quality Gates)
- [x] [UAT-01] 支持 PingCode OpenAPI Client 鉴权与条件查询，支持自定义状态映射
- [x] [UAT-02] 任务保存为结构化 Markdown（含 Frontmatter、验收清单、Copilot/Qoder 友好引导）
- [x] [UAT-03] 本地四态目录（Pending/In Progress/Completed/Archived）幂等流转
- [x] [UAT-04] Web UI Hub 看板一键直达（一键在 VSCode 中打开、一键跳转 PingCode 网页、一键复制 AI 提示词）
- [x] [UAT-05] 自动化单测 100% 绿灯通过

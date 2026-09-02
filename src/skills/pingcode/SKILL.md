---
name: pingcode
description: PingCode 研发闭环智能体技能：自动化拉取分配任务、启动开发、编写验证测试、交付归档与发布
---

# PingCode 敏捷研发闭环 Agent 指令规范

本技能专为赋能 GitHub Copilot、Qoder、Cursor 及研发智能体自主闭环处理 PingCode 工作项（需求/任务/缺陷）而设计。

## 常用指令语法 (Slash Commands)

- `/pingcode sync`：拉取 PingCode 最新分配给我的待办工作项至 `.tasks/pending/`。
- `/pingcode next`：自动拉取并领取优先级最高的第一条待办任务，进入全自动编码与验证流。
- `/pingcode run <TaskID>`：指定执行特定任务（如 `/pingcode run DEV-101`）。
- `/pingcode done <TaskID>`：标记任务开发完成，流转为 `completed` 并可选回写 PingCode。
- `/pingcode release [version]`：聚合已交付任务，生成 Release Notes 发版日志。

---

## 🤖 智能体自主执行标准工作流 (Standard Workflow)

当收到用户的 `/pingcode next` 或开发任务执行指令时，请按以下 5 步自主推进：

### 步骤 1: 扫描并领取任务
- 检索 `.tasks/pending/` 目录中的待办 Markdown 任务（或调用 MCP 工具 `pingcode_list_tasks({ status: 'pending' })`）。
- 将该任务流转为进行中（移动到 `.tasks/in_progress/` 或调用 `pingcode_start_task`）。

### 步骤 2: 深入研读需求与验收边界
- 完整阅读该任务 Markdown 文件，提炼：
  - **核心目标**（Bug 触发机理 或 需求输入输出规范）
  - **影响范围**（涉及的代码文件与组件）
  - **验收条件**（明确的预期行为与边界用例）

### 步骤 3: 最小侵入式编码实现
- 定位项目源码，遵循既有代码风格与命名规范，编写业务逻辑代码。
- 严禁无关文件的非预期修改。

### 步骤 4: 编写测试与严格验证
- 针对当前修改编写/补充单元测试（Unit Test）或集成测试。
- 运行测试指令（如 `npm test` 或 `vitest`），确保 **100% 绿灯通过**。

### 步骤 5: 交付归档与汇报
- 将该任务 Markdown 移动至 `.tasks/completed/` 目录（或调用 `pingcode_complete_task`）。
- 向开发者输出简明交付总结：包含修复/实现点、修改文件列表、测试验证截图/日志。

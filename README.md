# ⚡ PingCode DevHub (智能研发协同中枢)

> 为系统开发工程师量身打造：通过 PingCode OpenAPI 定时拉取任务，自动转换为结构化 Markdown 任务文件，赋能 **GitHub Copilot / Qoder** 自主开发与验证，提供全景看板、一键 VSCode 直达与发版归档。

---

## 🌟 核心特性

1. **零终端负担 · 现代化本地 Web UI 看板**
   - 包含四态生命周期看板：`待开发 (Pending)` ➔ `开发中 (In Progress)` ➔ `待部署 (Completed)` ➔ `已发布 (Archived)`。
   - 自动后台轮询 PingCode，无需常驻终端操作。

2. **三维一键直达体系**
   - 🚀 **`VSCode` 直达**：点击卡片一键唤醒 VSCode 并打开本地 Markdown 文件。
   - 🌐 **`PingCode` 直达**：点击卡片一键跳转至 PingCode 网页端原始任务。
   - 📁 **`本地文件` 定位**：点击一键在 Windows 资源管理器中高亮定位文件。
   - 📋 **`复制 Prompt`**：一键复制为 Copilot / Qoder 结构化适配的 Prompt 提示词。

3. **全自动闭环 (MCP 协议 & `/pingcode` 指令)**
   - 内置标准 **MCP Server (Model Context Protocol)**，Copilot 和 Qoder 可直接在对话框中调用工具自主拉取、编码、测试和回写。
   - 附带可直接让 Agent 执行的 **自驱研发提示词模版**。

4. **高度可定制的状态映射**
   - 灵活支持团队自定义状态流转（如 `未开始` ➔ `进行中` ➔ `待部署 (UAT)` ➔ `待测试` 等）。
   - 支持开发交付完成后可选自动回写状态至 PingCode 平台。

5. **一键发版 (Release Notes)**
   - 自动聚合已交付的 `completed` 任务，按 Feature / Bugfix / Task 自动分组生成标准 Release Notes，并一键归档。

---

## 🚀 极速启动 (Quick Start)

### 1. 启动 Web 控制台
```bash
# 双击 start-hub.bat 或在终端运行：
npm start
```
服务启动后会自动打开浏览器访问：**`http://localhost:3780`**。

> 💡 **提示**：默认已开启 `mockMode: true`，开箱即带有示例 Bug 与需求任务，无需配置即可完整体验看板交互与流转！

---

## ⚙️ PingCode OpenAPI 凭证配置流程（4 步搞定）

```mermaid
sequenceDiagram
    autonumber
    actor Dev as 开发工程师
    participant PC as PingCode 管理后台
    participant Hub as PingCode DevHub (Web/Config)
    participant AI as Copilot / Qoder Agent

    Dev->>PC: 1. 进入「管理后台」➔「开发集成」➔「REST API」
    PC-->>Dev: 生成 Client ID 与 Client Secret
    Dev->>Hub: 2. 打开 Web 控制台 (设置) 填入凭证与自定义状态
    Hub->>PC: 3. 点击「测试连接」验证 OAuth2 连通
    Hub->>Hub: 4. 自动定时拉取任务到 .tasks/pending/
    Dev->>AI: 发送 Agent 提示词模版
    AI->>Hub: 自动读取任务 ➔ 编码 ➔ 单测 ➔ 流转到 completed/
```

### 步骤 1：在 PingCode 平台获取 OpenAPI 凭据
1. 使用管理员或有权限账号登录 PingCode；
2. 点击右上角头像 ➔ **「管理后台」** ➔ 左侧菜单 **「开发集成」** ➔ **「REST API」**；
3. 点击 **「新建应用/凭据」**：
   - **名称**：例如 `DevHub-Agent`
   - **权限范围**：勾选 `项目管理 (pjm)`、`工作项查看与修改` 权限；
4. 创建成功后，复制保存生成的 **`Client ID`** 与 **`Client Secret`**。

### 步骤 2：在 Web 控制台配置（或编辑 `pingcode.config.json`）
1. 运行 `start-hub.bat` 打开 Web 控制台（`http://localhost:3780`）；
2. 点击右上角 **`⚙️ 设置`** 按钮：
   - **Base URL**：保持默认 `https://open.pingcode.com`（私有化部署填私有域名）；
   - **Client ID & Client Secret**：粘贴刚才获取的凭据；
   - **抓取的目标状态**：填入自定义状态，例如：`未开始, 待办, To Do, 进行中`；
   - **交付目标状态**：填入开发交付完成的目标状态，例如：`待部署`；
   - **定时轮询**：建议设为 `10` 或 `15` 分钟；
   - **取消勾选** `启用 Mock 演示模式`（切换到真实 PingCode 数据）；
3. 点击 **「测试连接」**，提示 `✅ 连接成功` 后点击 **「保存配置」**。

---

## 🤖 AI Agent (Copilot / Qoder) 自驱执行提示词模版

已在项目中内置了规范文件：[`AGENT_PROMPT.md`](./AGENT_PROMPT.md) 与 [`.github/copilot-instructions.md`](./.github/copilot-instructions.md)。

### 模版 1：【Agent 全自动自驱领单与闭环提示词】🔥（推荐）
*直接复制以下内容发送给 GitHub Copilot Chat、Qoder、Cursor 等智能体：*

```markdown
你是一名高阶系统开发工程师智能体。请按照以下标准工作流，自主完成本地分配的 PingCode 任务：

### 执行工作流：
1. **【扫描待办】**：
   - 读取工作区 `.tasks/pending/` 目录下的 Markdown 任务文件。
   - 自动选择优先级最高（P1/紧急/高）或最新的一项任务。

2. **【标记开工】**：
   - 将选中的任务文件（如 `.tasks/pending/DEV-101.md`）移动至 `.tasks/in_progress/DEV-101.md`。
   - 更新该文件 Frontmatter 中的 `workflow_status: "in_progress"`。

3. **【研读需求与定位】**：
   - 阅读该任务的【任务描述】、【缺陷复现步骤】与【验收标准】。
   - 在代码库中检索相关文件，确定最小侵入式的修改方案。

4. **【编码实现与测试】**：
   - 按照规范编写/修改代码逻辑。
   - 编写针对性的单元测试，并执行测试命令（如 `npm test`、`pytest` 等），**确保 100% 绿灯通过**。

5. **【交付归档与汇报】**：
   - 测试通过后，将任务文件移动至 `.tasks/completed/DEV-101.md`，更新状态为 `completed`。
   - 向我汇报：完成的任务编号、修改的文件清单及测试通过结果。

请立即开始执行上述流程！
```

---

### 模版 2：【指定单任务执行提示词】

```markdown
请协助我完成以下 PingCode 任务并实现闭环交付：

【目标任务】: .tasks/pending/DEV-101.md

【执行要求】:
1. 读取该文件并将其移至 `.tasks/in_progress/DEV-101.md`；
2. 按照任务中描述的验收标准进行编码修复与功能实现；
3. 编写/运行单元测试，确保测试用例全部绿灯通过；
4. 测试通过后将文件移至 `.tasks/completed/DEV-101.md`；
5. 输出修改摘要与测试验证结论。
```

---

## 🔌 与 GitHub Copilot & Qoder 原生 MCP 集成

DevHub 内置标准 **Model Context Protocol (MCP)** 服务，暴露了以下原生工具：
- `pingcode_sync`: 拉取最新 PingCode 任务
- `pingcode_list_tasks`: 查询本地任务列表
- `pingcode_start_task`: 领取任务并转为进行中
- `pingcode_complete_task`: 交付任务并转为待部署（可选回写 PingCode）
- `pingcode_generate_release_notes`: 生成发版日志

### 1. VSCode (GitHub Copilot / Cline / Roo Code) MCP 配置
在 VSCode MCP 配置文件中加入：
```json
{
  "mcpServers": {
    "pingcode": {
      "command": "node",
      "args": ["d:/Computers/AIDevelop/Tools/Skills/pingcode/dist/mcp/pingcode-mcp.js"]
    }
  }
}
```

### 2. Qoder MCP 配置
在 Qoder 的 Settings ➔ MCP Servers 页面中添加：
- **Name**: `pingcode`
- **Command**: `node`
- **Args**: `d:/Computers/AIDevelop/Tools/Skills/pingcode/dist/mcp/pingcode-mcp.js`

> 💬 **对话触发**：在 Copilot / Qoder 对话框中直接说：
> *“帮我完成 PingCode 分配给我的下一个缺陷并运行测试”*，AI 将全自动调用工具链闭环完成！

---

## 📁 目录结构说明

```
pingcode/
├── pingcode.config.json     # 配置文件 (API 凭证、状态映射、轮询间隔)
├── start-hub.bat            # Windows 双击一键启动脚本
├── AGENT_PROMPT.md          # 专供 AI Agent 自驱执行的提示词模版
├── .tasks/                  # 本地任务四态生命周期目录
│   ├── pending/             # 待开发任务池
│   ├── in_progress/         # 正在开发中的任务
│   ├── completed/           # 已交付/待部署的任务 (等待发版)
│   └── archived/            # 已发版归档的历史任务
├── releases/                # 自动生成的 Release Notes 发版记录
├── src/
│   ├── core/                # OpenAPI 客户端、Markdown 引擎、状态机、发版生成器
│   ├── mcp/                 # MCP Server (Model Context Protocol 工具集)
│   ├── server/              # 本地 Express API 服务
│   ├── skills/              # Agent Skill 规范文件
│   └── ui/                  # 现代看板 UI 控制台 (SPA)
└── test/                    # 单元测试与验证套件
```

---

## 🧪 运行测试

```bash
npm test
```

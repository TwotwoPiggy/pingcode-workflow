# PingCode 与 GitLab 集成关联指南

> 本文档整理了 PingCode（SaaS 版及私有化部署）与 GitLab（含 GitLab.com 与自建 GitLab CE/EE）关联集成的核心能力、配置步骤、自动关联规则，以及与 **PingCode DevHub** 当前项目的协同建议。

---

## 一、集成能力概览

PingCode 官方原生支持与 GitLab 深度打通，主要通过 **GitLab App（Webhook 集成）** 和 **PingCode Flow（自动化引擎）** 实现两层能力：

1. **研发数据双向追踪（GitLab App / Webhook）**
   在 PingCode 工作项（需求、任务、缺陷）详情页的 **「开发」** 面板中，可直接查看并跳转关联的：
   - **Branch（分支）**
   - **Commit（代码提交记录与变更链接）**
   - **Merge Request（MR 状态：`Open` / `Merged` / `Closed`）**

2. **状态自动化流转（PingCode Flow）**
   通过代码开发事件自动驱动 PingCode 工作项状态变更，例如：
   - 在 GitLab 创建关联分支时 → 工作项自动流转为「进行中」
   - 在 GitLab 发起 Merge Request 时 → 工作项自动流转为「Code Review / 待审核」
   - 当 Merge Request 被合并（Merged）时 → 工作项自动流转为「已完成 / 待部署」

---

## 二、标准配置流程（3 步完成）

### 第一步：在 PingCode 中创建开放凭据
1. 使用管理员账号登录 PingCode，进入 **「后台管理」** → **「凭据管理 / REST API」**。
2. 点击 **「新建应用 / 凭据」**，填写以下信息：
   - **应用名称**：如 `GitLab App`
   - **鉴权方式**：`Client Credentials`
   - **权限范围**：勾选 `DevOps: 开发 (读写)`（或对应开发集成读写权限）
3. 保存后，复制并妥善保管生成的 **`Client ID`** 与 **`Client Secret`**。

### 第二步：在 PingCode 应用市场配置 GitLab 并获取 Webhook
1. 进入 PingCode **「应用市场」** → **「全部应用」** → 找到 **「GitLab」**。
2. 点击 **「配置应用」** 并添加 Webhook：
   - **名称**：自定义（如 `GitLab-Main-Webhook`）
   - **Client ID / Client Secret**：填入第一步获取的凭据
3. 保存配置后，系统会生成一个专属的 **`Webhook URL`**，复制备用。

> **注**：部分新版 PingCode（如 Ship / 研发管理新版）也支持通过 OAuth 或 GitLab Personal Access Token 直接绑定仓库与项目。

### 第三步：在 GitLab 中配置 Webhook
1. 登录 GitLab，进入需要关联的 **Project（项目）**（或 Group 级统一配置）。
2. 在左侧菜单依次进入 **`Settings`** → **`Webhooks`**。
3. 填写并勾选以下选项：
   - **URL**：粘贴第二步中从 PingCode 复制的 `Webhook URL`
   - **Trigger（触发器）**：勾选 **`Push events`** 和 **`Merge request events`**
   - **SSL verification**：若为自建内网 GitLab 且使用自签名证书，按需调整或配置可信证书
4. 点击 **Add webhook** 保存，并可点击 **Test** 测试推送是否返回 `200 OK`。

> **网络提示**：若 PingCode 为 SaaS 版而 GitLab 为企业内网私有化部署，需确保内网 GitLab 能够出网访问 PingCode 的 Webhook 地址；若双方均在私有化内网，则需确保两者之间网络策略互通。

---

## 三、日常开发自动关联规则（核心：`#工作项编号`）

配置完成后，PingCode 会解析 GitLab 推送事件中的 **`#工作项编号`**（编号可在工作项弹窗左上角查看，如 `#PLM-110`、`#DEV-101`、`#BUG-204`），自动建立关联。

> 支持在单条信息中提及多个编号，多个编号之间使用空格或斜杠分隔即可。

### 1. 关联 Branch（分支）
- **规则**：分支名称中包含 `#工作项编号`。
- **示例**：
  - `feature/#PLM-110-add-login`
  - `fix/#PLM-110/#PLM-111`（同时关联多个工作项）
- **特性**：一旦分支成功关联工作项，后续向该分支推送的**所有 Commit**（即使 Commit Message 中未写编号）都会自动关联到该工作项。

### 2. 关联 Commit（代码提交）
- **规则**：Commit Message 的任意位置包含 `#工作项编号`。
- **示例**：
  - `feat(auth): #DEV-101 支持扫码登录`
  - `fix: 修复登录页面样式问题 #PLM-112 #PLM-113`

### 3. 关联 Merge Request（MR）
满足以下**任一条件**即可自动关联：
1. MR 的**源分支（Source Branch）**本身已关联 PingCode 工作项；
2. MR 的 **Title（标题）** 或 **Description（描述）** 中包含 `#工作项编号`（如 `feat: 完成登录模块 #PLM-114`）。

---

## 四、进阶：通过 PingCode Flow 实现自动化联动

若希望打通“代码动作 → 项目状态流转”或“任务创建 → 自动建分支”，可在 **PingCode Flow** 中建立自动化规则：

1. 进入 **PingCode Flow**，点击 **「新建规则」**。
2. 设置 **触发器（Trigger）**：例如 `GitLab - 当 Merge Request 合并时`、`GitLab - 当创建分支时` 等。
3. 设置 **条件（Condition）**（可选）：限定特定项目、分支前缀（如 `main` / `release`）或工作项类型。
4. 设置 **执行动作（Action）**：例如 `更新工作项状态为「已完成 / 待测试」` 或 `在工作项中添加评论`。
5. 启用规则并观察执行日志。

---

## 五、结合 PingCode DevHub（当前项目）的协同提示

当前仓库中的 [`src/core/git-helper.ts`](../src/core/git-helper.ts) 已经内置了分支名与 Commit Message 的自动生成逻辑，目前的默认生成格式如下：

- **分支名**：`${branchType}/${identifier}-${slug}`（例如：`feat/DEV-101-login`）
- **Commit Message**：`${commitType}(${scope}): [${identifier}] ${cleanTitle}`（例如：`feat(core): [DEV-101] 支持扫码登录`）

### 适配建议
- **Commit Message 建议包含 `#` 前缀**：PingCode 官方 GitLab App 默认依据 `#编号` 进行正则匹配，当前的 `[DEV-101]` 缺少 `#` 符号，可能无法被自动识别。将其调整为 `#DEV-101` 或 `[#DEV-101]` 即可稳定触发自动关联。
- **分支名保持无 `#` 更稳妥**：由于 `#` 在部分 Shell 或 URL 中属于特殊字符（注释符/锚点），建议**保留无 `#` 的分支名**（如 `feat/DEV-101-login`），而统一通过 **Commit Message** 和 **MR 标题** 中的 `#DEV-101` 来触发 PingCode 关联。

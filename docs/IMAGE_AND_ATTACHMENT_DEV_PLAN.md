# 企业令牌模式下「正文图片 + 独立附件」离线化开发计划

> **文档状态**：已完成并验证  
> **目标版本**：`v1.2.0`  
> **配套接口规范**：[PINGCODE_IMAGE_ATTACHMENT_API_REFERENCE.md](./PINGCODE_IMAGE_ATTACHMENT_API_REFERENCE.md)

---

## 1. 目标与范围

解决 `pingcode-devhub` 在使用 **企业令牌模式（`client_credentials` / OpenAPI）** 拉取任务时无法获取图片的缺陷，同时补齐工作项独立附件的自动拉取与离线展示能力，实现 **「方案一 + 方案二」双通道完整闭环**：

1. **方案一（富文本正文内嵌图片离线化）**：
   - 在 OpenAPI 搜索工作项与获取工作项详情时启用 `include_public_image_token=true`，提取资源级 `public_image_token`；
   - 重构 `PingCodeClient.downloadAsset`，支持以 `?token=<public_image_token>`（兼容降级 `?access_token=`）直接从 `atlas.pingcode.com` 下载富文本图片到本地 `.tasks/assets/{identifier}/`，彻底解除对个人网页登录态接口 `/api/typhon/secret/file/public-image-token` 的强依赖；
   - 对列表接口偶发未返回 `public_image_token` 但 `description` 含 `<img>` 的命中任务，自动按并发上限补查单条详情补齐令牌。
2. **方案二（工作项独立附件与截图同步）**：
   - 新增 `PingCodeClient.getWorkItemAttachments(workItemId)`，支持通过 OpenAPI `/v1/attachments?principal_type=work_item&principal_id={id}`（含子路由兜底与 `authorization_code` / `mockMode` 兼容）拉取工作项关联附件；
   - 安全处理对象存储 `302` 跨域预签名重定向（自动剥离冲突的 `Authorization` 头），支持大文件体积阈值保护与同名/内嵌图片去重；
   - 升级 `MarkdownEngine`，将独立图片附件以 `![name](../assets/...)` 形式内嵌渲染、非图片附件以本地链接形式追加到任务 Markdown 的 `## 📎 任务附件与截图` 章节。
3. **存量 `pending` 任务裂图自愈**：
   - 当本地处于 `pending` 状态的任务文件仍残留未本地化的远程图片链接（或缺失本地 `assets` 文件）时，即使远端 `updated_at` 未变化，再次同步也会自动触发下载修复并更新 `pending/*.md`（严格不动 `in_progress` / `completed` / `archived` 下的开发者文件）。

---

## 2. 端到端数据流架构

```mermaid
flowchart TD
    A["触发同步 (TaskScheduler / MCP pingcode_sync)"] --> B["PingCodeClient.searchWorkItems()"]
    B --> C{"authMode?"}
    C -- "client_credentials (企业令牌)" --> D["POST /v1/pjm/workitems/search<br/>携带 include_public_image_token=true"]
    C -- "authorization_code (个人登录)" --> E["POST /api/agile/work-items<br/>+ enrichDescriptions()"]
    D --> F["本地项目 / 负责人 / 状态 / 类型过滤"]
    E --> F
    F --> G{"含 <img> 但缺 public_image_token?"}
    G -- "是 (OpenAPI 兜底)" --> H["并发限流调用 getWorkItemDetail(id)<br/>补齐 description 与 public_image_token"]
    G -- "否" --> I["传入 TaskStore.saveIncomingWorkItems()"]
    H --> I
    I --> J["1. 提取 description 中 <img> 链接<br/>调用 downloadAsset(..., { publicImageToken })"]
    J --> K["2. 调用 getWorkItemAttachments(item.id)<br/>去重已内嵌图片 + 体积阈值校验 + 下载落盘"]
    K --> L["3. MarkdownEngine.generateTaskMarkdown()<br/>替换正文图片路径 + 渲染『任务附件与截图』章节"]
    L --> M["写入/自愈更新 .tasks/pending/{identifier}.md"]
```

---

## 3. 模块级详细改造清单

### 阶段一：类型定义与配置扩展
**涉及文件**：`src/core/types.ts`, `src/core/config.ts`

1. **`src/core/types.ts`**：
   - 新增附件元数据结构 `PingCodeAttachment`：
     ```ts
     export interface PingCodeAttachment {
       id: string;
       name: string;           // 原始文件名，如 "error-shot.png"
       title?: string;         // 附件显示标题
       size?: number;          // 字节大小
       contentType?: string;   // MIME 类型，如 "image/png"
       url?: string;           // 附件资源 API 地址
       downloadUrl: string;    // 实际文件下载地址
       createdAt?: number;
     }
     ```
   - 新增已落盘附件渲染描述 `LocalizedAttachment`（供 `TaskStore` 传给 `MarkdownEngine`）：
     ```ts
     export interface LocalizedAttachment {
       name: string;
       relativePath: string;   // 例如 "../assets/DEV-101/att_1_error-shot.png"
       isImage: boolean;
       size?: number;
     }
     ```
   - 新增下载选项 `DownloadAssetOptions`：
     ```ts
     export interface DownloadAssetOptions {
       publicImageToken?: string;
       expectedContentType?: string;
     }
     ```
   - 扩展 `PingCodeWorkItem`：
     - 增加 `public_image_token?: string;`
     - 增加 `attachments?: PingCodeAttachment[];`
   - 扩展 `PingCodeWorkflowConfig`：
     - 保留 `downloadAssets?: boolean;`（默认 `true`，总控正文图片与附件下载）
     - 增加 `maxAttachmentSizeMB?: number;`（默认 `20`，超过该体积的超大非图片附件跳过下载，仅在 Markdown 中生成提示说明，防止阻塞同步）

2. **`src/core/config.ts`**：
   - 在 `DEFAULT_CONFIG.workflow` 中补充默认值 `maxAttachmentSizeMB: 20`，保持向后兼容。

---

### 阶段二：OpenAPI 客户端图片令牌与附件接口实现
**涉及文件**：`src/core/pingcode-api.ts`

1. **方案一：`searchWorkItems()` 与 `getWorkItemDetail()` 注入 `include_public_image_token`**
   - 在 `searchWorkItems()` 的 `client_credentials` 分支中：
     - 请求 URL 增加 `url.searchParams.set('include_public_image_token', 'true')`；
     - `searchPayload.payload` 增加 `include_public_image_token: true`；
     - 若响应顶层存在 `result.public_image_token`，自动回填给每个未单独携带 `public_image_token` 的 `pageItem`。
   - 在 `getWorkItemDetail(workItemId)` 的 `client_credentials` 分支中：
     - 请求 `/v1/pjm/workitems/${id}` 时附带 `?include_public_image_token=true`（若返回 `404`，自动兼容回退 `/v1/project/work_items/${id}?include_public_image_token=true`）。
   - 新增私有方法 `enrichOpenApiImageTokens(items, timeoutMs)`：
     - 在本地过滤完成后，仅针对 `item.description?.includes('<img') && !item.public_image_token` 的命中工作项，以并发度 `CONCURRENCY = 5` 调用 `getWorkItemDetail(item.id)` 补齐完整 `description` 与 `public_image_token`。

2. **方案二：新增 `getWorkItemAttachments(workItemId: string): Promise<PingCodeAttachment[]>`**
   - **Mock 模式**：为 `DEV-101` 预置 1 张模拟缺陷截图附件与 1 份日志附件，方便离线单测与演示。
   - **企业令牌模式 (`client_credentials`)**：
     - 主请求：`GET {baseUrl}/v1/attachments?principal_type=work_item&principal_id={workItemId}&page_size=100&page_index=0`；
     - 路由兼容：若主请求返回 `404`，依次尝试 `/v1/project/work_items/{workItemId}/attachments` 与 `/v1/pjm/workitems/{workItemId}/attachments`；
     - 单附件详情补全：若列表项存在 `id` 但无 `download_url`，按需请求 `GET {baseUrl}/v1/attachments/{id}` 获取 `download_url`；
     - 权限容错：若返回 `401 / 403`，打印清晰的中文排障警告（提示检查后台 REST API 凭据是否勾选「附件」只读权限）并返回空数组 `[]`，**绝不中断任务同步主流程**。
   - **个人授权码模式 (`authorization_code`)**：
     - 在 `enrichDescriptions` 拉取 `/api/agile/work-items/{id}` 时，顺带解析 `detail.attachments` 与 `references.attachments`，映射为统一的 `PingCodeAttachment[]` 挂在 `item.attachments` 上，`getWorkItemAttachments` 优先复用已挂载结果。

3. **重构 `downloadAsset(url: string, targetPath: string, options?: DownloadAssetOptions): Promise<boolean>`**
   - **`atlas.pingcode.com` / `/files/public/` 图床处理策略**：
     1. 若 `options?.publicImageToken` 存在：
        - 优先构造带 `?token={publicImageToken}` 的 URL 发起下载；
        - 若未通过校验（非 `2xx` 或返回 JSON/HTML），自动降级改用 `?access_token={publicImageToken}` 重试一次；
     2. 若无 `publicImageToken` 且处于 `authorization_code` 模式（或存在 `cookieJar`）：
        - 保留原有调用 `${loginBaseUrl}/api/typhon/secret/file/public-image-token` 换取令牌的逻辑，确保个人登录模式零退化；
   - **附件与通用受保护 URL 的 `302` 跨域重定向安全下载**：
     - 封装内部辅助方法 `fetchWithSafeRedirect(initialUrl, initialHeaders, signal, maxRedirects = 5)`：
       - 设置 `redirect: 'manual'`；
       - 捕获 `301 / 302 / 303 / 307 / 308` 与 `Location` 响应头；
       - 当跳转目标 `nextUrl.origin !== currentUrl.origin`（例如从 `open.pingcode.com` 跳往阿里云 OSS / AWS S3 预签名地址）时，自动移除 `Authorization` 和 `Cookie` 请求头后再跟随跳转；
   - **内容合法性校验优化**：
     - 对图片下载保留 JSON/HTML 错误页拦截；
     - 对独立非图片附件（如 `.json`、`.html`、`.txt` 日志附件），根据 `options?.expectedContentType` 或目标文件后缀放行合法文本内容（仅在 HTTP 状态码非 `2xx` 时判定失败），防止把真实的 `.json` 业务附件误判为鉴权错误丢弃！

---

### 阶段三：Markdown 渲染引擎升级
**涉及文件**：`src/core/markdown-engine.ts`

1. **增强 `extractImageUrls(html)`**：
   - 同时兼容单双引号、HTML 实体转义的 `&amp;`（如 `src="https://atlas.pingcode.com/files/public/xxx?a=1&amp;b=2"` 解码还原后再请求，同时在 `replaceHtmlImageUrls` 中兼容原始未解码字符串匹配替换）。
2. **扩展 `generateTaskMarkdown(item, workflowStatus, urlMap, attachments)`**：
   - 新增第 4 个可选参数 `attachments?: LocalizedAttachment[]`；
   - 当 `attachments && attachments.length > 0` 时，在 `## 📋 任务描述与背景` 与 `## 🎯 验收与验证清单 (Checklist)` 之间生成 `## 📎 任务附件与截图` 章节：
     - 图片附件输出：
       ```markdown
       ### 🖼️ 截图名称 (`att_1_screenshot.png`)
       ![截图名称](../assets/DEV-101/att_1_screenshot.png)
       ```
     - 非图片文件附件输出：
       ```markdown
       - 📄 [reproduce-payload.json (4.0 KB)](../assets/DEV-101/att_2_reproduce-payload.json)
       ```
3. **优化 `generateCopyablePrompt(item)` 与路由 Prompt 生成**：
   - 若传入的文本已经是本地落盘的 Markdown（如 `routes.ts` 中的 `/api/tasks/:id/prompt`），避免二次通过 `htmlToMarkdown` 破坏已转换好的 Markdown 图片语法 `![...](../assets/...)`。

---

### 阶段四：任务存储引擎去重、落盘与存量自愈
**涉及文件**：`src/core/task-store.ts`

1. **扩展 `saveIncomingWorkItems(items, client)` 客户端契约**：
   - `client` 可选接口支持 `downloadAsset(url, targetPath, options?)` 与 `getWorkItemAttachments?(workItemId)`。
2. **先判定是否需要处理资源（避免对已跳过的 `in_progress`/`completed`/`archived` 任务做多余网络请求）**：
   - 若本地任务已存在且 `existing.status !== 'pending'`，**直接 `skipped++` 并 `continue`**，既保护本地修改，又大幅减少无关任务的重复图片/附件下载开销！
3. **存量 `pending` 任务裂图自愈判定 (`needsAssetHeal`)**：
   - 对于 `existing.status === 'pending'` 的任务，读取现有 `.md` 内容检查：
     - 是否仍包含远程未本地化的 `atlas.pingcode.com` / `<img` 链接；
     - 或 `.md` 中引用的 `../assets/...` 本地文件在磁盘上不存在；
     - 或远端新增了尚未写入 `.md` 的独立附件。
   - 只要满足 `remoteUpdated > existing.updatedAt || needsAssetHeal`，即执行资源下载与 Markdown 重写！
4. **正文图片 + 独立附件协同下载与去重**：
   - **Step A（正文图片）**：遍历 `extractImageUrls(item.description)`，传入 `{ publicImageToken: item.public_image_token }` 下载至 `img_{i+1}.{ext}`（并可根据响应文件魔数/扩展名修正后缀），记录已处理的文件特征（URL 去参路径 / 24 位文件 ID 集合 `inlineFileIds`）。
   - **Step B（独立附件）**：当 `this.downloadAssets` 开启且 `client.getWorkItemAttachments` 存在时：
     - 获取附件列表（优先用 `item.attachments ?? await client.getWorkItemAttachments(item.id)`）；
     - 过滤掉其 `id` 或 `downloadUrl` 文件标识已命中 `inlineFileIds` 的重复项；
     - 检查文件大小：若超过 `maxAttachmentSizeMB * 1024 * 1024` 且非图片，跳过下载；
     - 清洗安全文件名 `att_{idx}_{safeName}`，调用 `client.downloadAsset(att.downloadUrl, targetFilePath, { publicImageToken: item.public_image_token, expectedContentType: att.contentType })`；
     - 下载成功后组装 `LocalizedAttachment[]` 传入 `markdownEngine.generateTaskMarkdown(...)`。

---

### 阶段五：服务端代理接口同步适配
**涉及文件**：`src/server/routes.ts`

1. **升级 `GET /api/proxy-asset`**：
   - 支持可选 Query 参数 `token`（`public_image_token`）或 `taskId`；
   - 当 `authMode === 'client_credentials'` 且请求 `atlas.pingcode.com` 时：
     - 若传入了 `token`（或通过 `taskId` 查得 `public_image_token`），优先使用 `?token=` / `?access_token=` 代理拉取，不再盲目请求必败的 `/api/typhon/secret/file/public-image-token`。
2. **修复 `GET /api/tasks/:id/prompt`**：
   - 读取本地已生成的 `.md` 文件生成一键复制 Prompt 时，直接保留其中已离线化的 `../assets/...` 图片与附件引用，不再把 Markdown 当作 HTML 二次送入 Turndown。

---

## 4. 自动化测试与验收矩阵

所有新增逻辑均需编写 Vitest 单元测试（使用 `vi.spyOn(globalThis, 'fetch')` 模拟真实网关交互，不依赖外部网络），确保 `npm test` 100% 绿灯：

| 测试文件 | 新增测试用例覆盖点 |
| :--- | :--- |
| `test/pingcode-api.test.ts` | 1. `client_credentials` 搜索请求自动携带 `include_public_image_token=true` 并解析 `public_image_token`<br>2. 列表项含 `<img>` 但缺 `public_image_token` 时自动调用详情接口补齐<br>3. `downloadAsset` 访问 `atlas.pingcode.com` 时优先使用 `?token=`，失败时自动降级 `?access_token=`<br>4. `getWorkItemAttachments` 正常解析附件列表、`404` 备用路由回退、`403` 权限不足优雅降级不抛错<br>5. `downloadAsset` 遇到 `open.pingcode.com -> OSS` 跨域 `302` 重定向时自动剥离 `Authorization` 头<br>6. 下载合法的 `.json` 独立附件时不会被误判为错误响应拦截 |
| `test/markdown-engine.test.ts` | 1. 含 HTML `&amp;` 转义参数的 `<img src>` 正常提取与本地路径替换<br>2. 传入 `LocalizedAttachment[]` 时正确生成图片内嵌预览与非图片文件链接章节 |
| `test/task-store.test.ts` | 1. 同步任务时同时落盘正文图片 (`img_1.png`) 与独立附件 (`att_1_xxx.png`)，并自动去重同名内嵌图<br>2. 存量 `pending` 任务含未本地化远程图片时，即使 `updated_at` 不变也能自动自愈修复<br>3. 已处于 `in_progress` / `completed` 的任务不触发多余下载且绝不覆写本地文件 |

---

## 5. 实施步骤排期 (Execution Checklist)

- [x] **Step 1**：扩展 `src/core/types.ts` 与 `src/core/config.ts` 类型与默认配置
- [x] **Step 2**：升级 `src/core/pingcode-api.ts`（`include_public_image_token`、详情兜底、`getWorkItemAttachments`、`downloadAsset` 双参数重试与跨域 `302` 安全重定向）
- [x] **Step 3**：升级 `src/core/markdown-engine.ts`（`&amp;` 实体兼容、附件章节渲染、Prompt 生成保护）
- [x] **Step 4**：升级 `src/core/task-store.ts`（提前跳过非 `pending` 任务、正文图片与独立附件去重落盘、存量 `pending` 裂图自愈）
- [x] **Step 5**：同步更新 `src/server/routes.ts`（`/api/proxy-asset` 与 `/api/tasks/:id/prompt`）以及 `src/core/scheduler.ts` / `src/ui/app.js`
- [x] **Step 6**：补齐 `test/` 全套单元测试并执行 `npm run build && npm test` 全量验收

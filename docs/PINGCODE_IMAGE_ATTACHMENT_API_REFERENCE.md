# PingCode 企业令牌（OpenAPI）图片与附件离线化参考手册

> **适用项目**：`pingcode-devhub`  
> **目标场景**：使用企业令牌（`client_credentials` 客户端凭据模式）通过 `https://open.pingcode.com`（或私有化部署 OpenAPI 网关）拉取工作项时，完整获取**富文本描述内嵌图片**与**工作项独立附件**并离线落盘至本地 `.tasks/assets/`。  
> **关联开发计划**：[IMAGE_AND_ATTACHMENT_DEV_PLAN.md](./IMAGE_AND_ATTACHMENT_DEV_PLAN.md)

---

## 1. 背景与鉴权差异对比

PingCode 平台同时存在两套 API 体系，二者对图片与文件资源的鉴权机制完全隔离：

| 维度 | 企业令牌模式 (`client_credentials` / OpenAPI) | 个人授权码/账号模式 (`authorization_code` / Web 内部 API) |
| :--- | :--- | :--- |
| **API 网关** | 公有云：`https://open.pingcode.com`<br>私有化：`https://{domain}/open` | `https://{teamDomain}.pingcode.com` |
| **获取 Token** | `POST /v1/auth/token` (`grant_type=client_credentials`) | `POST /api/typhon/team/signin`（依赖验证码与 Session Cookie） |
| **稳定性** | **高**（无图形验证码、支持后台静默自动续期，适合无人值守轮询与 MCP） | **中低**（易触发图形验证码、两步验证或登录态失效） |
| **正文图片域名** | `https://atlas.pingcode.com/files/public/{fileId}`（或私有域名 `/files/public/{fileId}`） | 同左 |
| **正文图片鉴权** | 通过 OpenAPI 请求参数 `include_public_image_token=true` 获取资源级 **`public_image_token`**，拼接 `?token={public_image_token}` 访问 | 调用内部接口 `GET /api/typhon/secret/file/public-image-token`（**仅认个人登录态，企业 Token 调用必报 401/403**） |
| **独立附件列表** | `GET /v1/attachments?principal_type=work_item&principal_id={id}` | 工作项详情 `/api/agile/work-items/{id}` 内嵌或内部附件接口 |

---

## 2. 前置条件：PingCode 管理后台企业凭据权限配置 (Scopes)

在「PingCode 管理后台 ➔ 开发集成 ➔ REST API ➔ 应用凭据」中创建或编辑企业凭据时，**必须确保勾选以下权限范围（Scopes）**，否则对应接口会返回 `403 Forbidden`：

1. **项目管理 (`pjm` / `project`)**：
   - `工作项`：**只读**（若开启交付状态自动回写，需勾选**读写**）
   - `项目基础信息`：**只读**
2. **通用资源 / 附件 (`attachments` / `global`)**（**方案二必选**）：
   - `附件管理 / 附件`：**只读**（用于调用 `/v1/attachments` 查询工作项关联附件并获取下载链接）

> **排障提示**：修改应用凭据权限范围后，建议清空本地缓存的旧 `access_token`（或重启服务重新触发 `POST /v1/auth/token`），确保新签发的企业令牌包含最新 Scope。

---

## 3. 方案一接口规范：富文本内嵌图片 (`public_image_token`)

### 3.1 机制原理
自 PingCode v6.8.0 起，OpenAPI 为包含富文本字段的核心资源（工作项 `work_item`、测试用例 `test_case`、页面 `page` 等）开放了 `include_public_image_token` 参数。

- 默认情况下，OpenAPI 返回的工作项 JSON 中，`description` 为包含 `<img src="https://atlas.pingcode.com/files/public/xxx">` 的 HTML 字符串，但**不附带免登录查看凭证**。
- 当请求显式携带 `include_public_image_token` 参数时，服务端会在响应中签发临时有效的 **`public_image_token`**。

### 3.2 搜索工作项列表接口
- **Endpoint**：`POST /v1/pjm/workitems/search`（部分版本路由别名为 `POST /v1/pjm/work_items/search`）
- **Query 参数（兼容增强）**：`?include_public_image_token=true`
- **Headers**：
  ```http
  Authorization: Bearer <enterprise_access_token>
  Content-Type: application/json
  Accept: application/json
  ```
- **Request Body**：
  ```json
  {
    "mode": "query",
    "payload": {
      "filter": {
        "project.id": { "in": ["63e1bf51760505c8795ebccc"] }
      },
      "include_public_image_token": true,
      "include_deleted": false,
      "include_archived": false,
      "page_size": 50,
      "page_index": 0
    }
  }
  ```
  *(注：部分接口契约中 `payload.include_public_image_token` 也支持传入字段名 `"description"`；同时在 Query 与 Payload 传递 `true`，并对缺失 `public_image_token` 且含 `<img` 的条目回退单条详情接口，可实现最大版本兼容性。)*

### 3.3 获取单个工作项详情接口
- **Endpoint**：`GET /v1/pjm/workitems/{work_item_id}?include_public_image_token=true`  
  *(备用兼容路径：`GET /v1/project/work_items/{work_item_id}?include_public_image_token=true`)*
- **Headers**：
  ```http
  Authorization: Bearer <enterprise_access_token>
  Accept: application/json
  ```
- **Response 示例（节选）**：
  ```json
  {
    "id": "65f1a2b3c4d5e6f7a8b9c0d1",
    "identifier": "DEV-108",
    "title": "订单支付回调偶发重复扣款",
    "type": "bug",
    "description": "<p>报错日志截图如下：</p><p><img src=\"https://atlas.pingcode.com/files/public/65f1a2990011223344556677\" alt=\"image.png\" /></p>",
    "public_image_token": "IcF1VmJFF-UIi9lMU18m1NFFAruWXYx0ZAm90pJ2LGk",
    "updated_at": 1709881200
  }
  ```

### 3.4 图床 (`atlas.pingcode.com`) 图片下载协议
拿到 `public_image_token` 后，向图床请求图片二进制流：

1. **标准参数格式（OpenAPI 官方规范，优先尝试）**：
   ```http
   GET https://atlas.pingcode.com/files/public/{fileId}?token={public_image_token}
   Accept: image/*,*/*;q=0.8
   ```
2. **兼容参数格式（内部 Web 接口规范，降级重试）**：
   若 `?token=` 返回非 `200` 或 `Content-Type` 为 `application/json` / `text/html`，自动回退尝试：
   ```http
   GET https://atlas.pingcode.com/files/public/{fileId}?access_token={public_image_token}
   Accept: image/*,*/*;q=0.8
   ```
3. **注意事项**：
   - **已有参数去重**：若原始 `src` 中已带有 `token=` 或 `access_token=`，需用 `URL` 对象覆盖或先直接请求，避免重复拼接同名参数导致服务端解析失败。
   - **不向外部 CDN 发送企业 Bearer 头**：请求 `atlas.pingcode.com` 时仅通过 URL Query 传递 `token` / `access_token`，避免无关 `Authorization` 头引发网关冲突。
   - **时效性**：`public_image_token` 具有短期时效，**必须在同步任务时立即将图片下载为本地文件**（`.tasks/assets/{identifier}/img_1.png`），不可仅把带临时 token 的远程链接写入本地 Markdown。

---

## 4. 方案二接口规范：工作项独立附件 (`Attachments API`)

当提单人将截图、报错日志或接口文档上传到工作项的「附件」区域（而非粘贴在 `description` 富文本中）时，需通过通用附件接口获取。

### 4.1 获取工作项关联附件列表
- **主路由（OpenAPI 通用附件接口）**：
  ```http
  GET /v1/attachments?principal_type=work_item&principal_id={work_item_id}&page_size=100&page_index=0
  Authorization: Bearer <enterprise_access_token>
  Accept: application/json
  ```
- **备选兼容路由（按项目工作项子资源查询，当主路由返回 404 时自动探测）**：
  - `GET /v1/project/work_items/{work_item_id}/attachments`
  - `GET /v1/pjm/workitems/{work_item_id}/attachments`
- **授权码模式 (`authorization_code`) 兼容路由**：
  - 优先读取 `GET /api/agile/work-items/{work_item_id}` 响应中的 `data.value.attachments` / `data.references.attachments`；
  - 若仅有附件 ID 或未内嵌，查询内部附件列表或构造内部文件下载地址。

### 4.2 附件列表响应结构示例
```json
{
  "page_size": 100,
  "page_index": 0,
  "total": 2,
  "values": [
    {
      "id": "65f1b001760505c8795eb111",
      "name": "payment-error-screenshot.png",
      "title": "payment-error-screenshot.png",
      "size": 245820,
      "content_type": "image/png",
      "url": "https://open.pingcode.com/v1/attachments/65f1b001760505c8795eb111",
      "download_url": "https://open.pingcode.com/v1/attachments/65f1b001760505c8795eb111/download",
      "created_at": 1709881500
    },
    {
      "id": "65f1b002760505c8795eb222",
      "name": "reproduce-payload.json",
      "title": "reproduce-payload.json",
      "size": 4096,
      "content_type": "application/json",
      "url": "https://open.pingcode.com/v1/attachments/65f1b002760505c8795eb222",
      "download_url": "https://open.pingcode.com/v1/attachments/65f1b002760505c8795eb222/download",
      "created_at": 1709881510
    }
  ]
}
```
*(注：若列表项仅返回 `id` 与 `url` 而未直接包含 `download_url`，可按需调用单附件详情 `GET /v1/attachments/{attachment_id}` 提取 `download_url`。)*

### 4.3 附件二进制流下载与「302 对象存储预签名重定向」关键避坑

> [!WARNING]
> **经典企业级 API 陷阱：302 重定向至 OSS / S3 / COS 时的 `Authorization` 头冲突**

当请求 `GET https://open.pingcode.com/v1/attachments/{id}/download` 并携带 `Authorization: Bearer <token>` 时：
1. PingCode 网关校验完 Bearer Token 后，通常会返回 **`302 Found`**（或 `307`），`Location` 指向阿里云 OSS / 腾讯云 COS / AWS S3 的**预签名临时下载 URL**（自带 `?OSSAccessKeyId=...&Expires=...&Signature=...` 或 `?X-Amz-Signature=...`）。
2. 如果客户端直接透传原有的 `Authorization: Bearer <token>` 请求头去访问对象存储域名，OSS/S3 会因为**同时收到 Header 认证和 Query 预签名认证**而直接拒绝请求，返回 **`400 Bad Request` (`InvalidArgument: Only one auth mechanism allowed`)** 或 **`403 Forbidden`**！

**标准安全下载实现协议**：
1. 首次请求 `download_url` 时设置 `redirect: 'manual'`：
   - 若目标域名属于 `open.pingcode.com`（或配置的 `baseUrl` 同源），携带 `Authorization: Bearer <token>`；
   - 若 `download_url` 本身已是 `atlas.pingcode.com`，复用 3.4 节 `public_image_token` 逻辑；
   - 若 `download_url` 本身已是第三方云存储预签名链接（含 `Signature=` / `X-Amz-Signature=` / `token=`），**不携带** `Authorization` 头。
2. 若收到 `301 / 302 / 303 / 307 / 308` 且存在 `Location` 响应头：
   - 解析重定向后的 `nextUrl = new URL(location, currentUrl)`；
   - **跨域判定**：若 `nextUrl.origin !== currentUrl.origin`，剥离 `Authorization` 与 `Cookie` 头后再发起最终文件流请求；同源重定向则保留鉴权头。

---

## 5. 本地存储与 Markdown 渲染规范

### 5.1 目录与文件命名规范
所有离线资源统一落盘在 `{taskDir}/assets/{cleanIdentifier}/` 下：
- **正文内嵌图片**：`img_1.png`, `img_2.jpg` ...（保持与 `description` 出现顺序一致，相对路径为 `../assets/{cleanIdentifier}/img_1.png`）
- **工作项独立附件**：`att_{序号}_{安全文件名}`（如 `att_1_payment-error-screenshot.png`、`att_2_reproduce-payload.json`）
  - 安全文件名清洗规则：剥离路径分隔符与非法字符 `[\\/:*?"<>|\r\n]`，压缩连续空白/下划线，限制单文件名长度 `<= 80` 字符，保留原始扩展名，彻底杜绝路径穿越（Path Traversal）。

### 5.2 内嵌图片与独立附件去重规则
在部分 PingCode 模块中，粘贴到富文本中的图片可能同时出现在附件列表中。去重判定优先级：
1. 若附件的 `download_url` 或文件 ID（24 位 Hex）已出现在 `description` 提取出的 `<img src>` URL 中，则视为**已在正文中内嵌展示**，不再在底部「任务附件」章节重复渲染同一张图。
2. 其余独立上传的图片与文件，统一渲染至任务 Markdown 底部的 `## 📎 任务附件与截图` 章节：
   - **图片类附件**（`image/png`, `image/jpeg`, `image/gif`, `image/webp`, `image/svg+xml`, `image/bmp` 或对应后缀）：直接渲染为 Markdown 图片语法 `![{附件名}](../assets/{cleanIdentifier}/{localFile})`，确保 VSCode Markdown 预览及多模态 AI 智能体可直接读图。
   - **非图片类附件**（如 `.json`, `.log`, `.txt`, `.md`, `.pdf`, `.xlsx`, `.zip`）：渲染为本地相对文件链接 `- 📄 [{附件名} ({格式化大小})](../assets/{cleanIdentifier}/{localFile})`（超过体积上限如 `20MB` 的超大附件仅保留元信息与远程提示，避免阻塞同步）。

---

## 6. 常见错误码与排障速查表

| 现象 / HTTP 状态码 | 触发环节 | 根因分析 | 处理策略 |
| :--- | :--- | :--- | :--- |
| `200 OK` 但返回 JSON `{ code: 401/403 }` | 下载 `atlas.pingcode.com` 图片 | 未带 `token={public_image_token}`，或误用了 `/api/typhon/...` 换 token | 启用 `include_public_image_token=true`，校验响应 `Content-Type` 拒绝将 JSON 落盘为 `.png` |
| `403 Forbidden` | `GET /v1/attachments` | 企业应用凭据未勾选「附件」读取权限 Scope | 打印明确指引日志并优雅降级（不影响正文和任务主流程入库），引导在后台补勾权限 |
| `400 Bad Request` (OSS/S3 XML) | 下载 `download_url` 重定向后 | 跨域重定向至云存储预签名 URL 时透传了 `Authorization: Bearer` 头 | 使用 `redirect: 'manual'`，跨域跳转时自动剥离 `Authorization` 头 |
| 本地 `.tasks/pending/*.md` 仍是旧远程图片链接 | 修复代码后再次点击同步 | 原逻辑仅当 `remote.updated_at > local.updatedAt` 才覆写 `pending` 文件 | 对 `pending` 状态任务增加「未本地化图片/缺失离线资源自愈检测」，自动补齐图片并重写 `.md` |

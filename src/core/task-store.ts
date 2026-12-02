import fs from 'fs';
import path from 'path';
import {
  DevHubConfig,
  DownloadAssetOptions,
  LocalTask,
  LocalizedAttachment,
  PingCodeAttachment,
  PingCodeWorkItem,
  TaskWorkflowStatus,
} from './types.js';
import { MarkdownEngine } from './markdown-engine.js';

export interface TaskAssetClient {
  downloadAsset: (url: string, targetPath: string, options?: DownloadAssetOptions) => Promise<boolean>;
  getWorkItemAttachments?: (workItemId: string) => Promise<PingCodeAttachment[]>;
  getWorkItemAttachmentsResult?: (workItemId: string) => Promise<{ attachments: PingCodeAttachment[]; ok: boolean }>;
}

export class TaskStore {
  private baseDir: string;
  private markdownEngine: MarkdownEngine;
  private dirs: Record<TaskWorkflowStatus, string>;

  private assetsDir: string;
  private downloadAssets: boolean;
  private maxAttachmentSizeMB: number;
  private proxyBaseUrl: string;

  constructor(config: DevHubConfig, markdownEngine?: MarkdownEngine) {
    this.baseDir = path.resolve(process.cwd(), config.workflow.taskDir || './.tasks');
    this.markdownEngine = markdownEngine || new MarkdownEngine();
    this.downloadAssets = config.workflow.downloadAssets !== false;
    this.maxAttachmentSizeMB = config.workflow.maxAttachmentSizeMB ?? 20;
    this.proxyBaseUrl = `http://localhost:${config.port || 3780}`;
    this.assetsDir = path.join(this.baseDir, 'assets');
    this.dirs = {
      pending: path.join(this.baseDir, 'pending'),
      in_progress: path.join(this.baseDir, 'in_progress'),
      completed: path.join(this.baseDir, 'completed'),
      archived: path.join(this.baseDir, 'archived'),
    };
    this.initDirs();
  }

  public updateBaseDir(newDir: string, downloadAssets?: boolean, port?: number, maxAttachmentSizeMB?: number) {
    this.baseDir = path.resolve(process.cwd(), newDir || './.tasks');
    this.assetsDir = path.join(this.baseDir, 'assets');
    if (downloadAssets !== undefined) {
      this.downloadAssets = downloadAssets;
    }
    if (port !== undefined) {
      this.proxyBaseUrl = `http://localhost:${port}`;
    }
    if (maxAttachmentSizeMB !== undefined && maxAttachmentSizeMB > 0) {
      this.maxAttachmentSizeMB = maxAttachmentSizeMB;
    }
    this.dirs = {
      pending: path.join(this.baseDir, 'pending'),
      in_progress: path.join(this.baseDir, 'in_progress'),
      completed: path.join(this.baseDir, 'completed'),
      archived: path.join(this.baseDir, 'archived'),
    };
    this.initDirs();
  }

  private initDirs() {
    Object.values(this.dirs).forEach(dir => {
      if (!fs.existsSync(dir)) {
        fs.mkdirSync(dir, { recursive: true });
      }
    });
    if (!fs.existsSync(this.assetsDir)) {
      fs.mkdirSync(this.assetsDir, { recursive: true });
    }
  }

  /**
   * 规范化文件名，例如 PROJ-101.md (防止路径穿越)
   */
  private getFileName(identifier: string, title?: string): string {
    const cleanId = identifier.replace(/\.\./g, '').replace(/[\\/:*?"<>|]/g, '_').trim();
    return `${cleanId || 'task'}.md`;
  }

  /**
   * 扫描并返回全部本地任务
   */
  public getAllTasks(): LocalTask[] {
    const tasks: LocalTask[] = [];
    const statuses: TaskWorkflowStatus[] = ['pending', 'in_progress', 'completed', 'archived'];

    for (const status of statuses) {
      const dir = this.dirs[status];
      if (!fs.existsSync(dir)) continue;

      const files = fs.readdirSync(dir).filter(f => f.endsWith('.md'));
      for (const file of files) {
        const fullPath = path.join(dir, file);
        try {
          const content = fs.readFileSync(fullPath, 'utf-8');
          const task = this.parseTaskFile(fullPath, content, status);
          if (task) {
            tasks.push(task);
          }
        } catch (err) {
          console.warn(`[TaskStore] 解析任务文件失败 ${fullPath}: ${(err as Error).message}`);
        }
      }
    }

    return tasks.sort((a, b) => b.updatedAt - a.updatedAt);
  }

  /**
   * 根据 ID 或 Identifier 查找任务
   */
  public findTask(identifierOrId: string): { task: LocalTask; fullPath: string } | null {
    const all = this.getAllTasks();
    const clean = identifierOrId.trim().toLowerCase();
    const found = all.find(t => t.id.toLowerCase() === clean || t.identifier.toLowerCase() === clean);
    if (!found) return null;
    return { task: found, fullPath: found.filePath };
  }

  /**
   * 归一化时间戳为毫秒
   */
  private normalizeRemoteUpdatedAt(updatedAt?: number | string): number {
    if (!updatedAt) return 0;
    if (typeof updatedAt === 'string') {
      const parsed = new Date(updatedAt).getTime();
      return isNaN(parsed) ? 0 : parsed;
    }
    if (typeof updatedAt === 'number') {
      return updatedAt > 0 && updatedAt < 1e11 ? updatedAt * 1000 : updatedAt;
    }
    return 0;
  }

  /**
   * 提取 URL 或附件 ID 中的路径特征及 24 位 Hex 标识，用于正文内嵌图片与独立附件去重
   */
  private extractAssetIdentityKeys(raw?: string): string[] {
    if (!raw) return [];
    const keys: string[] = [];
    try {
      const u = new URL(raw, 'http://localhost');
      const cleanPath = u.pathname.replace(/\/+$/, '').toLowerCase();
      if (cleanPath && cleanPath !== '/') {
        keys.push(cleanPath);
      }
    } catch {
      // 非 URL 直接作为 ID 匹配
    }
    const hexMatches = raw.match(/[a-f0-9]{24}/gi);
    if (hexMatches) {
      for (const hex of hexMatches) {
        keys.push(hex.toLowerCase());
      }
    }
    return keys;
  }

  /**
   * 清洗独立附件文件名（防路径穿越、清除影响 Markdown 链接解析的括号等字符并保留扩展名）
   */
  private sanitizeAttachmentFilename(rawName: string, index: number): string {
    const base = path.basename(rawName || `attachment_${index}`).trim();
    const ext = path.extname(base).replace(/[\\/:*?"<>|\r\n\t\s()[\]#]/g, '');
    const stemRaw = ext ? base.slice(0, base.length - path.extname(base).length) : base;
    const safeStem = stemRaw
      .replace(/\.\./g, '')
      .replace(/[\\/:*?"<>|\r\n\t()[\]#]+/g, '_')
      .replace(/\s+/g, '_')
      .replace(/_+/g, '_')
      .replace(/^_+|_+$/g, '')
      .slice(0, 80) || `file_${index}`;
    const safeExt = ext && ext.length <= 16 ? ext : '';
    return `att_${index}_${safeStem}${safeExt}`;
  }

  /**
   * 判断独立附件是否为图片类型
   */
  private isImageAttachment(att: PingCodeAttachment): boolean {
    if (att.contentType && att.contentType.toLowerCase().startsWith('image/')) {
      return true;
    }
    const extFromName = path.extname(att.name || '').toLowerCase();
    if (/\.(png|jpe?g|gif|webp|svg|bmp|ico)$/i.test(extFromName)) {
      return true;
    }
    try {
      const extFromUrl = path.extname(new URL(att.downloadUrl, 'http://localhost').pathname).toLowerCase();
      return /\.(png|jpe?g|gif|webp|svg|bmp|ico)$/i.test(extFromUrl);
    } catch {
      return false;
    }
  }

  /**
   * 检测存量 pending 任务是否存在尚未本地化的远程图片或缺失的本地资产文件（裂图自愈判定）
   */
  private inspectPendingAssetState(
    filePath: string,
    item: PingCodeWorkItem
  ): { needsInlineHeal: boolean; hasAttachmentsSyncedMarker: boolean; existingContent: string } {
    let existingContent = '';
    try {
      existingContent = fs.readFileSync(filePath, 'utf-8');
    } catch {
      return { needsInlineHeal: false, hasAttachmentsSyncedMarker: false, existingContent: '' };
    }

    const hasAttachmentsSyncedMarker = /^attachments_synced:\s*"?true"?/m.test(existingContent);
    const bodyContent = existingContent.replace(/^---\r?\n[\s\S]*?\r?\n---\r?\n*/, '');

    const hasUnlocalizedMdImage = /!\[[^\]]*\]\((https?:\/\/[^)]*(?:pingcode\.com|\/files\/public\/)[^)]*)\)/i.test(bodyContent);
    const hasUnlocalizedHtmlImg = /<img\b[^>]*\bsrc=["']https?:\/\/[^"']+["']/i.test(bodyContent);

    let hasMissingLocalAsset = false;
    const localAssetRegex = /\.\.\/assets\/[^)\s"'<>]+/g;
    let match: RegExpExecArray | null;
    while ((match = localAssetRegex.exec(bodyContent)) !== null) {
      const resolvedLocal = path.resolve(path.dirname(filePath), match[0]);
      if (!fs.existsSync(resolvedLocal)) {
        hasMissingLocalAsset = true;
        break;
      }
    }

    const remoteImageUrls = this.markdownEngine.extractImageUrls(item.description);
    const hasRemoteImagesWithoutLocalRef = remoteImageUrls.length > 0 && !/\.\.\/assets\//.test(bodyContent);

    return {
      needsInlineHeal:
        hasUnlocalizedMdImage ||
        hasUnlocalizedHtmlImg ||
        hasMissingLocalAsset ||
        hasRemoteImagesWithoutLocalRef,
      hasAttachmentsSyncedMarker,
      existingContent,
    };
  }

  /**
   * 仅补打 attachments_synced 标记而不触发任务更新时间或计数变动
   */
  private markAttachmentsSyncedSilently(filePath: string, existingContent: string) {
    if (!existingContent || /^attachments_synced:/m.test(existingContent)) return;
    const fmMatch = existingContent.match(/^---\r?\n([\s\S]*?)\r?\n---/);
    if (!fmMatch) return;
    const updatedContent = existingContent.replace(
      /^---\r?\n([\s\S]*?)\r?\n---/,
      `---\n${fmMatch[1]}\nattachments_synced: "true"\n---`
    );
    try {
      fs.writeFileSync(filePath, updatedContent, 'utf-8');
    } catch {
      // 忽略静默标记失败
    }
  }

  /**
   * 协同本地化工作项的正文内嵌图片（方案一）与独立附件（方案二）
   */
  private async localizeWorkItemAssets(
    item: PingCodeWorkItem,
    cleanIdent: string,
    client?: TaskAssetClient
  ): Promise<{
    urlMap: Map<string, string>;
    localizedAttachments: LocalizedAttachment[];
    attachmentsFetchOk: boolean;
  }> {
    const urlMap = new Map<string, string>();
    const localizedAttachments: LocalizedAttachment[] = [];
    let attachmentsFetchOk = false;

    if (!this.downloadAssets || !client) {
      return { urlMap, localizedAttachments, attachmentsFetchOk };
    }

    const taskAssetDir = path.join(this.assetsDir, cleanIdent);
    const inlineIdentityKeys = new Set<string>();

    // Step 1: 方案一 —— 下载富文本 description 内嵌图片（携带工作项 public_image_token）
    if (item.description) {
      const imageUrls = this.markdownEngine.extractImageUrls(item.description);
      for (let i = 0; i < imageUrls.length; i++) {
        const rawUrl = imageUrls[i];
        this.extractAssetIdentityKeys(rawUrl).forEach(k => inlineIdentityKeys.add(k));

        let ext = '.png';
        try {
          const parsedPath = new URL(rawUrl, 'http://localhost').pathname;
          const guessedExt = path.extname(parsedPath);
          if (guessedExt && /^\.(png|jpe?g|gif|webp|svg|bmp)$/i.test(guessedExt)) {
            ext = guessedExt.toLowerCase();
          }
        } catch {}

        const localFilename = `img_${i + 1}${ext}`;
        const targetFilePath = path.join(taskAssetDir, localFilename);
        const relativeMdPath = `../assets/${cleanIdent}/${localFilename}`;

        const success = await client.downloadAsset(rawUrl, targetFilePath, {
          publicImageToken: item.public_image_token,
        });
        if (success) {
          urlMap.set(rawUrl, relativeMdPath);
        }
      }
    }

    // Step 2: 方案二 —— 拉取并下载工作项独立附件（含 302 预签名安全跳转与去重）
    let remoteAttachments: PingCodeAttachment[] = [];
    if (Array.isArray(item.attachments) && item.attachments.length > 0) {
      remoteAttachments = item.attachments;
      attachmentsFetchOk = true;
    } else if (client.getWorkItemAttachmentsResult) {
      const attRes = await client.getWorkItemAttachmentsResult(item.id);
      remoteAttachments = attRes.attachments;
      attachmentsFetchOk = attRes.ok;
    } else if (client.getWorkItemAttachments) {
      try {
        remoteAttachments = await client.getWorkItemAttachments(item.id);
        attachmentsFetchOk = true;
      } catch {
        remoteAttachments = [];
        attachmentsFetchOk = false;
      }
    }

    if (remoteAttachments.length > 0) {
      const maxBytes = this.maxAttachmentSizeMB * 1024 * 1024;
      let attSeq = 0;

      for (const att of remoteAttachments) {
        if (!att.downloadUrl) continue;

        // 去重：若该附件的 fileId 或路径已作为正文内嵌图片展示，则不在底部附件区重复渲染
        const attKeys = [
          ...this.extractAssetIdentityKeys(att.downloadUrl),
          ...this.extractAssetIdentityKeys(att.id),
        ];
        if (attKeys.some(k => inlineIdentityKeys.has(k))) {
          continue;
        }

        attSeq++;
        const isImg = this.isImageAttachment(att);
        if (typeof att.size === 'number' && att.size > maxBytes && !isImg) {
          localizedAttachments.push({
            name: att.name,
            relativePath: '',
            isImage: false,
            size: att.size,
            skippedReason: `超过 ${this.maxAttachmentSizeMB} MB 下载上限，请在 PingCode 网页端查看`,
          });
          continue;
        }

        const safeFileName = this.sanitizeAttachmentFilename(att.name, attSeq);
        const targetFilePath = path.join(taskAssetDir, safeFileName);
        const relativeMdPath = `../assets/${cleanIdent}/${safeFileName}`;

        const ok = await client.downloadAsset(att.downloadUrl, targetFilePath, {
          publicImageToken: item.public_image_token,
          expectedContentType: att.contentType,
        });
        if (ok) {
          localizedAttachments.push({
            name: att.name,
            relativePath: relativeMdPath,
            isImage: isImg,
            size: att.size,
          });
        }
      }
    }

    return { urlMap, localizedAttachments, attachmentsFetchOk };
  }

  /**
   * 将 PingCode 拉取到的任务批量同步入库（幂等保护 + 增量更新 + 富文本图片与附件离线化）
   */
  public async saveIncomingWorkItems(
    items: PingCodeWorkItem[],
    client?: TaskAssetClient
  ): Promise<{ created: number; skipped: number; updated: number }> {
    let created = 0;
    let skipped = 0;
    let updated = 0;

    const existingMap = new Map<string, LocalTask>();
    this.getAllTasks().forEach(t => {
      existingMap.set(t.identifier.toLowerCase(), t);
      existingMap.set(t.id.toLowerCase(), t);
    });

    for (const item of items) {
      const idKey = item.id.toLowerCase();
      const identKey = item.identifier.toLowerCase();
      const cleanIdent = item.identifier.replace(/\.\./g, '').replace(/[\\/:*?"<>|]/g, '_').trim();
      const existing = existingMap.get(idKey) || existingMap.get(identKey);

      // 如果本地已经在进行中、已完成或已归档，绝不覆写开发者本地改动，也不做多余附件下载
      if (existing && existing.status !== 'pending') {
        skipped++;
        continue;
      }

      if (existing) {
        const remoteUpdated = this.normalizeRemoteUpdatedAt(item.updated_at);
        const isRemoteNewer = remoteUpdated > existing.updatedAt;
        const healCheck = this.inspectPendingAssetState(existing.filePath, item);
        const canProbeAttachments = !!(
          this.downloadAssets &&
          client &&
          (client.getWorkItemAttachmentsResult || client.getWorkItemAttachments || (item.attachments && item.attachments.length > 0))
        );
        const needsLegacyAttachmentProbe = canProbeAttachments && !healCheck.hasAttachmentsSyncedMarker;

        if (!isRemoteNewer && !(this.downloadAssets && healCheck.needsInlineHeal) && !needsLegacyAttachmentProbe) {
          skipped++;
          continue;
        }

        const { urlMap, localizedAttachments, attachmentsFetchOk } = await this.localizeWorkItemAssets(item, cleanIdent, client);

        // 若仅为存量附件探测，且既无正文需要自愈、远端也未更新、实际也没有附件，则静默补标并计入 skipped
        if (!isRemoteNewer && !healCheck.needsInlineHeal && localizedAttachments.length === 0) {
          if (attachmentsFetchOk) {
            this.markAttachmentsSyncedSilently(existing.filePath, healCheck.existingContent);
          }
          skipped++;
          continue;
        }

        // 若仅为裂图自愈，但没有下载成功任何新资源，避免无意义覆写文件
        if (!isRemoteNewer && healCheck.needsInlineHeal && urlMap.size === 0 && localizedAttachments.length === 0) {
          skipped++;
          continue;
        }

        const mdContent = this.markdownEngine.generateTaskMarkdown(
          item,
          'pending',
          urlMap,
          localizedAttachments,
          { attachmentsSynced: attachmentsFetchOk }
        );
        fs.writeFileSync(existing.filePath, mdContent, 'utf-8');
        updated++;
      } else {
        // 全新任务，写入 pending 目录
        const { urlMap, localizedAttachments, attachmentsFetchOk } = await this.localizeWorkItemAssets(item, cleanIdent, client);
        const fileName = this.getFileName(item.identifier, item.title);
        const targetPath = path.join(this.dirs.pending, fileName);
        const mdContent = this.markdownEngine.generateTaskMarkdown(
          item,
          'pending',
          urlMap,
          localizedAttachments,
          { attachmentsSynced: attachmentsFetchOk }
        );
        fs.writeFileSync(targetPath, mdContent, 'utf-8');
        created++;
      }
    }

    return { created, skipped, updated };
  }


  /**
   * 流转任务状态 (移动物理目录并更新 Frontmatter)
   */
  public transitionTask(identifierOrId: string, targetStatus: TaskWorkflowStatus): LocalTask {
    const found = this.findTask(identifierOrId);
    if (!found) {
      throw new Error(`未找到标识为 ${identifierOrId} 的任务文件`);
    }

    const { task, fullPath } = found;
    if (task.status === targetStatus) {
      return task;
    }

    const targetDir = this.dirs[targetStatus];
    const fileName = path.basename(fullPath);
    const newFullPath = path.join(targetDir, fileName);

    let content = fs.readFileSync(fullPath, 'utf-8');

    // 严格在 Frontmatter 分隔区内更新 workflow_status 和 updated_at
    const nowIso = new Date().toISOString();
    const fmMatch = content.match(/^---\r?\n([\s\S]*?)\r?\n---/);
    if (fmMatch) {
      let fmBody = fmMatch[1];
      if (/workflow_status:/.test(fmBody)) {
        fmBody = fmBody.replace(/workflow_status:\s*"?[^"\r\n]+"?/, `workflow_status: "${targetStatus}"`);
      } else {
        fmBody += `\nworkflow_status: "${targetStatus}"`;
      }
      if (/updated_at:/.test(fmBody)) {
        fmBody = fmBody.replace(/updated_at:\s*"?[^"\r\n]+"?/, `updated_at: "${nowIso}"`);
      } else {
        fmBody += `\nupdated_at: "${nowIso}"`;
      }
      content = content.replace(/^---\r?\n[\s\S]*?\r?\n---/, `---\n${fmBody}\n---`);
    }

    // 写入新位置并安全删除旧文件
    fs.writeFileSync(newFullPath, content, 'utf-8');
    if (fs.existsSync(fullPath) && path.resolve(fullPath) !== path.resolve(newFullPath)) {
      try {
        fs.unlinkSync(fullPath);
      } catch (unlinkErr) {
        console.warn(`[TaskStore] 移除旧文件警告: ${(unlinkErr as Error).message}`);
      }
    }

    const updatedTask = this.parseTaskFile(newFullPath, content, targetStatus);
    if (!updatedTask) {
      throw new Error(`流转后重新解析文件异常: ${newFullPath}`);
    }
    return updatedTask;
  }

  /**
   * 解析 Markdown 文件的 Frontmatter
   */
  private parseTaskFile(filePath: string, content: string, status: TaskWorkflowStatus): LocalTask | null {
    const match = content.match(/^---\r?\n([\s\S]*?)\r?\n---/);
    const relativePath = path.relative(process.cwd(), filePath);
    const baseName = path.basename(filePath, '.md');

    let meta: Record<string, string> = {};
    if (match && match[1]) {
      const lines = match[1].split('\n');
      for (const line of lines) {
        const colonIdx = line.indexOf(':');
        if (colonIdx > 0) {
          const k = line.substring(0, colonIdx).trim();
          let v = line.substring(colonIdx + 1).trim();
          if ((v.startsWith('"') && v.endsWith('"')) || (v.startsWith("'") && v.endsWith("'"))) {
            v = v.slice(1, -1);
          }
          meta[k] = v;
        }
      }
    }

    const titleMatch = content.match(/#\s+\[?[^\]\n]+\]?\s*([^\n]+)/);
    const title = meta.title || (titleMatch ? titleMatch[1].trim() : baseName);
    const identifier = meta.identifier || baseName;

    let statBirth = Date.now();
    let statMtime = Date.now();
    try {
      const stat = fs.statSync(filePath);
      statBirth = stat.birthtimeMs || stat.mtimeMs;
      statMtime = stat.mtimeMs;
    } catch {
      // 容错处理
    }

    return {
      id: meta.id || identifier,
      identifier: identifier,
      title: title,
      type: meta.type || 'task',
      status: status,
      priority: meta.priority || '普通',
      assignee: meta.assignee || '未分配',
      projectName: meta.project_name || '默认项目',
      projectId: meta.project_id || '',
      pingcodeUrl: meta.pingcode_url || '',
      filePath: filePath,
      relativePath: relativePath,
      createdAt: statBirth,
      updatedAt: meta.updated_at ? new Date(meta.updated_at).getTime() : statMtime,
      pingcodeStateName: meta.pingcode_state || '未知',
    };
  }
}


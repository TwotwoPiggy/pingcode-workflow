import fs from 'fs';
import path from 'path';
import { DevHubConfig, LocalTask, PingCodeWorkItem, TaskWorkflowStatus } from './types.js';
import { MarkdownEngine } from './markdown-engine.js';

export class TaskStore {
  private baseDir: string;
  private markdownEngine: MarkdownEngine;
  private dirs: Record<TaskWorkflowStatus, string>;

  private assetsDir: string;

  constructor(config: DevHubConfig, markdownEngine?: MarkdownEngine) {
    this.baseDir = path.resolve(process.cwd(), config.workflow.taskDir || './.tasks');
    this.markdownEngine = markdownEngine || new MarkdownEngine();
    this.assetsDir = path.join(this.baseDir, 'assets');
    this.dirs = {
      pending: path.join(this.baseDir, 'pending'),
      in_progress: path.join(this.baseDir, 'in_progress'),
      completed: path.join(this.baseDir, 'completed'),
      archived: path.join(this.baseDir, 'archived'),
    };
    this.initDirs();
  }

  public updateBaseDir(newDir: string) {
    this.baseDir = path.resolve(process.cwd(), newDir || './.tasks');
    this.assetsDir = path.join(this.baseDir, 'assets');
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
   * 将 PingCode 拉取到的任务批量同步入库（幂等保护 + 增量更新 + 富文本图片离线化）
   */
  public async saveIncomingWorkItems(
    items: PingCodeWorkItem[],
    client?: { downloadAsset: (url: string, targetPath: string) => Promise<boolean> }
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

      // 图片附件离线本地化处理
      const urlMap = new Map<string, string>();
      if (item.description && client) {
        const imageUrls = this.markdownEngine.extractImageUrls(item.description);
        if (imageUrls.length > 0) {
          const taskAssetDir = path.join(this.assetsDir, cleanIdent);
          for (let i = 0; i < imageUrls.length; i++) {
            const rawUrl = imageUrls[i];
            let ext = '.png';
            try {
              const parsedPath = new URL(rawUrl, 'http://localhost').pathname;
              const guessedExt = path.extname(parsedPath);
              if (guessedExt && /^\.(png|jpe?g|gif|webp|svg)$/i.test(guessedExt)) {
                ext = guessedExt.toLowerCase();
              }
            } catch {}

            const localFilename = `img_${i + 1}${ext}`;
            const targetFilePath = path.join(taskAssetDir, localFilename);
            const relativeMdPath = `../assets/${cleanIdent}/${localFilename}`;

            const success = await client.downloadAsset(rawUrl, targetFilePath);
            if (success) {
              urlMap.set(rawUrl, relativeMdPath);
            }
          }
        }
      }

      const existing = existingMap.get(idKey) || existingMap.get(identKey);

      if (existing) {
        // 如果本地已经在进行中、已完成或已归档，绝不覆写开发者本地改动
        if (existing.status !== 'pending') {
          skipped++;
          continue;
        }
        // 如果本地仍是 pending 状态，且外部更新时间更新，更新元数据与内容
        const remoteUpdated = item.updated_at
          ? (typeof item.updated_at === 'string' ? new Date(item.updated_at).getTime() : item.updated_at)
          : 0;

        if (remoteUpdated > existing.updatedAt) {
          const mdContent = this.markdownEngine.generateTaskMarkdown(item, 'pending', urlMap);
          fs.writeFileSync(existing.filePath, mdContent, 'utf-8');
          updated++;
        } else {
          skipped++;
        }
      } else {
        // 全新任务，写入 pending 目录
        const fileName = this.getFileName(item.identifier, item.title);
        const targetPath = path.join(this.dirs.pending, fileName);
        const mdContent = this.markdownEngine.generateTaskMarkdown(item, 'pending', urlMap);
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


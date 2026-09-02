// PingCode DevHub 前端交互逻辑
(function () {
  const API_BASE = '/api';

  // 状态变量
  let tasks = [];
  let currentConfig = null;
  let syncStatus = null;

  // DOM 元素引用
  const countPending = document.getElementById('countPending');
  const countInProgress = document.getElementById('countInProgress');
  const countCompleted = document.getElementById('countCompleted');
  const countArchived = document.getElementById('countArchived');

  const badgePending = document.getElementById('badgePending');
  const badgeInProgress = document.getElementById('badgeInProgress');
  const badgeCompleted = document.getElementById('badgeCompleted');
  const badgeArchived = document.getElementById('badgeArchived');

  const listPending = document.getElementById('listPending');
  const listInProgress = document.getElementById('listInProgress');
  const listCompleted = document.getElementById('listCompleted');
  const listArchived = document.getElementById('listArchived');

  const pollingBadge = document.getElementById('pollingBadge');
  const pollingText = document.getElementById('pollingText');

  const btnSync = document.getElementById('btnSync');
  const btnRelease = document.getElementById('btnRelease');
  const btnSettings = document.getElementById('btnSettings');

  // 模态弹窗元素
  const modalSettings = document.getElementById('modalSettings');
  const btnCloseSettings = document.getElementById('btnCloseSettings');
  const btnSaveSettings = document.getElementById('btnSaveSettings');
  const btnTestConn = document.getElementById('btnTestConn');
  const testResultBox = document.getElementById('testResultBox');

  const modalRelease = document.getElementById('modalRelease');
  const btnCloseRelease = document.getElementById('btnCloseRelease');
  const relVersion = document.getElementById('relVersion');
  const relMarkdownContent = document.getElementById('relMarkdownContent');
  const btnRefreshReleaseDraft = document.getElementById('btnRefreshReleaseDraft');
  const btnCopyReleaseMd = document.getElementById('btnCopyReleaseMd');
  const btnConfirmRelease = document.getElementById('btnConfirmRelease');

  const toastContainer = document.getElementById('toastContainer');

  // --- 初始化与数据加载 ---
  async function init() {
    bindEvents();
    await loadTasks();
    await loadConfig();
    await loadSyncStatus();
    // 每 15 秒同步一次 UI 状态
    setInterval(loadSyncStatus, 15000);
  }

  // 加载任务列表
  async function loadTasks() {
    try {
      const res = await fetch(`${API_BASE}/tasks`);
      const data = await res.json();
      if (data.success) {
        tasks = data.tasks || [];
        renderKanban(data.grouped || {});
      }
    } catch (err) {
      showToast('加载任务列表失败: ' + err.message, 'error');
    }
  }

  // 加载系统配置
  async function loadConfig() {
    try {
      const res = await fetch(`${API_BASE}/config`);
      const data = await res.json();
      if (data.success) {
        currentConfig = data.config;
        populateSettingsForm(currentConfig);
      }
    } catch (err) {
      console.warn('加载配置失败:', err);
    }
  }

  // 加载轮询状态
  async function loadSyncStatus() {
    try {
      const res = await fetch(`${API_BASE}/sync/status`);
      const data = await res.json();
      if (data.success) {
        syncStatus = data.status;
        renderPollingStatus(syncStatus);
      }
    } catch (err) {
      console.warn('加载轮询状态失败:', err);
    }
  }

  // 渲染轮询状态徽章
  function renderPollingStatus(status) {
    if (!status) return;
    if (status.isPolling) {
      pollingBadge.style.display = 'flex';
      pollingText.textContent = `自动轮询: ${status.intervalMinutes}m`;
    } else {
      pollingBadge.style.display = 'flex';
      pollingText.textContent = `轮询已暂停`;
    }
  }

  // 渲染四态看板
  function renderKanban(grouped) {
    const pendingList = grouped.pending || [];
    const inProgressList = grouped.in_progress || [];
    const completedList = grouped.completed || [];
    const archivedList = grouped.archived || [];

    // 更新指标与 Badge
    countPending.textContent = pendingList.length;
    badgePending.textContent = pendingList.length;

    countInProgress.textContent = inProgressList.length;
    badgeInProgress.textContent = inProgressList.length;

    countCompleted.textContent = completedList.length;
    badgeCompleted.textContent = completedList.length;

    countArchived.textContent = archivedList.length;
    badgeArchived.textContent = archivedList.length;

    // 渲染各列
    renderColumn(listPending, pendingList, 'pending');
    renderColumn(listInProgress, inProgressList, 'in_progress');
    renderColumn(listCompleted, completedList, 'completed');
    renderColumn(listArchived, archivedList, 'archived');
  }

  function renderColumn(container, items, status) {
    container.innerHTML = '';
    if (items.length === 0) {
      const emptyTextMap = {
        pending: '暂无待开发任务，点击“即时同步”拉取',
        in_progress: '暂无进行中任务',
        completed: '暂无待部署任务',
        archived: '暂无已归档任务',
      };
      container.innerHTML = `<div class="empty-state">${emptyTextMap[status] || '暂无任务'}</div>`;
      return;
    }

    items.forEach(task => {
      const card = document.createElement('div');
      card.className = 'task-card';
      card.setAttribute('data-id', task.identifier);

      const typeClass = (task.type || 'task').toLowerCase();
      const typeZhMap = { bug: '缺陷 Bug', story: '需求 Story', task: '任务 Task', epic: '史诗 Epic' };
      const typeLabel = typeZhMap[typeClass] || task.type;

      // 格式化时间
      const timeStr = new Date(task.updatedAt).toLocaleDateString('zh-CN', {
        month: '2-digit',
        day: '2-digit',
        hour: '2-digit',
        minute: '2-digit'
      });

      // 动作按钮按状态定制 (支持推进与回滚)
      let flowBtnHtml = '';
      if (status === 'pending') {
        flowBtnHtml = `<button class="action-btn btn-flow" onclick="window.app.transitionTask('${task.identifier}', 'in_progress')">🚀 开始开发</button>`;
      } else if (status === 'in_progress') {
        flowBtnHtml = `
          <button class="action-btn btn-rollback" title="退回待开发" onclick="window.app.rollbackTask('${task.identifier}')">↩️ 退回待办</button>
          <button class="action-btn btn-flow" onclick="window.app.transitionTask('${task.identifier}', 'completed')">✅ 交付待部署</button>
        `;
      } else if (status === 'completed') {
        flowBtnHtml = `
          <button class="action-btn btn-rollback" title="重开并退回开发中" onclick="window.app.rollbackTask('${task.identifier}')">↩️ 退回开发</button>
          <button class="action-btn btn-flow" onclick="window.app.transitionTask('${task.identifier}', 'archived')">📦 归档</button>
        `;
      } else if (status === 'archived') {
        flowBtnHtml = `
          <button class="action-btn btn-rollback" title="从归档中恢复到待部署" onclick="window.app.rollbackTask('${task.identifier}')">↩️ 恢复待部署</button>
        `;
      }

      // 组装卡片 DOM
      card.innerHTML = `
        <div class="card-top">
          <div class="badge-group">
            <span class="tag-type ${typeClass}">${typeLabel}</span>
            <span class="tag-priority">${task.priority}</span>
          </div>
          <span class="card-identifier">${task.identifier}</span>
        </div>
        <div class="card-title">${escapeHtml(task.title)}</div>
        <div class="card-info">
          <span>📁 ${task.projectName}</span>
          <span>🕒 ${timeStr}</span>
        </div>
        <div class="card-actions">
          <button class="action-btn btn-vscode" title="在 VSCode 中高亮打开" onclick="window.app.openInVsCode('${task.identifier}')">
            🚀 VSCode
          </button>
          ${task.pingcodeUrl ? `
          <a class="action-btn" href="${task.pingcodeUrl}" target="_blank" title="跳转 PingCode Web 端">
            🌐 PingCode
          </a>` : ''}
          <button class="action-btn" title="在系统资源管理器中打开定位" onclick="window.app.openInExplorer('${task.identifier}')">
            📁 文件
          </button>
          <button class="action-btn" title="复制用于 Qoder/Copilot 的结构化 Prompt" onclick="window.app.copyTaskPrompt('${task.identifier}')">
            📋 复制 Prompt
          </button>
          ${flowBtnHtml}
        </div>
      `;
      container.appendChild(card);
    });
  }

  // --- 全局暴露的动作方法 ---
  window.app = {
    // 状态流转
    async transitionTask(identifier, targetStatus) {
      try {
        const res = await fetch(`${API_BASE}/tasks/${identifier}/transition`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ targetStatus, syncToPingCode: true }),
        });
        const data = await res.json();
        if (data.success) {
          const statusZh = {
            in_progress: '开发中',
            completed: '已交付待部署',
            archived: '已归档',
            pending: '待开发'
          }[targetStatus] || targetStatus;
          showToast(`任务 [${identifier}] 已流转为【${statusZh}】`, 'success');
          await loadTasks();
        } else {
          showToast(`流转失败: ${data.error}`, 'error');
        }
      } catch (err) {
        showToast('请求异常: ' + err.message, 'error');
      }
    },

    // 状态回滚/退回
    async rollbackTask(identifier) {
      try {
        const res = await fetch(`${API_BASE}/tasks/${identifier}/rollback`, {
          method: 'POST',
        });
        const data = await res.json();
        if (data.success) {
          const statusZh = {
            in_progress: '开发中',
            completed: '已交付待部署',
            archived: '已归档',
            pending: '待开发'
          }[data.task.status] || data.task.status;
          showToast(`已成功将 [${identifier}] 退回至【${statusZh}】`, 'info');
          await loadTasks();
        } else {
          showToast(`回滚失败: ${data.error}`, 'error');
        }
      } catch (err) {
        showToast('回滚请求异常: ' + err.message, 'error');
      }
    },

    // 在 VSCode 中打开
    async openInVsCode(identifier) {
      try {
        const res = await fetch(`${API_BASE}/tasks/${identifier}/open-vscode`, { method: 'POST' });
        const data = await res.json();
        if (data.success) {
          showToast(`正在 VSCode 中打开 ${identifier}...`, 'info');
          if (data.vscodeUri) {
            window.location.href = data.vscodeUri;
          }
        } else {
          showToast(`打开失败: ${data.error}`, 'error');
        }
      } catch (err) {
        showToast('唤起 VSCode 异常: ' + err.message, 'error');
      }
    },

    // 在 Windows 资源管理器中打开
    async openInExplorer(identifier) {
      try {
        const res = await fetch(`${API_BASE}/tasks/${identifier}/open-dir`, { method: 'POST' });
        const data = await res.json();
        if (data.success) {
          showToast(`已在系统资源管理器中定位 ${identifier}`, 'info');
        } else {
          showToast(`打开文件目录失败: ${data.error}`, 'error');
        }
      } catch (err) {
        showToast('打开目录异常: ' + err.message, 'error');
      }
    },

    // 复制 AI Prompt
    async copyTaskPrompt(identifier) {
      try {
        const res = await fetch(`${API_BASE}/tasks/${identifier}/prompt`);
        const data = await res.json();
        if (data.success && data.prompt) {
          await navigator.clipboard.writeText(data.prompt);
          showToast(`已复制 [${identifier}] 的 AI 提示词，可直接粘贴给 Qoder / Copilot！`, 'success');
        } else {
          showToast(`获取提示词失败: ${data.error}`, 'error');
        }
      } catch (err) {
        showToast('复制异常: ' + err.message, 'error');
      }
    }
  };

  // --- 事件绑定 ---
  function bindEvents() {
    // 即时同步按钮
    btnSync.addEventListener('click', async () => {
      btnSync.disabled = true;
      btnSync.innerHTML = '<span class="icon">⏳</span><span>同步中...</span>';
      try {
        const res = await fetch(`${API_BASE}/tasks/sync`, { method: 'POST' });
        const data = await res.json();
        if (data.success) {
          const r = data.result;
          if (r.success) {
            showToast(`同步完成！拉取 ${r.totalFetched} 项，新建本地待办 ${r.created} 项`, 'success');
            await loadTasks();
          } else {
            showToast(`同步提示: ${r.error || '未知错误'}`, 'error');
          }
        }
      } catch (err) {
        showToast('同步网络异常: ' + err.message, 'error');
      } finally {
        btnSync.disabled = false;
        btnSync.innerHTML = '<span class="icon">🔄</span><span>即时同步</span>';
      }
    });

    // 打开设置弹窗
    btnSettings.addEventListener('click', () => {
      testResultBox.style.display = 'none';
      modalSettings.classList.add('active');
    });
    btnCloseSettings.addEventListener('click', () => {
      modalSettings.classList.remove('active');
    });

    // 打开发版弹窗
    btnRelease.addEventListener('click', async () => {
      await loadReleaseDraft();
      modalRelease.classList.add('active');
    });
    btnCloseRelease.addEventListener('click', () => {
      modalRelease.classList.remove('active');
    });
    btnRefreshReleaseDraft.addEventListener('click', loadReleaseDraft);

    // 复制 Release Markdown
    btnCopyReleaseMd.addEventListener('click', async () => {
      const content = relMarkdownContent.value;
      if (content) {
        await navigator.clipboard.writeText(content);
        showToast('Release Notes 已复制到剪贴板！', 'success');
      }
    });

    // 确认发版并归档
    btnConfirmRelease.addEventListener('click', async () => {
      const version = relVersion.value.trim() || 'v1.0.0';
      btnConfirmRelease.disabled = true;
      try {
        const res = await fetch(`${API_BASE}/release/publish`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ version, saveToFile: true }),
        });
        const data = await res.json();
        if (data.success) {
          showToast(`发版成功！已生成 releases/RELEASE-${version}.md 并归档 ${data.archiveResult.archivedCount} 项任务`, 'success');
          modalRelease.classList.remove('active');
          await loadTasks();
        } else {
          showToast('发版失败: ' + data.error, 'error');
        }
      } catch (err) {
        showToast('发版异常: ' + err.message, 'error');
      } finally {
        btnConfirmRelease.disabled = false;
      }
    });

    // 保存设置
    btnSaveSettings.addEventListener('click', async () => {
      const payload = getSettingsPayload();
      try {
        const res = await fetch(`${API_BASE}/config`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(payload),
        });
        const data = await res.json();
        if (data.success) {
          showToast('配置已成功保存并热更新！', 'success');
          modalSettings.classList.remove('active');
          await loadConfig();
          await loadSyncStatus();
        } else {
          showToast('保存配置失败: ' + data.error, 'error');
        }
      } catch (err) {
        showToast('保存配置异常: ' + err.message, 'error');
      }
    });

    // 测试连接
    btnTestConn.addEventListener('click', async () => {
      btnTestConn.disabled = true;
      btnTestConn.textContent = '测试中...';
      testResultBox.style.display = 'none';

      try {
        // 先临时保存表单配置以便测试
        const payload = getSettingsPayload();
        await fetch(`${API_BASE}/config`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(payload),
        });

        const res = await fetch(`${API_BASE}/config/test`, { method: 'POST' });
        const data = await res.json();

        testResultBox.style.display = 'block';
        if (data.success) {
          testResultBox.className = 'test-result success';
          testResultBox.textContent = `✅ ${data.message}`;
        } else {
          testResultBox.className = 'test-result error';
          testResultBox.textContent = `❌ ${data.message}`;
        }
      } catch (err) {
        testResultBox.style.display = 'block';
        testResultBox.className = 'test-result error';
        testResultBox.textContent = `❌ 测试异常: ${err.message}`;
      } finally {
        btnTestConn.disabled = false;
        btnTestConn.textContent = '测试连接';
      }
    });
  }

  // 加载 Release Notes 草案
  async function loadReleaseDraft() {
    const version = relVersion.value.trim() || 'v1.0.0';
    try {
      const res = await fetch(`${API_BASE}/release/draft?version=${encodeURIComponent(version)}`);
      const data = await res.json();
      if (data.success) {
        relMarkdownContent.value = data.draft.markdownContent;
      }
    } catch (err) {
      relMarkdownContent.value = '加载草案失败: ' + err.message;
    }
  }

  // 填充设置表单
  function populateSettingsForm(config) {
    if (!config) return;
    document.getElementById('cfgBaseUrl').value = config.api?.baseUrl || 'https://open.pingcode.com';
    document.getElementById('cfgClientId').value = config.api?.clientId || '';
    document.getElementById('cfgClientSecret').value = config.api?.clientSecret || '';
    document.getElementById('cfgFetchStatuses').value = (config.filter?.fetchStatuses || []).join(', ');
    document.getElementById('cfgCompletedStatus').value = config.workflow?.completedTargetStatus || '待部署';
    document.getElementById('cfgPollInterval').value = config.pollIntervalMinutes ?? 10;
    document.getElementById('cfgAutoTransition').checked = !!config.workflow?.autoStatusTransition;
    document.getElementById('cfgMockMode').checked = !!config.mockMode;
  }

  // 获取设置表单 Payload
  function getSettingsPayload() {
    const fetchStatusesRaw = document.getElementById('cfgFetchStatuses').value;
    const fetchStatuses = fetchStatusesRaw.split(/[,，]/).map(s => s.trim()).filter(Boolean);

    return {
      api: {
        baseUrl: document.getElementById('cfgBaseUrl').value.trim(),
        clientId: document.getElementById('cfgClientId').value.trim(),
        clientSecret: document.getElementById('cfgClientSecret').value.trim(),
      },
      filter: {
        fetchStatuses: fetchStatuses.length > 0 ? fetchStatuses : ['未开始', '待办', '进行中'],
      },
      workflow: {
        completedTargetStatus: document.getElementById('cfgCompletedStatus').value.trim() || '待部署',
        autoStatusTransition: document.getElementById('cfgAutoTransition').checked,
      },
      pollIntervalMinutes: parseInt(document.getElementById('cfgPollInterval').value, 10) || 0,
      mockMode: document.getElementById('cfgMockMode').checked,
    };
  }

  // Toast 提示
  function showToast(msg, type = 'info') {
    const toast = document.createElement('div');
    toast.className = `toast ${type}`;
    const iconMap = { success: '✅', error: '❌', info: 'ℹ️' };
    toast.innerHTML = `<span>${iconMap[type] || 'ℹ️'}</span><span>${escapeHtml(msg)}</span>`;
    toastContainer.appendChild(toast);

    setTimeout(() => {
      toast.style.opacity = '0';
      toast.style.transition = 'opacity 0.3s ease';
      setTimeout(() => toast.remove(), 300);
    }, 3500);
  }

  function escapeHtml(str) {
    if (!str) return '';
    return str.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
  }

  // 启动初始化
  document.addEventListener('DOMContentLoaded', init);
})();

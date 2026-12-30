#!/usr/bin/env node
'use strict';

/**
 * Release Radar - GitHub Release 监控面板
 * 零依赖 Node.js 服务：定时轮询 GitHub Releases API、状态持久化、Webhook 推送
 */

const http = require('http');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const ROOT = __dirname;
const DATA_DIR = path.join(ROOT, 'data');
const PUBLIC_DIR = path.join(ROOT, 'public');
const CONFIG_FILE = path.join(DATA_DIR, 'config.json');
const STATE_FILE = path.join(DATA_DIR, 'state.json');
const PORT = Number(process.env.PORT || 3377);
const HOST = process.env.HOST || '127.0.0.1';

const DEFAULT_REPOS = [
  { owner: 'microsoft', repo: 'vscode', group: '开发工具' },
  { owner: 'nodejs', repo: 'node', group: '运行时' },
  { owner: 'docker', repo: 'compose', group: '容器与运维' },
  { owner: 'homebrew', repo: 'brew', group: '包管理' },
  { owner: 'tailwindlabs', repo: 'tailwindcss', group: '前端框架' },
  { owner: 'vitejs', repo: 'vite', group: '前端框架' }
];

const DEFAULT_CONFIG = {
  settings: {
    intervalMinutes: 15,
    githubToken: '',
    webhookUrl: '',
    checkOnStart: true,
    desktopNotify: true,
    lang: 'zh',
    view: 'list'
  },
  repos: []
};

const DEFAULT_STATE = {
  repos: {},
  history: [],
  lastCheckAt: 0,
  nextCheckAt: 0,
  rateLimit: { remaining: null, limit: null, reset: null }
};

let config = loadJson(CONFIG_FILE, DEFAULT_CONFIG);
let state = loadJson(STATE_FILE, DEFAULT_STATE);
let checkTimer = null;
let checking = false;
let saveTimer = null;
let initDone = false;

function loadJson(file, fallback) {
  try {
    if (!fs.existsSync(file)) return JSON.parse(JSON.stringify(fallback));
    const raw = JSON.parse(fs.readFileSync(file, 'utf8'));
    return deepMerge(JSON.parse(JSON.stringify(fallback)), raw);
  } catch (err) {
    console.error('[loadJson]', file, err.message);
    return JSON.parse(JSON.stringify(fallback));
  }
}

function deepMerge(base, extra) {
  for (const key of Object.keys(extra || {})) {
    const val = extra[key];
    if (val && typeof val === 'object' && !Array.isArray(val) && base[key] && typeof base[key] === 'object' && !Array.isArray(base[key])) {
      deepMerge(base[key], val);
    } else if (val !== undefined) {
      base[key] = val;
    }
  }
  return base;
}

function runtimeIds() {
  return {
    uid: typeof process.getuid === 'function' ? process.getuid() : '?',
    gid: typeof process.getgid === 'function' ? process.getgid() : '?'
  };
}

function saveAll() {
  try {
    fs.mkdirSync(DATA_DIR, { recursive: true });
    const tmp1 = CONFIG_FILE + '.tmp';
    const tmp2 = STATE_FILE + '.tmp';
    fs.writeFileSync(tmp1, JSON.stringify(config, null, 2));
    fs.writeFileSync(tmp2, JSON.stringify(state, null, 2));
    fs.renameSync(tmp1, CONFIG_FILE);
    fs.renameSync(tmp2, STATE_FILE);
  } catch (err) {
    const { uid, gid } = runtimeIds();
    console.error(`[saveAll] 写入失败 uid=${uid} gid=${gid} path=${DATA_DIR}: ${err.message}`);
    console.error('[saveAll] 修复：宿主机执行 chown -R <PUID>:<PGID> app/data，再 docker compose up -d --force-recreate');
  }
}

function assertDataDirWritable() {
  const probe = path.join(DATA_DIR, '.write-probe');
  try {
    fs.mkdirSync(DATA_DIR, { recursive: true });
    fs.writeFileSync(probe, 'ok');
    fs.unlinkSync(probe);
    return true;
  } catch (err) {
    const { uid, gid } = runtimeIds();
    let owner = '目录不存在或不可读';
    try {
      const st = fs.statSync(DATA_DIR);
      owner = `属主 uid=${st.uid} gid=${st.gid} 权限=${(st.mode & 0o777).toString(8)}`;
    } catch (_) {}
    console.error('\n[启动中止] 数据目录不可写：' + DATA_DIR);
    console.error(`  容器进程 uid=${uid} gid=${gid}；${owner}；${err.message}`);
    console.error('  原因：宿主机挂载的 app/data 属主与 .env 中 PUID/PGID 不一致（或 SELinux 拦截）');
    console.error('  修复（在服务器部署目录执行）：');
    console.error('    _u=$(grep "^PUID=" .env | cut -d= -f2); _g=$(grep "^PGID=" .env | cut -d= -f2)');
    console.error('    chown -R "$_u:$_g" app/data');
    console.error('    docker compose up -d --force-recreate');
    console.error('  若仍失败（CentOS/Rocky SELinux）：compose 的 volumes 行尾加 :Z 后同上重建\n');
    return false;
  }
}

function scheduleSave() {
  clearTimeout(saveTimer);
  saveTimer = setTimeout(saveAll, 200);
}

function makeId() {
  return crypto.randomBytes(6).toString('hex');
}

function sanitizeRepoInput(input) {
  if (!input || typeof input !== 'string') return null;
  let s = input.trim();
  // 支持完整 GitHub URL / SSH / owner/repo
  s = s.replace(/^https?:\/\/(www\.)?github\.com\//i, '');
  s = s.replace(/^git@github\.com:/i, '');
  s = s.replace(/\.git$/i, '');
  s = s.replace(/^\/+|\/+$/g, '');
  const parts = s.split('/').filter(Boolean);
  if (parts.length < 2) return null;
  const owner = parts[0];
  const repo = parts[1].replace(/\.git$/i, '');
  const valid = /^[a-zA-Z0-9_.-]+$/;
  if (!valid.test(owner) || !valid.test(repo)) return null;
  return { owner, repo };
}

function pickLatest(releases, includePrerelease) {
  const list = (Array.isArray(releases) ? releases : []).filter(r => !r.draft && (includePrerelease || !r.prerelease));
  if (!list.length) return null;
  list.sort((a, b) => new Date(b.published_at || b.created_at || 0) - new Date(a.published_at || a.created_at || 0));
  return list[0];
}

function summarizeRelease(r) {
  if (!r) return null;
  return {
    id: r.id,
    tag_name: r.tag_name,
    name: r.name || r.tag_name,
    body: (r.body || '').slice(0, 12000),
    html_url: r.html_url,
    published_at: r.published_at || r.created_at,
    created_at: r.created_at,
    prerelease: !!r.prerelease,
    author: r.author ? { login: r.author.login, avatar_url: r.author.avatar_url } : null,
    assets: (r.assets || []).map(a => ({
      name: a.name,
      size: a.size,
      download_count: a.download_count,
      browser_download_url: a.browser_download_url,
      content_type: a.content_type
    })),
    tarball_url: r.tarball_url,
    zipball_url: r.zipball_url
  };
}

async function githubFetch(url) {
  const headers = {
    'Accept': 'application/vnd.github+json',
    'User-Agent': 'ReleaseRadar/1.0',
    'X-GitHub-Api-Version': '2022-11-28'
  };
  if (config.settings.githubToken) {
    headers.Authorization = 'Bearer ' + config.settings.githubToken.trim();
  }
  const res = await fetch(url, { headers, signal: AbortSignal.timeout(15000) });
  const remaining = res.headers.get('x-ratelimit-remaining');
  const limit = res.headers.get('x-ratelimit-limit');
  const reset = res.headers.get('x-ratelimit-reset');
  state.rateLimit = {
    remaining: remaining === null ? null : Number(remaining),
    limit: limit === null ? null : Number(limit),
    reset: reset === null ? null : Number(reset) * 1000
  };
  if (!res.ok) {
    let detail = 'HTTP ' + res.status;
    try {
      const j = await res.json();
      if (j && j.message) detail = j.message;
    } catch (_) {}
    const err = new Error(detail);
    err.status = res.status;
    err.rateLimited = res.status === 403 && state.rateLimit.remaining === 0;
    throw err;
  }
  return res.json();
}

async function fetchRepoMeta(owner, repo) {
  try {
    const j = await githubFetch(`https://api.github.com/repos/${owner}/${repo}`);
    return {
      description: j.description || '',
      language: j.language || '',
      stars: j.stargazers_count || 0,
      homepage: j.homepage || '',
      license: j.license ? j.license.spdx_id : '',
      archived: !!j.archived
    };
  } catch (_) {
    return null;
  }
}

async function checkOneRepo(repo, opts = {}) {
  const rs = state.repos[repo.id] || (state.repos[repo.id] = {
    baseline: '', latest: null, unread: false, unreadVersions: [], error: '', lastCheckedAt: 0, lastNewAt: 0
  });
  try {
    const releases = await githubFetch(`https://api.github.com/repos/${repo.owner}/${repo.repo}/releases?per_page=20`);
    const latest = summarizeRelease(pickLatest(releases, repo.includePrerelease !== false));
    const tag = latest ? latest.tag_name : '';
    let newFound = null;

    const prevTag = rs.baseline || '';
    const prevPublished = rs.latest ? new Date(rs.latest.published_at || 0).getTime() : 0;
    const curPublished = latest ? new Date(latest.published_at || 0).getTime() : 0;

    if (tag && prevTag && tag !== prevTag && tag !== repo.ignoreVersion) {
      const newer = curPublished >= prevPublished || !prevPublished;
      if (newer) newFound = latest;
    }

    if (newFound) {
      const evt = {
        id: makeId(),
        repoId: repo.id,
        owner: repo.owner,
        repo: repo.repo,
        tag: newFound.tag_name,
        name: newFound.name,
        htmlUrl: newFound.html_url,
        publishedAt: newFound.published_at,
        foundAt: Date.now(),
        prerelease: newFound.prerelease,
        read: false
      };
      state.history.unshift(evt);
      if (state.history.length > 300) state.history.length = 300;
      rs.unread = true;
      rs.unreadVersions = [newFound.tag_name];
      rs.lastNewAt = evt.foundAt;
      if (!opts.silentNotify) {
        sendWebhook(evt);
      }
    }

    if (!repo.meta) {
      repo.meta = await fetchRepoMeta(repo.owner, repo.repo);
      if (repo.meta) scheduleSave();
    }

    rs.baseline = tag;
    rs.latest = latest;
    rs.error = '';
    rs.lastCheckedAt = Date.now();
    return { ok: true, newFound: !!newFound };
  } catch (err) {
    // 限流时若已有缓存数据，保留干净的卡片展示，仅通过全局提示告知
    rs.error = (err.rateLimited && rs.latest) ? '' : (err.rateLimited ? 'GitHub API 限流，请配置 Token 或稍后重试' : (err.message || '检查失败'));
    rs.lastCheckedAt = Date.now();
    if (err.rateLimited) state.rateLimitedUntil = state.rateLimit.reset || (Date.now() + 60 * 60 * 1000);
    return { ok: false, error: rs.error, rateLimited: !!err.rateLimited };
  }
}

async function runCheck(opts = {}) {
  if (checking) return { skipped: true, reason: '正在检查中' };
  checking = true;
  let rateLimited = false;
  let checked = 0, updated = 0, failed = 0;
  try {
    const list = opts.repoId ? config.repos.filter(r => r.id === opts.repoId) : config.repos;
    const queue = list.slice();
    const workers = Array.from({ length: Math.min(4, Math.max(1, queue.length)) }, async () => {
      while (queue.length) {
        if (rateLimited) break;
        const repo = queue.shift();
        const res = await checkOneRepo(repo, opts);
        checked++;
        if (res.rateLimited) rateLimited = true;
        if (!res.ok) failed++;
        if (res.newFound) updated++;
      }
    });
    await Promise.all(workers);
    state.lastCheckAt = Date.now();
    if (!rateLimited) state.rateLimitedUntil = 0;
    scheduleSave();
    return { checked, updated, failed, rateLimited };
  } finally {
    checking = false;
    scheduleNext();
  }
}

function scheduleNext() {
  clearTimeout(checkTimer);
  const mins = Math.min(1440, Math.max(1, Number(config.settings.intervalMinutes) || 15));
  let delay = mins * 60 * 1000;
  // 匿名限额不足时自动推迟到额度重置后，避免持续触发 403
  const rl = state.rateLimit;
  if (rl && rl.remaining !== null && rl.reset && rl.remaining < Math.max(1, config.repos.length)) {
    const wait = rl.reset - Date.now();
    if (wait > 0) delay = wait + 5000;
  }
  state.nextCheckAt = Date.now() + delay;
  checkTimer = setTimeout(() => runCheck(), delay);
  if (checkTimer.unref) checkTimer.unref();
}

function makeTestEvent() {
  const first = config.repos[0] || { owner: 'microsoft', repo: 'vscode' };
  return {
    id: makeId(),
    repoId: first.id || '',
    owner: first.owner,
    repo: first.repo,
    tag: 'v1.0.0-test',
    name: 'Webhook 连通性测试',
    htmlUrl: `https://github.com/${first.owner}/${first.repo}/releases`,
    publishedAt: new Date().toISOString(),
    foundAt: Date.now(),
    prerelease: false,
    read: false
  };
}

async function sendWebhook(evt) {
  const url = (config.settings.webhookUrl || '').trim();
  if (!url) return { ok: false, error: 'WEBHOOK_URL_EMPTY' };
  const title = `${evt.owner}/${evt.repo} 发布了新版本 ${evt.tag}`;
  const text = `${title}\n${evt.name || ''}\n${evt.htmlUrl}`;
  let payload;
  if (/qyapi\.weixin\.qq\.com/.test(url)) {
    payload = {
      msgtype: 'markdown',
      markdown: {
        content: `### 🚀 GitHub 版本更新\n> **${evt.owner}/${evt.repo}**\n\n版本：\`${evt.tag}\`\n标题：${evt.name || '-'}\n[查看 Release](${evt.htmlUrl})`
      }
    };
  } else if (/oapi\.dingtalk\.com/.test(url)) {
    payload = { msgtype: 'markdown', markdown: { title, text: `### 🚀 GitHub 版本更新\n- 项目：${evt.owner}/${evt.repo}\n- 版本：${evt.tag}\n- 标题：${evt.name || '-'}\n- [查看 Release](${evt.htmlUrl})` } };
  } else if (/hooks\.slack\.com/.test(url)) {
    payload = { text: `${title}\n${evt.htmlUrl}` };
  } else if (/bark/i.test(url) || /[?&]type=bark/i.test(url)) {
    // Bark：body 为正文，url 为点击通知后的跳转地址
    payload = {
      title,
      body: `${evt.owner}/${evt.repo} ${evt.tag}\n${evt.name || ''}`,
      url: evt.htmlUrl,
      group: 'Release Radar',
      sound: 'default'
    };
  } else {
    payload = { title, text, event: evt };
  }
  try {
    const res = await fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
      signal: AbortSignal.timeout(8000)
    });
    const raw = await res.text().catch(() => '');
    let bizError = res.ok ? '' : `HTTP ${res.status}`;
    if (!bizError && raw) {
      try {
        const j = JSON.parse(raw);
        if (j && ((j.code !== undefined && Number(j.code) !== 200) || (j.errcode !== undefined && Number(j.errcode) !== 0))) {
          bizError = j.message || j.errmsg || `code=${j.code !== undefined ? j.code : j.errcode}`;
        }
      } catch (_) {}
    }
    if (bizError) {
      console.error('[webhook] 推送失败:', bizError);
      return { ok: false, error: bizError };
    }
    return { ok: true };
  } catch (err) {
    console.error('[webhook]', err.message);
    return { ok: false, error: err.message };
  }
}

function buildState() {
  const repos = config.repos.map(r => {
    const rs = state.repos[r.id] || {};
    const latest = rs.latest || null;
    return {
      id: r.id,
      owner: r.owner,
      repo: r.repo,
      fullName: `${r.owner}/${r.repo}`,
      group: r.group || '未分组',
      includePrerelease: r.includePrerelease !== false,
      ignoreVersion: r.ignoreVersion || '',
      addedAt: r.addedAt || 0,
      meta: r.meta || null,
      latest,
      baseline: rs.baseline || '',
      unread: !!rs.unread,
      unreadVersions: rs.unreadVersions || [],
      error: rs.error || '',
      lastCheckedAt: rs.lastCheckedAt || 0,
      lastNewAt: rs.lastNewAt || 0
    };
  });
  const unreadCount = repos.filter(r => r.unread).length;
  const errorCount = repos.filter(r => r.error).length;
  const weekAgo = Date.now() - 7 * 24 * 3600 * 1000;
  const weekReleases = state.history.filter(h => h.foundAt >= weekAgo).length;
  return {
    repos,
    history: state.history.slice(0, 100),
    stats: {
      total: repos.length,
      unread: unreadCount,
      errors: errorCount,
      weekReleases
    },
    settings: {
      intervalMinutes: config.settings.intervalMinutes,
      webhookUrl: config.settings.webhookUrl,
      checkOnStart: config.settings.checkOnStart,
      desktopNotify: config.settings.desktopNotify,
      lang: config.settings.lang === 'en' ? 'en' : 'zh',
      view: config.settings.view === 'grid' ? 'grid' : 'list',
      hasToken: !!config.settings.githubToken
    },
    lastCheckAt: state.lastCheckAt,
    nextCheckAt: state.nextCheckAt,
    rateLimit: state.rateLimit,
    rateLimitedUntil: state.rateLimitedUntil || 0,
    checking
  };
}

function sendJson(res, code, data) {
  const body = JSON.stringify(data);
  res.writeHead(code, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
  res.end(body);
}

function readBody(req) {
  return new Promise((resolve, reject) => {
    let raw = '';
    req.on('data', chunk => {
      raw += chunk;
      if (raw.length > 2 * 1024 * 1024) reject(new Error('请求体过大'));
    });
    req.on('end', () => {
      try {
        resolve(raw ? JSON.parse(raw) : {});
      } catch (_) {
        reject(new Error('JSON 格式错误'));
      }
    });
    req.on('error', reject);
  });
}

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.ico': 'image/x-icon'
};

function serveStatic(req, res, pathname) {
  let rel = pathname === '/' ? 'index.html' : pathname.replace(/^\/+/, '');
  const full = path.resolve(PUBLIC_DIR, rel);
  if (!full.startsWith(PUBLIC_DIR + path.sep)) {
    res.writeHead(403); res.end('Forbidden'); return;
  }
  fs.readFile(full, (err, buf) => {
    if (err) {
      res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
      res.end('Not Found');
      return;
    }
    res.writeHead(200, {
      'Content-Type': MIME[path.extname(full).toLowerCase()] || 'application/octet-stream',
      'Cache-Control': 'no-cache'
    });
    res.end(buf);
  });
}

async function handleApi(req, res, url) {
  const p = url.pathname;
  const method = req.method;

  if (method === 'GET' && p === '/api/state') {
    return sendJson(res, 200, buildState());
  }

  if (method === 'GET' && p === '/api/health') {
    return sendJson(res, 200, { ok: true, time: Date.now(), checking });
  }

  if (method === 'POST' && p === '/api/repos') {
    const body = await readBody(req);
    const inputs = Array.isArray(body.items) ? body.items : (body.input ? String(body.input).split(/[\n,;]+/) : []);
    const group = (body.group || '未分组').trim() || '未分组';
    const includePrerelease = body.includePrerelease !== false;
    const results = [];
    for (const raw of inputs) {
      const parsed = sanitizeRepoInput(raw);
      if (!parsed) {
        results.push({ input: raw, ok: false, error: '格式无效，请输入 owner/repo 或 GitHub 链接' });
        continue;
      }
      const exists = config.repos.find(r => r.owner.toLowerCase() === parsed.owner.toLowerCase() && r.repo.toLowerCase() === parsed.repo.toLowerCase());
      if (exists) {
        results.push({ input: raw, ok: false, error: '已在监控列表中', id: exists.id });
        continue;
      }
      const entry = {
        id: makeId(),
        owner: parsed.owner,
        repo: parsed.repo,
        group,
        includePrerelease,
        ignoreVersion: '',
        addedAt: Date.now(),
        meta: null
      };
      config.repos.push(entry);
      // 首次加入：先静默探测一次建立基线，不产生误报
      const res1 = await checkOneRepo(entry, { silentNotify: true });
      if (!res1.ok) {
        // 即使失败也拿仓库基础信息，方便卡片展示
        entry.meta = await fetchRepoMeta(parsed.owner, parsed.repo);
      }
      results.push({ input: raw, ok: true, id: entry.id, fullName: `${parsed.owner}/${parsed.repo}`, error: res1.error || '' });
    }
    saveAll();
    return sendJson(res, 200, { results, state: buildState() });
  }

  const repoMatch = p.match(/^\/api\/repos\/([a-zA-Z0-9]+)$/);
  if (repoMatch) {
    const id = repoMatch[1];
    const idx = config.repos.findIndex(r => r.id === id);
    if (idx < 0) return sendJson(res, 404, { error: '未找到该仓库' });
    if (method === 'DELETE') {
      config.repos.splice(idx, 1);
      delete state.repos[id];
      state.history = state.history.filter(h => h.repoId !== id);
      saveAll();
      return sendJson(res, 200, { ok: true, state: buildState() });
    }
    if (method === 'PATCH') {
      const body = await readBody(req);
      const r = config.repos[idx];
      if (body.group !== undefined) r.group = String(body.group).trim() || '未分组';
      if (body.includePrerelease !== undefined) r.includePrerelease = !!body.includePrerelease;
      if (body.ignoreVersion !== undefined) r.ignoreVersion = String(body.ignoreVersion).trim();
      if (body.ignoreVersion && state.repos[id] && state.repos[id].baseline === body.ignoreVersion) {
        state.repos[id].unread = false;
        state.repos[id].unreadVersions = [];
      }
      saveAll();
      return sendJson(res, 200, { ok: true, state: buildState() });
    }
  }

  if (method === 'POST' && p === '/api/check') {
    const body = await readBody(req);
    const result = await runCheck({ repoId: body.id });
    return sendJson(res, 200, { result, state: buildState() });
  }

  if (method === 'POST' && p === '/api/read') {
    const body = await readBody(req);
    if (body.all) {
      Object.values(state.repos).forEach(rs => { rs.unread = false; rs.unreadVersions = []; });
      state.history.forEach(h => { h.read = true; });
    } else if (body.id) {
      const rs = state.repos[body.id];
      if (rs) {
        rs.unread = false;
        rs.unreadVersions = [];
        state.history.forEach(h => { if (h.repoId === body.id) h.read = true; });
      }
    }
    saveAll();
    return sendJson(res, 200, { ok: true, state: buildState() });
  }

  if (method === 'PATCH' && p === '/api/settings') {
    const body = await readBody(req);
    const s = config.settings;
    if (body.intervalMinutes !== undefined) s.intervalMinutes = Math.min(1440, Math.max(1, Number(body.intervalMinutes) || 15));
    if (body.githubToken !== undefined) s.githubToken = String(body.githubToken).trim();
    if (body.webhookUrl !== undefined) s.webhookUrl = String(body.webhookUrl).trim();
    if (body.checkOnStart !== undefined) s.checkOnStart = !!body.checkOnStart;
    if (body.desktopNotify !== undefined) s.desktopNotify = !!body.desktopNotify;
    if (body.lang !== undefined) s.lang = body.lang === 'en' ? 'en' : 'zh';
    if (body.view !== undefined) s.view = body.view === 'grid' ? 'grid' : 'list';
    scheduleNext();
    saveAll();
    return sendJson(res, 200, { ok: true, state: buildState() });
  }

  if (method === 'POST' && p === '/api/webhook/test') {
    if (!(config.settings.webhookUrl || '').trim()) {
      return sendJson(res, 400, { ok: false, error: '请先填写 WEBHOOK 地址并保存' });
    }
    const result = await sendWebhook(makeTestEvent());
    return sendJson(res, result.ok ? 200 : 502, result);
  }

  if (method === 'GET' && p === '/api/export') {
    const safe = JSON.parse(JSON.stringify(config));
    safe.settings.githubToken = '';
    safe.settings.webhookUrl = '';
    return sendJson(res, 200, safe);
  }

  return sendJson(res, 404, { error: '未知接口' });
}

const server = http.createServer(async (req, res) => {
  try {
    const url = new URL(req.url, `http://${req.headers.host || 'localhost'}`);
    if (url.pathname.startsWith('/api/')) {
      await handleApi(req, res, url);
    } else {
      serveStatic(req, res, url.pathname);
    }
  } catch (err) {
    console.error('[server]', err);
    if (!res.headersSent) sendJson(res, 500, { error: err.message || '服务器内部错误' });
  }
});

async function init() {
  if (!assertDataDirWritable()) process.exit(1);
  if (!fs.existsSync(CONFIG_FILE)) {
    config.repos = DEFAULT_REPOS.map(r => ({
      id: makeId(), ...r, includePrerelease: false, ignoreVersion: '', addedAt: Date.now(), meta: null
    }));
    saveAll();
  }
  initDone = true;
  scheduleNext();
  if (config.settings.checkOnStart) {
    setTimeout(() => runCheck(), 300);
  }
  server.listen(PORT, HOST, () => {
    console.log(`\n  Release Radar 已启动`);
    console.log(`  ▶ http://${HOST}:${PORT}\n`);
  });
}

process.on('SIGINT', () => { saveAll(); process.exit(0); });
process.on('SIGTERM', () => { saveAll(); process.exit(0); });

init();

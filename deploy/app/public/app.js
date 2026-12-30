'use strict';

const $ = id => document.getElementById(id);
let appState = null;
let ui = {
  search: '', group: '__ALL__', status: 'all', sort: 'recent', view: 'list',
  lang: 'zh', noticeDismissed: false, detailRepoId: null
};
let langBeforeSettings = null;
let viewSaving = false;
let knownUnreadKeys = new Set();
let notifyInitialized = false;
let pollTimer = null;

const ICONS = {
  star: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><polygon points="12 2 15.1 8.3 22 9.3 17 14.2 18.2 21 12 17.8 5.8 21 7 14.2 2 9.3 8.9 8.3 12 2"/></svg>',
  download: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4"/><path d="M7 10l5 5 5-5"/><path d="M12 15V3"/></svg>',
  pkg: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M21 16V8a2 2 0 0 0-1-1.73l-7-4a2 2 0 0 0-2 0l-7 4A2 2 0 0 0 3 8v8a2 2 0 0 0 1 1.73l7 4a2 2 0 0 0 2 0l7-4A2 2 0 0 0 21 16z"/><path d="M3.3 7 12 12l8.7-5M12 22V12"/></svg>',
  external: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M18 13v6a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h6"/><path d="M15 3h6v6M10 14 21 3"/></svg>'
};

function esc(s) {
  return String(s == null ? '' : s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}

function relTime(ts) {
  if (!ts) return '--';
  const diff = Date.now() - new Date(ts).getTime();
  if (diff < 0) return t('just_now');
  const m = Math.floor(diff / 60000);
  if (m < 1) return t('just_now');
  if (m < 60) return t('min_ago', { n: m });
  const h = Math.floor(m / 60);
  if (h < 24) return t('hour_ago', { n: h });
  const d = Math.floor(h / 24);
  if (d < 30) return t('day_ago', { n: d });
  const mo = Math.floor(d / 30);
  if (mo < 12) return t('month_ago', { n: mo });
  return t('year_ago', { n: Math.floor(mo / 12) });
}

function fmtDate(ts) {
  if (!ts) return '--';
  const d = new Date(ts);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')} ${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
}

function fmtSize(n) {
  if (!n) return '0 B';
  const u = ['B', 'KB', 'MB', 'GB'];
  let i = 0, v = n;
  while (v >= 1024 && i < u.length - 1) { v /= 1024; i++; }
  return v.toFixed(i ? 1 : 0) + ' ' + u[i];
}

function avatarBg(name) {
  let h = 0;
  for (let i = 0; i < name.length; i++) h = (h * 31 + name.charCodeAt(i)) % 360;
  return `hsl(${h} 32% 26%)`;
}

function avatarHtml(r, size = 20) {
  const owner = encodeURIComponent(r.owner || '?');
  const letter = esc((r.owner || '?')[0].toUpperCase());
  return `<span class="avatar" style="width:${size}px;height:${size}px;background:${avatarBg(r.owner || '?')}">
    <span class="av-letter">${letter}</span>
    <img src="https://github.com/${owner}.png?size=80" alt="" loading="lazy" onerror="this.remove()">
  </span>`;
}

function toast(text, type = 'info') {
  const el = document.createElement('div');
  el.className = 'toast ' + type;
  el.textContent = text;
  $('toasts').appendChild(el);
  setTimeout(() => { el.style.opacity = '0'; el.style.transition = 'opacity .25s'; setTimeout(() => el.remove(), 260); }, 3800);
}

async function api(path, method = 'GET', body) {
  const res = await fetch(path, {
    method,
    headers: body ? { 'Content-Type': 'application/json' } : {},
    body: body ? JSON.stringify(body) : undefined
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.error || t('request_failed'));
  return data;
}

function desktopNotify(title, body, url) {
  if (!appState || !appState.settings.desktopNotify) return;
  if (!('Notification' in window) || Notification.permission !== 'granted') return;
  try {
    const n = new Notification(title, { body, tag: 'release-radar-' + title });
    n.onclick = () => { window.focus(); if (url) window.open(url, '_blank'); };
  } catch (_) {}
}

function collectUnreadKeys(s) {
  const keys = new Set();
  s.history.filter(h => !h.read).forEach(h => keys.add(h.repoId + ':' + h.tag));
  s.repos.filter(r => r.unread && r.latest).forEach(r => keys.add(r.id + ':' + r.latest.tag_name));
  return keys;
}

async function refresh(silent = false) {
  try {
    const s = await api('/api/state');
    const keys = collectUnreadKeys(s);
    if (notifyInitialized) {
      for (const k of keys) {
        if (!knownUnreadKeys.has(k)) {
          const [repoId, tag] = k.split(':');
          const repo = s.repos.find(r => r.id === repoId);
          const evt = s.history.find(h => h.repoId === repoId && h.tag === tag);
          if (repo) {
            desktopNotify(t('notify_title', { repo: repo.fullName }), t('notify_body', { tag, name: repo.latest ? repo.latest.name : '' }), evt ? evt.htmlUrl : (repo.latest && repo.latest.html_url));
          }
        }
      }
    }
    knownUnreadKeys = keys;
    appState = s;
    if (!langBeforeSettings) {
      ui.lang = s.settings.lang === 'en' ? 'en' : 'zh';
      applyI18n();
    }
    if (!viewSaving) ui.view = s.settings.view === 'grid' ? 'grid' : 'list';
    render();
    notifyInitialized = true;
  } catch (err) {
    if (!silent) toast(t('fetch_failed', { err: err.message }), 'err');
  }
}

function ticksHtml(n, max, cls) {
  const filled = Math.min(10, max > 0 ? Math.ceil((Number(n) || 0) / Math.max(1, max) * 10) : 0);
  return Array.from({ length: 10 }, (_, i) => `<i class="${i < filled ? cls : ''}"></i>`).join('');
}

function stateLabel(r) {
  if (r.error) return `<span class="st err"><span class="led"></span>${t('state_err')}</span>`;
  if (r.unread) return `<span class="st warn"><span class="led"></span>${t('state_new')}</span>`;
  return `<span class="st"><span class="led"></span>${t('state_ok')}</span>`;
}

function render() {
  if (!appState) return;
  const s = appState;
  $('stat-total').textContent = s.stats.total;
  $('stat-unread').textContent = s.stats.unread;
  $('stat-week').textContent = s.stats.weekReleases;
  $('stat-errors').textContent = s.stats.errors;
  $('stat-last').textContent = s.lastCheckAt ? relTime(s.lastCheckAt) : '--';
  $('interval-label').textContent = t('interval_val', { n: s.settings.intervalMinutes || 20 });

  const bad = s.rateLimitedUntil > Date.now() || s.stats.errors > 0;
  $('sync-led').className = 'led' + (s.stats.errors > 0 ? ' err' : (s.rateLimitedUntil > Date.now() ? ' warn' : ''));
  $('sync-text').textContent = s.stats.errors > 0 ? t('sync_errors') : (s.rateLimitedUntil > Date.now() ? t('rate_limited') : t('sync_online'));
  $('status-text').textContent = bad ? t('status_check') : t('status_nominal');

  $('ticks-total').innerHTML = ticksHtml(s.stats.total, Math.max(10, s.stats.total), 'on');
  $('ticks-unread').innerHTML = ticksHtml(s.stats.unread, 5, 'bad');
  $('ticks-week').innerHTML = ticksHtml(s.stats.weekReleases, 5, 'on');
  $('ticks-errors').innerHTML = ticksHtml(s.stats.errors, 5, 'bad');

  const notice = $('notice-bar');
  if (s.stats.unread > 0 && !ui.noticeDismissed) {
    notice.hidden = false;
    $('notice-text').textContent = t('alarm_text', { n: s.stats.unread });
  } else {
    notice.hidden = true;
  }

  syncViewToggle();
  renderTabs();
  renderRepos();
  renderFooter();
  if ($('history-drawer').classList.contains('open')) renderHistory();
  if (ui.detailRepoId && $('detail-drawer').classList.contains('open')) renderDetail(ui.detailRepoId);
}

function syncViewToggle() {
  document.querySelectorAll('#view-toggle button').forEach(b => b.classList.toggle('active', b.dataset.view === ui.view));
}

async function setView(view) {
  const next = view === 'grid' ? 'grid' : 'list';
  if (next === ui.view) return;
  ui.view = next;
  syncViewToggle(); render();
  viewSaving = true;
  try {
    const r = await api('/api/settings', 'PATCH', { view: next });
    appState = r.state;
  } catch (err) { toast(err.message, 'err'); }
  finally { viewSaving = false; }
}

function renderTabs() {
  const groups = ['__ALL__', ...new Set(appState.repos.map(r => r.group))];
  if (!groups.includes(ui.group)) ui.group = '__ALL__';
  $('group-tabs').innerHTML = groups.map(g => {
    const count = g === '__ALL__' ? appState.repos.length : appState.repos.filter(r => r.group === g).length;
    const label = g === '__ALL__' ? t('tab_all') : esc(g);
    return `<button class="tab ${ui.group === g ? 'active' : ''}" data-group="${esc(g)}">${label}<span class="tc">${count}</span></button>`;
  }).join('');
}

function getFilteredRepos() {
  const q = ui.search.trim().toLowerCase();
  let list = appState.repos.filter(r => {
    if (ui.group !== '__ALL__' && r.group !== ui.group) return false;
    if (ui.status === 'unread' && !r.unread) return false;
    if (ui.status === 'error' && !r.error) return false;
    if (q) {
      const hay = [r.fullName, r.group, r.latest && r.latest.tag_name, r.latest && r.latest.name, r.meta && r.meta.description, r.meta && r.meta.language].join(' ').toLowerCase();
      if (!hay.includes(q)) return false;
    }
    return true;
  });
  list.sort((a, b) => {
    if (ui.sort === 'name') return a.fullName.localeCompare(b.fullName);
    if (ui.sort === 'stars') return (b.meta ? b.meta.stars : 0) - (a.meta ? a.meta.stars : 0);
    if (ui.sort === 'updated') return (b.lastNewAt || 0) - (a.lastNewAt || 0);
    return new Date(b.latest ? (b.latest.published_at || 0) : 0) - new Date(a.latest ? (a.latest.published_at || 0) : 0);
  });
  return list;
}

function actHtml(r) {
  return `<div class="row-act">
    <button data-act="detail" data-id="${r.id}">${t('detail_btn')}</button>
    ${r.unread ? `<button data-act="read" data-id="${r.id}">${t('read_btn')}</button>` : ''}
    <button class="danger" data-act="delete" data-id="${r.id}" title="${t('remove_title')}">${t('remove_btn')}</button>
  </div>`;
}

function rowHtml(r) {
  const stars = r.meta && r.meta.stars ? (r.meta.stars / 1000).toFixed(1) + 'k' : '--';
  return `<div class="repo-row ${r.unread ? 'is-unread' : ''} ${r.error ? 'is-error' : ''}" data-repo="${r.id}">
    ${stateLabel(r)}
    <div class="nm" title="${esc(r.fullName)}">${avatarHtml(r, 20)}<span class="nm-text"><span class="owner">${esc(r.owner)}/</span>${esc(r.repo)}<span class="sub-title">${esc(r.error || (r.latest && r.latest.name) || (r.meta && r.meta.description) || '')}</span></span></div>
    <div class="ver" title="${esc(r.latest ? r.latest.tag_name : '')}">${esc(r.latest ? r.latest.tag_name : '--')}</div>
    <div class="row-meta">
      <span class="grp">${esc(r.group)}</span>
      <span class="ago">${r.latest ? relTime(r.latest.published_at) : '--'}</span>
      <span class="stars">${stars}</span>
    </div>
    ${actHtml(r)}
  </div>`;
}

function moduleHtml(r, idx) {
  const summary = r.error ? esc(r.error) : (r.latest ? esc(plainText(r.latest.body).slice(0, 110) || r.latest.name || t('no_summary')) : t('no_release_row'));
  const stars = r.meta && r.meta.stars ? (r.meta.stars / 1000).toFixed(1) + 'k ★' : '';
  return `<div class="module ${r.unread ? 'is-unread' : ''} ${r.error ? 'is-error' : ''}" data-repo="${r.id}">
    <div class="mod-head"><span>CH-${String(idx + 1).padStart(2, '0')}</span>${stateLabel(r)}</div>
    <div class="mod-name">${avatarHtml(r, 28)}<span class="mod-name-text"><span class="owner">${esc(r.owner)}/</span>${esc(r.repo)}</span></div>
    <div class="mod-desc">${esc((r.meta && r.meta.description) || (r.meta && r.meta.language) || t('default_desc'))}</div>
    ${r.error ? `<div class="mod-err">${esc(r.error)}</div>` : `<div class="mod-ver">${esc(r.latest ? r.latest.tag_name : '--')}</div><div class="mod-sum">${summary}</div>`}
    <div class="ticks">${ticksHtml(r.meta && r.meta.stars ? Math.min(10, Math.log10(r.meta.stars + 1)) : 1, 10, r.unread ? 'bad' : 'on')}</div>
    <div class="mod-foot"><span>${esc(r.group)}</span><span>${r.latest ? relTime(r.latest.published_at) : '--'}</span><span>${stars}</span>${actHtml(r)}</div>
  </div>`;
}

function renderRepos() {
  const list = getFilteredRepos();
  $('visible-count').textContent = list.length;
  const grid = $('repo-grid');
  grid.className = 'repo-grid ' + (ui.view === 'list' ? 'list-view' : 'grid-view');
  document.querySelector('.thead').hidden = ui.view !== 'list';
  if (!list.length) {
    grid.innerHTML = '';
    const empty = $('empty-state');
    empty.hidden = false;
    empty.innerHTML = appState.repos.length === 0
      ? `<h3>${t('no_units_title')}</h3><p>${t('no_units_desc')}</p><button class="btn btn-solid" id="empty-add">${t('add_first')}</button>`
      : `<h3>${t('no_match_title')}</h3><p>${t('no_match_desc')}</p>`;
    const addBtn = $('empty-add');
    if (addBtn) addBtn.onclick = () => openModal('add-modal');
    return;
  }
  $('empty-state').hidden = true;
  grid.innerHTML = ui.view === 'list'
    ? list.map(r => rowHtml(r)).join('')
    : list.map((r, i) => moduleHtml(r, i)).join('');
}

function plainText(md) {
  return String(md || '')
    .replace(/```[\s\S]*?```/g, '')
    .replace(/<[^>]+>/g, ' ')
    .replace(/!\[[^\]]*\]\([^)]*\)/g, '')
    .replace(/\[([^\]]+)\]\([^)]*\)/g, '$1')
    .replace(/[#>*_`~]/g, '')
    .replace(/\s+/g, ' ')
    .trim();
}

function renderFooter() {
  const s = appState;
  const mins = Math.max(0, Math.ceil(((s.nextCheckAt || 0) - Date.now()) / 60000));
  const intervalMs = Math.max(1, Number(s.settings.intervalMinutes) || 20) * 60000;
  const overridden = s.nextCheckAt && (s.nextCheckAt - Date.now()) < intervalMs - 60000;
  if (overridden) {
    $('next-check').textContent = t('next_scan_retry', { n: mins });
    $('next-check').title = t('next_scan_retry_title', { n: s.settings.intervalMinutes || 20 });
  } else {
    $('next-check').textContent = s.nextCheckAt ? t('next_scan_soon', { n: mins }) : t('next_scan_none');
    $('next-check').title = '';
  }
  const rl = s.rateLimit || {};
  const limited = s.rateLimitedUntil > Date.now();
  const rem = rl.remaining != null ? rl.remaining : null;
  const lim = rl.limit != null ? rl.limit : 60;
  const filled = rem == null ? 0 : Math.max(0, Math.min(12, Math.round(rem / Math.max(1, lim) * 12)));
  const bars = Array.from({ length: 12 }, (_, i) => i < filled ? '█' : '<i>░</i>').join('');
  if (limited) {
    $('rate-info').innerHTML = `${t('quota')} <span class="bar">░░░░░░░░░░░░</span> 0/${lim} · ${t('quota_limited', { n: Math.max(1, Math.ceil((s.rateLimitedUntil - Date.now()) / 60000)) })}`;
  } else if (rem != null) {
    $('rate-info').innerHTML = `${t('quota')} <span class="bar">${bars}</span> ${rem}/${lim}`;
  } else {
    $('rate-info').textContent = s.settings.hasToken ? t('quota_token') : t('quota_anon');
  }
}

function populateGroupSelect(keep) {
  const sel = $('add-group-select');
  if (!sel || !appState) return;
  const groups = [...new Set(appState.repos.map(r => r.group))];
  const cur = keep || sel.value || groups[0] || '__NEW__';
  sel.innerHTML = groups.map(g => `<option value="${esc(g)}">${esc(g)}</option>`).join('')
    + `<option value="__NEW__">${t('group_new')}</option>`;
  sel.value = groups.includes(cur) ? cur : (cur === '__NEW__' ? '__NEW__' : (groups[0] || '__NEW__'));
  toggleCustomGroup();
}

function toggleCustomGroup() {
  const isNew = $('add-group-select').value === '__NEW__';
  $('add-group-custom').hidden = !isNew;
  if (isNew) $('add-group-custom').focus();
}

function openModal(id) {
  $(id).hidden = false;
  if (id === 'add-modal') populateGroupSelect();
  if (id === 'settings-modal') {
    langBeforeSettings = appState.settings.lang || 'zh';
    $('set-lang').value = ui.lang;
    $('set-interval').value = appState.settings.intervalMinutes;
    $('set-token').value = '';
    $('set-token').placeholder = appState.settings.hasToken ? t('token_ph_set') : t('token_ph_empty');
    $('set-webhook').value = appState.settings.webhookUrl || '';
    $('set-start').checked = !!appState.settings.checkOnStart;
    $('set-notify').checked = !!appState.settings.desktopNotify;
  }
}

function closeModal(id) {
  if (id === 'settings-modal') {
    if (langBeforeSettings && ui.lang !== langBeforeSettings) {
      ui.lang = langBeforeSettings;
      applyI18n(); render();
    }
    langBeforeSettings = null;
  }
  $(id).hidden = true;
}

function openDrawer(id, overlay = true) {
  if (overlay) $('detail-overlay').hidden = false;
  $(id).classList.add('open');
  $(id).setAttribute('aria-hidden', 'false');
}
function closeDrawer(id) {
  $(id).classList.remove('open');
  $(id).setAttribute('aria-hidden', 'true');
  if (!$('detail-drawer').classList.contains('open') && !$('history-drawer').classList.contains('open')) {
    $('detail-overlay').hidden = true;
  }
  if (id === 'detail-drawer') ui.detailRepoId = null;
}

function miniMarkdown(md) {
  let html = esc(String(md || '').replace(/<!--[\s\S]*?-->/g, ''));
  html = html.replace(/```([^\n]*)\n?([\s\S]*?)```/g, (_, lang, code) => `<pre><code>${code.trim()}</code></pre>`);
  html = html.replace(/`([^`\n]+)`/g, '<code>$1</code>');
  html = html.replace(/^###\s+(.+)$/gm, '<h3>$1</h3>');
  html = html.replace(/^##\s+(.+)$/gm, '<h2>$1</h2>');
  html = html.replace(/^#\s+(.+)$/gm, '<h1>$1</h1>');
  html = html.replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>');
  html = html.replace(/^>\s?(.+)$/gm, '<blockquote>$1</blockquote>');
  html = html.replace(/\[([^\]]+)\]\((https?:\/\/[^)\s]+)\)/g, '<a href="$2" target="_blank" rel="noopener">$1</a>');
  html = html.replace(/^\s*[-*]\s+(.+)$/gm, '<li>$1</li>');
  html = html.replace(/(<li>.*<\/li>\n?)+/g, m => `<ul>${m}</ul>`);
  html = html.replace(/\n{2,}/g, '</p><p>');
  html = html.replace(/\n/g, '<br>');
  return '<div class="md-body"><p>' + html + '</p></div>';
}

function renderDetail(repoId) {
  const r = appState.repos.find(x => x.id === repoId);
  if (!r) return;
  ui.detailRepoId = repoId;
  $('detail-avatar').innerHTML = avatarHtml(r, 36);
  $('detail-eyebrow').textContent = r.fullName.toUpperCase();
  $('detail-title').textContent = r.latest ? r.latest.name || r.latest.tag_name : r.fullName;

  const latest = r.latest;
  let html = '';
  if (latest) {
    html += `<div class="detail-hero">
      <div class="ver-big">${esc(latest.tag_name)} ${latest.prerelease ? '<span class="st err">[PRE-RELEASE]</span>' : ''}</div>
      <h3>${esc(latest.name || latest.tag_name)}</h3>
      <div class="detail-sub"><span>${t('published')} ${fmtDate(latest.published_at)}</span><span>${latest.author ? t('by') + ' @' + esc(latest.author.login) : ''}</span><span>${t('asset_count', { n: latest.assets ? latest.assets.length : 0 })}</span></div>
      <div class="detail-actions">
        <a class="btn btn-solid" href="${esc(latest.html_url)}" target="_blank" rel="noopener">${ICONS.external} ${t('open_release')}</a>
        ${r.unread ? `<button class="btn" data-act="read" data-id="${r.id}">${t('mark_read')}</button>` : ''}
        <button class="btn" data-act="check-one" data-id="${r.id}">${t('refresh_one')}</button>
      </div>
    </div>`;
    if (latest.assets && latest.assets.length) {
      html += `<div class="detail-section"><h4>${t('assets_title')}</h4><div class="asset-list">${latest.assets.map(a => `
        <a class="asset-row" href="${esc(a.browser_download_url)}" target="_blank" rel="noopener">
          <span class="asset-icon">${ICONS.download}</span>
          <span class="asset-name" title="${esc(a.name)}">${esc(a.name)}</span>
          <span class="asset-info">${fmtSize(a.size)} · ${a.download_count || 0} ${t('downloads')}</span>
        </a>`).join('')}</div></div>`;
    }
    if (latest.body) {
      html += `<div class="detail-section"><h4>${t('notes_title')}</h4>${miniMarkdown(latest.body)}</div>`;
    }
  } else {
    html += `<div class="empty-state"><h3>${t('no_release')}</h3><p>${t('no_release_desc')}</p></div>`;
  }

  const hist = appState.history.filter(h => h.repoId === r.id).slice(0, 12);
  if (hist.length) {
    html += `<div class="detail-section"><h4>${t('history_seen')}</h4>${hist.map(h => `
      <div class="history-item ${h.read ? '' : 'unread'}"><span class="history-dot"></span><div class="history-main">
        <div class="history-title"><span class="tag">${esc(h.tag)}</span> ${esc(h.name || '')}</div>
        <div class="history-sub">${t('published')} ${fmtDate(h.publishedAt)} · ${t('detected')} ${fmtDate(h.foundAt)} · <a href="${esc(h.htmlUrl)}" target="_blank" rel="noopener">${t('view')}</a></div>
      </div></div>`).join('')}</div>`;
  }

  html += `<div class="detail-section"><h4>${t('unit_settings')}</h4>
    <div class="setting-row"><label>${t('group_label')}</label><input class="input" id="set-group" value="${esc(r.group)}"></div>
    <div class="setting-row"><label>${t('ignore_version')}</label><input class="input" id="set-ignore" value="${esc(r.ignoreVersion)}" placeholder="${t('ignore_ph')}"></div>
    <div class="setting-row"><label>${t('monitor_pre')}</label><input type="checkbox" id="set-pre" ${r.includePrerelease ? 'checked' : ''}></div>
    <div style="margin-top:12px;display:flex;gap:8px;flex-wrap:wrap">
      <button class="btn btn-solid" data-act="save-repo" data-id="${r.id}">${t('save')}</button>
      <button class="btn" data-act="check-one" data-id="${r.id}">${t('check_now')}</button>
    </div>
  </div>`;

  $('detail-body').innerHTML = html;
}

function renderHistory() {
  const hist = appState.history.slice(0, 60);
  $('history-body').innerHTML = hist.length ? hist.map(h => `
    <div class="history-item ${h.read ? '' : 'unread'}"><span class="history-dot"></span><div class="history-main">
      <div class="history-title"><strong>${esc(h.owner)}/${esc(h.repo)}</strong> <span class="tag">${esc(h.tag)}</span></div>
      <div class="history-sub">${esc(h.name || '')}</div>
      <div class="history-sub">${t('published')} ${fmtDate(h.publishedAt)} · ${t('detected')} ${relTime(h.foundAt)} · <a href="${esc(h.htmlUrl)}" target="_blank" rel="noopener">${t('open_release')}</a></div>
    </div></div>`).join('')
    : `<div class="empty-state"><h3>${t('no_history_title')}</h3><p>${t('no_history_desc')}</p></div>`;
}

/* Events */
document.addEventListener('click', async e => {
  const tab = e.target.closest('[data-group]');
  if (tab) { ui.group = tab.dataset.group; render(); return; }

  const segBtn = e.target.closest('#status-filter button');
  if (segBtn) {
    ui.status = segBtn.dataset.status;
    document.querySelectorAll('#status-filter button').forEach(b => b.classList.toggle('active', b === segBtn));
    render(); return;
  }
  const viewBtn = e.target.closest('#view-toggle button');
  if (viewBtn) { setView(viewBtn.dataset.view); return; }
  const closer = e.target.closest('[data-close]');
  if (closer) { closeModal(closer.dataset.close); return; }

  const unit = e.target.closest('[data-repo]');
  if (unit && !e.target.closest('[data-act], button, a, input, select')) {
    openDrawer('detail-drawer'); renderDetail(unit.dataset.repo); return;
  }

  const act = e.target.closest('[data-act]');
  if (act) {
    const id = act.dataset.id, action = act.dataset.act;
    try {
      if (action === 'detail') { openDrawer('detail-drawer'); renderDetail(id); }
      else if (action === 'read') {
        const r = await api('/api/read', 'POST', { id });
        appState = r.state; ui.noticeDismissed = false; render(); toast(t('toast_read'), 'ok');
      }
      else if (action === 'delete') {
        if (!confirm(t('toast_remove_confirm'))) return;
        const r = await api('/api/repos/' + id, 'DELETE');
        appState = r.state; render(); toast(t('toast_remove'), 'ok');
      }
      else if (action === 'check-one') {
        act.disabled = true;
        const r = await api('/api/check', 'POST', { id });
        appState = r.state; render();
        toast(r.result.updated ? t('toast_check_one_new') : t('toast_check_one_none'), r.result.updated ? 'ok' : 'info');
      }
      else if (action === 'save-repo') {
        const r = await api('/api/repos/' + id, 'PATCH', {
          group: $('set-group').value.trim(),
          ignoreVersion: $('set-ignore').value.trim(),
          includePrerelease: $('set-pre').checked
        });
        appState = r.state; render(); toast(t('toast_save_repo'), 'ok');
      }
    } catch (err) { toast(err.message, 'err'); }
  }
});

$('search').addEventListener('input', e => { ui.search = e.target.value; render(); });
$('sort').addEventListener('change', e => { ui.sort = e.target.value; render(); });

$('btn-check').addEventListener('click', async () => {
  const btn = $('btn-check');
  btn.disabled = true; btn.classList.add('spin');
  try {
    const r = await api('/api/check', 'POST', {});
    appState = r.state; ui.noticeDismissed = false; render();
    const res = r.result;
    if (res.rateLimited) toast(t('toast_rate_limited'), 'err');
    else toast(t('toast_check_done', { checked: res.checked, updated: res.updated, fail: res.failed ? t('toast_check_fail', { n: res.failed }) : '' }), res.updated ? 'ok' : 'info');
  } catch (err) { toast(err.message, 'err'); }
  finally { btn.disabled = false; btn.classList.remove('spin'); }
});

const on = (id, ev, fn) => { const el = $(id); if (el) el.addEventListener(ev, fn); };
on('btn-add', 'click', () => openModal('add-modal'));
on('add-group-select', 'change', toggleCustomGroup);
on('btn-settings', 'click', () => openModal('settings-modal'));
on('btn-history', 'click', () => { openDrawer('history-drawer', true); renderHistory(); });
$('detail-close').addEventListener('click', () => closeDrawer('detail-drawer'));
$('history-close').addEventListener('click', () => closeDrawer('history-drawer'));
$('detail-overlay').addEventListener('click', () => { closeDrawer('detail-drawer'); closeDrawer('history-drawer'); });
$('notice-close').addEventListener('click', () => { ui.noticeDismissed = true; render(); });
$('btn-mark-all').addEventListener('click', async () => {
  try {
    const r = await api('/api/read', 'POST', { all: true });
    appState = r.state; render(); toast(t('toast_read_all'), 'ok');
  } catch (err) { toast(err.message, 'err'); }
});

$('add-form').addEventListener('submit', async e => {
  e.preventDefault();
  const items = $('add-input').value.split(/[\n,;]+/).map(s => s.trim()).filter(Boolean);
  if (!items.length) return;
  const btn = $('add-submit');
  btn.disabled = true; btn.textContent = t('adding');
  try {
    const group = $('add-group-select').value === '__NEW__'
      ? ($('add-group-custom').value.trim() || t('ungrouped'))
      : $('add-group-select').value;
    const r = await api('/api/repos', 'POST', {
      items, group,
      includePrerelease: $('add-prerelease').checked
    });
    appState = r.state;
    const ok = r.results.filter(x => x.ok).length;
    const fail = r.results.filter(x => !x.ok);
    if (ok) toast(t('toast_add_ok', { n: ok }), 'ok');
    if (fail.length) toast(t('toast_add_fail', { n: fail.length, err: fail.map(x => x.error).join('; ') }), 'err');
    if (ok) { $('add-input').value = ''; closeModal('add-modal'); }
    render();
  } catch (err) { toast(err.message, 'err'); }
  finally { btn.disabled = false; btn.textContent = t('add_submit'); }
});

$('settings-form').addEventListener('submit', async e => {
  e.preventDefault();
  const body = {
    lang: $('set-lang').value === 'en' ? 'en' : 'zh',
    intervalMinutes: Number($('set-interval').value),
    webhookUrl: $('set-webhook').value.trim(),
    checkOnStart: $('set-start').checked,
    desktopNotify: $('set-notify').checked
  };
  const token = $('set-token').value.trim();
  if (token) body.githubToken = token;
  try {
    const r = await api('/api/settings', 'PATCH', body);
    appState = r.state;
    ui.lang = appState.settings.lang || 'zh';
    langBeforeSettings = null;
    applyI18n();
    if (body.desktopNotify && 'Notification' in window && Notification.permission === 'default') {
      await Notification.requestPermission();
    }
    closeModal('settings-modal');
    render();
    toast(t('toast_save_settings'), 'ok');
  } catch (err) { toast(err.message, 'err'); }
});

on('set-lang', 'change', e => {
  ui.lang = e.target.value === 'en' ? 'en' : 'zh';
  applyI18n();
  $('set-token').placeholder = appState.settings.hasToken ? t('token_ph_set') : t('token_ph_empty');
  if (!$('add-modal').hidden) populateGroupSelect();
  render();
});

on('btn-test-notify', 'click', async () => {
  if (!('Notification' in window)) return toast(t('toast_notify_unsupported'), 'err');
  const perm = await Notification.requestPermission();
  if (perm !== 'granted') return toast(t('toast_notify_denied'), 'err');
  desktopNotify(t('test_notify_title'), t('test_notify_body'), location.href);
  toast(t('toast_notify_sent'), 'ok');
});

on('btn-test-webhook', 'click', async () => {
  const url = $('set-webhook').value.trim();
  if (!url) return toast(t('toast_webhook_empty'), 'err');
  const btn = $('btn-test-webhook');
  btn.disabled = true;
  try {
    await api('/api/settings', 'PATCH', { webhookUrl: url });
    await api('/api/webhook/test', 'POST');
    toast(t('toast_webhook_sent'), 'ok');
  } catch (err) {
    toast(t('toast_webhook_fail', { err: err.message }), 'err');
  } finally {
    btn.disabled = false;
  }
});

document.querySelectorAll('[data-mobile]').forEach(btn => {
  btn.addEventListener('click', () => {
    const map = { check: 'btn-check', add: 'btn-add', history: 'btn-history', settings: 'btn-settings' };
    const target = $(map[btn.dataset.mobile]);
    if (target) target.click();
  });
});

document.addEventListener('keydown', e => {
  if (e.key === 'Escape') {
    closeModal('add-modal'); closeModal('settings-modal');
    closeDrawer('detail-drawer'); closeDrawer('history-drawer');
  }
});

function updateClock() {
  const el = $('clock');
  if (el) el.textContent = new Date().toTimeString().slice(0, 8);
}

(async function start() {
  updateClock();
  setInterval(updateClock, 1000);
  await refresh(true);
  pollTimer = setInterval(() => refresh(true), 12000);
})();

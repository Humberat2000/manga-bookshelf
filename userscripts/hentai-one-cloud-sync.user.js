// ==UserScript==
// @name         Hentai-One Cloud Favorites Sync
// @namespace    https://github.com/Humberat2000/manga-bookshelf
// @version      2.0.1
// @description  Sync Hentai-One favorites to one shared Supabase bookshelf without account login.
// @match        https://ch.hentai-one.com/*
// @run-at       document-idle
// @grant        none
// ==/UserScript==

(() => {
  'use strict';

  const SUPABASE_URL = 'https://geztizgqhdhxnbbbxbtm.supabase.co';
  const SUPABASE_KEY = 'eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJpc3MiOiJzdXBhYmFzZSIsInJlZiI6ImdlenRpemdxaGRoeG5iYmJ4YnRtIiwicm9sZSI6ImFub24iLCJpYXQiOjE3OTM1MTc3NjIsImV4cCI6MjEwOTA5Mzc2Mn0.yk2TliVe0WSDjSAJoJomAaeECG_3xWORZaAVCmlRP-k';
  const TABLE = '/rest/v1/user_bookshelves';
  // This is the existing row ID. All devices use this one shared bookshelf.
  const BOOKSHELF_ID = '0a540b66-c99a-4fda-8c90-32a2120e13ae';
  const FAV_KEY = 'favorites';
  const SESSION_KEY = 'ho_cloud_sync_session';
  const BASELINE_KEY = 'ho_cloud_sync_baseline';
  const BACKUP_KEY = 'ho_cloud_sync_initial_backup';
  const STATE_KEY = 'ho_cloud_sync_state';
  const POLL_MS = 12000;

  let baseline = readJson(BASELINE_KEY, null);
  let busy = false;
  let timer = null;

  // Authentication has been removed. Clear only this script's old cached session.
  localStorage.removeItem(SESSION_KEY);

  function readJson(key, fallback) {
    try { return JSON.parse(localStorage.getItem(key) || 'null') ?? fallback; }
    catch { return fallback; }
  }

  function parseFavorites() {
    try {
      const value = JSON.parse(localStorage.getItem(FAV_KEY) || '{}');
      return value && typeof value === 'object' && !Array.isArray(value) ? value : {};
    } catch {
      return {};
    }
  }

  function clone(value) { return JSON.parse(JSON.stringify(value)); }
  function same(a, b) { return JSON.stringify(a) === JSON.stringify(b); }
  function count(obj) { return Object.keys(obj || {}).length; }

  function setState(message) {
    localStorage.setItem(STATE_KEY, message);
    const el = document.getElementById('ho-cloud-sync-status');
    if (el) el.textContent = message;
    const dock = document.getElementById('ho-cloud-sync-dock');
    if (dock) {
      dock.title = message;
      dock.style.borderColor = message.startsWith('同步失败') ? '#e05b5b' : '#777';
      dock.style.color = message.startsWith('同步失败') ? '#ff7777' : '#fff';
    }
  }

  async function request(path, options = {}) {
    const headers = {
      apikey: SUPABASE_KEY,
      'Content-Type': 'application/json',
      ...(options.headers || {})
    };
    const response = await fetch(SUPABASE_URL + path, { ...options, headers });
    const body = await response.text();
    let data = null;
    try { data = body ? JSON.parse(body) : null; } catch { data = body; }
    if (!response.ok) {
      const message = data?.message || data?.msg || data?.error_description ||
        data?.error || (typeof data === 'string' ? data : '') || ('HTTP ' + response.status);
      throw new Error(message);
    }
    return data;
  }

  async function fetchCloud() {
    const query = TABLE + '?select=favorites,updated_at&user_id=eq.' +
      encodeURIComponent(BOOKSHELF_ID) + '&limit=1';
    const rows = await request(query);
    return rows?.[0]?.favorites && typeof rows[0].favorites === 'object'
      ? rows[0].favorites
      : {};
  }

  async function saveCloud(favorites) {
    await request(TABLE + '?on_conflict=user_id', {
      method: 'POST',
      headers: { Prefer: 'resolution=merge-duplicates,return=minimal' },
      body: JSON.stringify({
        user_id: BOOKSHELF_ID,
        favorites,
        updated_at: new Date().toISOString()
      })
    });
  }

  function writeLocal(favorites) {
    const serialized = JSON.stringify(favorites);
    if (localStorage.getItem(FAV_KEY) !== serialized) {
      localStorage.setItem(FAV_KEY, serialized);
    }
  }

  // Three-way merge: one-sided changes win; simultaneous changes to the same
  // manga ID prefer the cloud copy. The first sync combines both collections.
  function reconcile(local, cloud, base) {
    const result = {};
    const ids = new Set([
      ...Object.keys(local || {}),
      ...Object.keys(cloud || {}),
      ...Object.keys(base || {})
    ]);

    for (const id of ids) {
      const hasLocal = Object.prototype.hasOwnProperty.call(local, id);
      const hasCloud = Object.prototype.hasOwnProperty.call(cloud, id);
      const hasBase = base && Object.prototype.hasOwnProperty.call(base, id);

      if (!base) {
        if (hasCloud) result[id] = cloud[id];
        else if (hasLocal) result[id] = local[id];
        continue;
      }

      const localChanged = hasLocal !== hasBase ||
        (hasLocal && hasBase && !same(local[id], base[id]));
      const cloudChanged = hasCloud !== hasBase ||
        (hasCloud && hasBase && !same(cloud[id], base[id]));

      let keep;
      if (localChanged && !cloudChanged) keep = hasLocal ? local[id] : undefined;
      else if (cloudChanged && !localChanged) keep = hasCloud ? cloud[id] : undefined;
      else if (localChanged && cloudChanged) keep = hasCloud ? cloud[id] : undefined;
      else keep = hasCloud ? cloud[id] : (hasLocal ? local[id] : undefined);

      if (keep !== undefined) result[id] = keep;
    }
    return result;
  }

  async function syncOnce() {
    if (busy) return;
    busy = true;
    try {
      const local = parseFavorites();
      const cloud = await fetchCloud();
      const firstSync = !baseline;

      if (firstSync && !localStorage.getItem(BACKUP_KEY)) {
        localStorage.setItem(BACKUP_KEY, JSON.stringify({
          created_at: new Date().toISOString(),
          favorites: local
        }));
      }

      const merged = reconcile(local, cloud, baseline);
      const changedCloud = !same(merged, cloud);
      const changedLocal = !same(merged, local);

      if (changedLocal) writeLocal(merged);
      if (changedCloud) await saveCloud(merged);

      baseline = clone(merged);
      localStorage.setItem(BASELINE_KEY, JSON.stringify(baseline));
      setState('同步正常 · ' + count(merged) + ' 本');
    } catch (error) {
      setState('同步失败：' + error.message);
      console.error('[Hentai-One Cloud Sync]', error);
    } finally {
      busy = false;
    }
  }

  function makePanel() {
    if (document.getElementById('ho-cloud-sync-panel')) return;

    const dock = document.createElement('button');
    dock.id = 'ho-cloud-sync-dock';
    dock.type = 'button';
    dock.textContent = '☁';
    dock.title = localStorage.getItem(STATE_KEY) || '云端收藏同步';
    dock.setAttribute('aria-label', '打开云端收藏同步面板');
    dock.style.cssText = 'position:fixed;z-index:2147483647;right:12px;bottom:16px;width:36px;height:36px;border:1px solid #777;border-radius:50%;background:#171717;color:#fff;font:20px/1 sans-serif;box-shadow:0 2px 10px #0006;cursor:pointer;opacity:.72';
    document.body.appendChild(dock);

    const panel = document.createElement('div');
    panel.id = 'ho-cloud-sync-panel';
    panel.style.cssText = 'display:none;position:fixed;z-index:2147483647;right:12px;bottom:60px;width:260px;padding:12px;background:#171717;color:#fff;border:1px solid #555;border-radius:10px;font:13px/1.5 sans-serif;box-shadow:0 3px 18px #0008';
    panel.innerHTML = [
      '<div style="display:flex;align-items:center;justify-content:space-between;font-weight:700;margin-bottom:7px">',
      '<span>云端收藏同步</span>',
      '<button id="ho-cloud-sync-close" aria-label="收起面板" style="padding:2px 7px;font-size:16px">×</button>',
      '</div>',
      '<div id="ho-cloud-sync-status" style="margin-bottom:8px;color:#b8e0ff">正在连接共享书架…</div>',
      '<div style="display:flex;gap:6px;margin-top:8px">',
      '<button id="ho-cloud-sync-now" style="flex:1;padding:6px">立即同步</button>',
      '</div>',
      '<div style="font-size:11px;color:#aaa;margin-top:7px">无需登录。此脚本使用同一份云端书架；首次同步会备份并合并本机与云端收藏。</div>'
    ].join('');
    document.body.appendChild(panel);

    const closePanel = () => {
      panel.style.display = 'none';
      dock.style.display = 'block';
    };
    dock.onclick = () => {
      panel.style.display = 'block';
      dock.style.display = 'none';
    };
    document.getElementById('ho-cloud-sync-close').onclick = closePanel;
    document.getElementById('ho-cloud-sync-now').onclick = syncOnce;
  }

  function startPolling() {
    if (timer) clearInterval(timer);
    timer = setInterval(() => {
      if (document.visibilityState !== 'hidden') syncOnce();
    }, POLL_MS);
  }

  window.addEventListener('focus', () => syncOnce());
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible') syncOnce();
  });

  makePanel();
  setState('正在连接共享书架…');
  syncOnce().finally(startPolling);
})();
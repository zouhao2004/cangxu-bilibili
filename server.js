#!/usr/bin/env node
/**
 * 藏序 · B站直连服务
 * 仅监听 127.0.0.1；Cookie 保存在本机 data/session.json，不上传到其他服务。
 * 仅使用 Node.js 内置模块，Node 18+ 可直接运行。
 */
'use strict';

const http = require('http');
const https = require('https');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { exec } = require('child_process');

const ROOT = __dirname;
const DATA_DIR = path.join(ROOT, 'data');
const IMAGE_DIR = path.join(DATA_DIR, 'covers');
const SESSION_FILE = path.join(DATA_DIR, 'session.json');
const START_PORT = Number(process.env.PORT || 4320);
const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';
const COOKIE_NAMES = new Set(['SESSDATA', 'bili_jct', 'DedeUserID', 'DedeUserID__ckMd5', 'sid', 'buvid3', 'buvid4']);

class AuthError extends Error {}
class BiliError extends Error {
  constructor(code, message) {
    const detail = code === -412 ? '请求过于频繁，请等待几分钟后再同步；应用已降低读取频率' : (message || '未知错误');
    super(`B站接口 ${code}: ${detail}`);
    this.code = code;
  }
}

function ensureDataDirs() {
  fs.mkdirSync(DATA_DIR, { recursive: true });
  fs.mkdirSync(IMAGE_DIR, { recursive: true });
}
function readSession() {
  try {
    const session = JSON.parse(fs.readFileSync(SESSION_FILE, 'utf8'));
    return session && session.cookies && session.cookies.SESSDATA ? session : null;
  } catch { return null; }
}
function writeSession(session) {
  ensureDataDirs();
  if (!session) {
    try { fs.unlinkSync(SESSION_FILE); } catch {}
    return;
  }
  fs.writeFileSync(SESSION_FILE, JSON.stringify(session, null, 2), { mode: 0o600 });
}
function cookieHeader() {
  const session = readSession();
  if (!session) return '';
  return Object.entries(session.cookies).filter(([name]) => COOKIE_NAMES.has(name)).map(([name, value]) => `${name}=${value}`).join('; ');
}
function requireSession() {
  const session = readSession();
  if (!session) throw new AuthError('尚未连接 B 站，请先扫码登录');
  return session;
}
function baseHeaders(withCookies = true) {
  const headers = {
    'User-Agent': UA,
    Accept: 'application/json, text/plain, */*',
    'Accept-Language': 'zh-CN,zh;q=0.9',
    Referer: 'https://www.bilibili.com/'
  };
  if (withCookies && cookieHeader()) headers.Cookie = cookieHeader();
  return headers;
}

function rawRequest(url, options = {}, redirects = 4) {
  return new Promise((resolve, reject) => {
    const target = new URL(url);
    const transport = target.protocol === 'http:' ? http : https;
    const body = options.body || null;
    const headers = { ...(options.headers || {}) };
    if (body) headers['Content-Length'] = Buffer.byteLength(body);
    const req = transport.request(target, { method: options.method || 'GET', headers }, res => {
      const location = res.headers.location;
      if ([301, 302, 303, 307, 308].includes(res.statusCode) && location && redirects > 0) {
        res.resume();
        return rawRequest(new URL(location, target).href, options, redirects - 1).then(resolve, reject);
      }
      const chunks = [];
      let size = 0;
      res.on('data', chunk => {
        size += chunk.length;
        if (size > 30 * 1024 * 1024) { req.destroy(new Error('响应超过 30MB')); return; }
        chunks.push(chunk);
      });
      res.on('end', () => resolve({ status: res.statusCode, headers: res.headers, body: Buffer.concat(chunks) }));
    });
    req.setTimeout(20000, () => req.destroy(new Error('请求超时')));
    req.on('error', reject);
    if (body) req.write(body);
    req.end();
  });
}
async function apiJson(url, options = {}) {
  const response = await rawRequest(url, options);
  const text = response.body.toString('utf8');
  let payload;
  try { payload = JSON.parse(text); }
  catch { throw new Error(`B站返回了非 JSON 内容（HTTP ${response.status}），请稍后重试`); }
  if (payload.code === -101) throw new AuthError('B站登录已过期，请重新扫码');
  return payload;
}
async function biliGet(base, params = {}) {
  const url = new URL(base);
  Object.entries(params).forEach(([key, value]) => url.searchParams.set(key, String(value)));
  const payload = await apiJson(url.href, { headers: baseHeaders() });
  if (payload.code !== 0) throw new BiliError(payload.code, payload.message);
  return payload.data;
}
async function biliPost(endpoint, params = {}) {
  const session = requireSession();
  const csrf = session.cookies.bili_jct;
  if (!csrf) throw new AuthError('登录信息缺少 bili_jct，请重新扫码登录');
  const body = new URLSearchParams({ ...params, csrf }).toString();
  const payload = await apiJson(`https://api.bilibili.com${endpoint}`, {
    method: 'POST',
    headers: { ...baseHeaders(), Origin: 'https://www.bilibili.com', 'Content-Type': 'application/x-www-form-urlencoded; charset=UTF-8' },
    body
  });
  if (payload.code !== 0) throw new BiliError(payload.code, payload.message);
  bootstrapCache.at = 0;
  return payload.data;
}

/* WBI 签名：收藏夹列表优先使用签名，失败时回退普通请求。 */
const MIXIN_TAB = [46,47,18,2,53,8,23,32,15,50,10,31,58,3,45,35,27,43,5,49,33,9,42,19,29,28,14,39,12,38,41,13,37,48,7,16,24,55,40,61,26,17,0,1,60,51,30,4,22,25,54,21,56,59,6,63,57,62,11,36,20,34,44,52];
let wbiCache = { at:0, img:'', sub:'' };
async function getWbiKeys() {
  if (wbiCache.img && Date.now() - wbiCache.at < 30 * 60 * 1000) return wbiCache;
  const data = await biliGet('https://api.bilibili.com/x/web-interface/nav');
  if (!data.wbi_img) throw new Error('无法获取 WBI 密钥');
  wbiCache = {
    at: Date.now(),
    img: data.wbi_img.img_url.split('/').pop().split('.')[0],
    sub: data.wbi_img.sub_url.split('/').pop().split('.')[0]
  };
  return wbiCache;
}
async function signedUrl(base, params) {
  const keys = await getWbiKeys();
  const mixin = MIXIN_TAB.map(index => (keys.img + keys.sub)[index]).join('').slice(0, 32);
  const all = { ...params, wts: Math.floor(Date.now() / 1000) };
  const query = Object.keys(all).sort().map(key => `${encodeURIComponent(key)}=${encodeURIComponent(String(all[key]).replace(/[!'()*]/g, ''))}`).join('&');
  return `${base}?${query}&w_rid=${crypto.createHash('md5').update(query + mixin).digest('hex')}`;
}

async function currentUser() {
  const data = await biliGet('https://api.bilibili.com/x/web-interface/nav');
  if (!data.isLogin) throw new AuthError('B站登录已过期，请重新扫码');
  if (data.wbi_img) {
    wbiCache = {
      at:Date.now(),
      img:data.wbi_img.img_url.split('/').pop().split('.')[0],
      sub:data.wbi_img.sub_url.split('/').pop().split('.')[0]
    };
  }
  return { mid:String(data.mid), uname:data.uname, face:data.face || '' };
}
async function fetchFolderList(mid) {
  const base = 'https://api.bilibili.com/x/v3/fav/folder/created/list-all';
  let data;
  try {
    const url = await signedUrl(base, { up_mid:mid, web_location:'333.1387' });
    const payload = await apiJson(url, { headers:baseHeaders() });
    if (payload.code !== 0) throw new BiliError(payload.code, payload.message);
    data = payload.data;
  } catch (error) {
    if (error instanceof AuthError) throw error;
    data = await biliGet(base, { up_mid:mid, web_location:'333.1387' });
  }
  const list = Array.isArray(data?.list) ? data.list : [];
  return list.map(folder => ({
    id:String(folder.id), fid:String(folder.fid || ''), title:folder.title || '未命名收藏夹',
    intro:folder.intro || '', attr:Number(folder.attr || 0), mediaCount:Number(folder.media_count || 0),
    isDefault:(Number(folder.attr || 0) & 2) === 0, privacy:Number(folder.attr || 0) & 1
  }));
}
function formatMedia(media, folderId) {
  const mediaId = String(media.id);
  const mediaType = Number(media.type || 2);
  const bvid = media.bvid || media.bv_id || '';
  return {
    id:`${folderId}-${mediaId}-${mediaType}`,
    mediaId, mediaType, folderId,
    title:media.title || '未命名视频', up:media.upper?.name || '未知 UP 主',
    description:media.intro || '', tags:[media.tname, media.type_name].filter(Boolean),
    durationSeconds:Number(media.duration || 0), favoriteTime:Number(media.fav_time || 0),
    width:Number(media.dimension?.width || media.width || 0), height:Number(media.dimension?.height || media.height || 0),
    bvid, url:bvid ? `https://www.bilibili.com/video/${bvid}` : '',
    cover:media.cover || '', invalid:Number(media.attr || 0) !== 0
  };
}
async function fetchFolderVideos(folder) {
  const videos = [];
  let page = 1;
  let hasMore = true;
  while (hasMore && page <= 100) {
    const data = await biliGet('https://api.bilibili.com/x/v3/fav/resource/list', {
      media_id:folder.id, pn:page, ps:20, keyword:'', order:'mtime', type:0, tid:0, platform:'web'
    });
    const medias = Array.isArray(data?.medias) ? data.medias : [];
    videos.push(...medias.map(media => formatMedia(media, folder.id)));
    hasMore = Boolean(data?.has_more) && medias.length > 0;
    page += 1;
    if (hasMore) await new Promise(resolve => setTimeout(resolve, 250));
  }
  return videos;
}
async function mapLimit(items, limit, worker) {
  const output = new Array(items.length);
  let cursor = 0;
  async function run() {
    while (cursor < items.length) {
      const index = cursor++;
      output[index] = await worker(items[index], index);
    }
  }
  await Promise.all(Array.from({ length:Math.min(limit, items.length) }, run));
  return output;
}
async function fetchBootstrapData() {
  const session = requireSession();
  const user = await currentUser();
  if (String(session.mid) !== String(user.mid)) {
    session.mid = user.mid; session.uname = user.uname; session.face = user.face; writeSession(session);
  }
  const allFolders = await fetchFolderList(user.mid);
  const defaultFolder = allFolders.find(folder => folder.isDefault) || allFolders.find(folder => folder.title === '默认收藏夹');
  if (!defaultFolder) throw new Error('没有识别到默认收藏夹');
  const ordered = [defaultFolder, ...allFolders.filter(folder => folder.id !== defaultFolder.id)];
  const results = await mapLimit(ordered, 1, async folder => {
    try { return { folder, videos:await fetchFolderVideos(folder) }; }
    catch (error) { return { folder, videos:[], error:error.message }; }
  });
  const defaultResult = results[0];
  if (defaultResult.error) throw new Error(`默认收藏夹读取失败：${defaultResult.error}`);
  const errors = results.filter(result => result.error).map(result => ({ folder:result.folder.title, message:result.error }));
  return {
    user,
    defaultFolder,
    folders:allFolders.filter(folder => folder.id !== defaultFolder.id),
    videos:results.flatMap(result => result.videos),
    errors,
    syncedAt:new Date().toISOString()
  };
}

const bootstrapCache = { at:0, data:null, promise:null };
async function bootstrap(force = false) {
  if (!force && bootstrapCache.data && Date.now() - bootstrapCache.at < 5 * 60 * 1000) return bootstrapCache.data;
  if (bootstrapCache.promise) return bootstrapCache.promise;
  bootstrapCache.promise = fetchBootstrapData()
    .then(data => { bootstrapCache.data = data; bootstrapCache.at = Date.now(); return data; })
    .finally(() => { bootstrapCache.promise = null; });
  return bootstrapCache.promise;
}

function parseSetCookies(headers) {
  const cookies = {};
  const lines = headers['set-cookie'] || [];
  for (const line of lines) {
    const match = line.match(/^([^=;\s]+)=([^;]*)/);
    if (match && COOKIE_NAMES.has(match[1])) cookies[match[1]] = match[2];
  }
  return cookies;
}
async function createQr() {
  const data = await biliGet('https://passport.bilibili.com/x/passport-login/web/qrcode/generate');
  if (!data?.qrcode_key || !data?.url) throw new Error('二维码生成失败');
  return { key:data.qrcode_key, url:data.url, expiresIn:180 };
}
async function pollQr(key) {
  if (!/^[a-f0-9]{32}$/i.test(key)) throw new Error('二维码 key 格式不正确');
  const url = `https://passport.bilibili.com/x/passport-login/web/qrcode/poll?qrcode_key=${encodeURIComponent(key)}`;
  const response = await rawRequest(url, { headers:baseHeaders(false) });
  const payload = JSON.parse(response.body.toString('utf8'));
  const data = payload.data || {};
  if (payload.code !== 0) throw new BiliError(payload.code, payload.message);
  if (data.code === 0) {
    const cookies = parseSetCookies(response.headers);
    if (data.url) {
      const loginUrl = new URL(data.url);
      for (const name of COOKIE_NAMES) {
        const value = loginUrl.searchParams.get(name);
        if (value && !cookies[name]) cookies[name] = value;
      }
    }
    if (!cookies.SESSDATA || !cookies.bili_jct) throw new Error('登录成功但未取得完整 Cookie，请重新扫码');
    const userResponse = await apiJson('https://api.bilibili.com/x/web-interface/nav', {
      headers:{ ...baseHeaders(false), Cookie:Object.entries(cookies).map(([name,value]) => `${name}=${value}`).join('; ') }
    });
    if (userResponse.code !== 0 || !userResponse.data?.isLogin) throw new AuthError('Cookie 校验失败，请重新扫码');
    const session = {
      cookies, mid:String(userResponse.data.mid), uname:userResponse.data.uname,
      face:userResponse.data.face || '', savedAt:Date.now()
    };
    writeSession(session);
    return { status:'success', user:{ mid:session.mid, uname:session.uname, face:session.face } };
  }
  if (data.code === 86090) return { status:'scanned', message:'已扫码，请在 B 站 App 中确认登录' };
  if (data.code === 86038) return { status:'expired', message:'二维码已失效，请刷新' };
  return { status:'waiting', message:'请使用 B 站 App 扫码' };
}

async function moveResources(body) {
  const session = requireSession();
  const target = String(body.target || '');
  const items = Array.isArray(body.items) ? body.items : [];
  if (!/^\d+$/.test(target) || !items.length || items.length > 1000) throw new Error('移动参数不正确');
  const groups = new Map();
  for (const item of items) {
    const mediaId = String(item.mediaId || '');
    const source = String(item.source || '');
    const type = Number(item.type || 2);
    if (!/^\d+$/.test(mediaId) || !/^\d+$/.test(source) || ![2,12,21].includes(type)) throw new Error('收藏内容参数不正确');
    if (source === target) continue;
    if (!groups.has(source)) groups.set(source, []);
    groups.get(source).push(`${mediaId}:${type}`);
  }
  let moved = 0;
  for (const [source, resources] of groups) {
    for (let index = 0; index < resources.length; index += 50) {
      const chunk = resources.slice(index, index + 50);
      await biliPost('/x/v3/fav/resource/move', {
        src_media_id:source, tar_media_id:target, mid:session.mid,
        resources:chunk.join(','), platform:'web'
      });
      moved += chunk.length;
      if (index + 50 < resources.length) await new Promise(resolve => setTimeout(resolve, 150));
    }
  }
  return { moved };
}

const IMAGE_TYPES = { 'image/jpeg':'jpg', 'image/png':'png', 'image/webp':'webp', 'image/gif':'gif', 'image/avif':'avif' };
async function serveImage(target, res) {
  const normalized = target.replace(/^http:/, 'https:');
  const url = new URL(normalized);
  if (!/^[a-z0-9-]+\.hdslb\.com$/i.test(url.hostname)) { res.writeHead(403); return res.end('forbidden'); }
  const base = path.join(IMAGE_DIR, crypto.createHash('sha1').update(normalized).digest('hex'));
  for (const ext of Object.values(IMAGE_TYPES)) {
    const file = `${base}.${ext}`;
    if (fs.existsSync(file)) {
      res.writeHead(200, { 'Content-Type':ext === 'jpg' ? 'image/jpeg' : `image/${ext}`, 'Cache-Control':'private, max-age=86400' });
      return fs.createReadStream(file).pipe(res);
    }
  }
  const response = await rawRequest(normalized, { headers:{ 'User-Agent':UA, Referer:'https://www.bilibili.com/', Accept:'image/avif,image/webp,image/*,*/*;q=0.8' } });
  if (response.status !== 200 || !response.body.length) { res.writeHead(404); return res.end('not found'); }
  const contentType = (response.headers['content-type'] || 'image/jpeg').split(';')[0];
  const ext = IMAGE_TYPES[contentType] || 'jpg';
  ensureDataDirs();
  try { fs.writeFileSync(`${base}.${ext}`, response.body); } catch {}
  res.writeHead(200, { 'Content-Type':contentType, 'Cache-Control':'private, max-age=86400' });
  res.end(response.body);
}

function json(res, status, payload) {
  res.writeHead(status, {
    'Content-Type':'application/json; charset=utf-8', 'Cache-Control':'no-store',
    'X-Content-Type-Options':'nosniff', 'Referrer-Policy':'no-referrer'
  });
  res.end(JSON.stringify(payload));
}
function readBody(req) {
  return new Promise((resolve, reject) => {
    let text = '';
    req.on('data', chunk => { text += chunk; if (text.length > 1024 * 1024) reject(new Error('请求体过大')); });
    req.on('end', () => { try { resolve(text ? JSON.parse(text) : {}); } catch { reject(new Error('JSON 格式不正确')); } });
    req.on('error', reject);
  });
}
function serveFile(res, filename, type) {
  res.writeHead(200, { 'Content-Type':type, 'Cache-Control':'no-cache', 'X-Content-Type-Options':'nosniff', 'Referrer-Policy':'no-referrer' });
  fs.createReadStream(path.join(ROOT, filename)).on('error', () => res.end()).pipe(res);
}

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, 'http://127.0.0.1');
  const pathname = url.pathname;
  try {
    const host = req.headers.host || '';
    if (!/^(127\.0\.0\.1|localhost):\d+$/i.test(host)) return json(res, 403, { ok:false, error:'仅允许本机访问' });
    if (req.headers.origin) {
      const origin = new URL(req.headers.origin);
      if (!['127.0.0.1', 'localhost'].includes(origin.hostname)) return json(res, 403, { ok:false, error:'跨域请求已拒绝' });
    }

    if (pathname === '/api/health') return json(res, 200, { ok:true, mode:'bilibili', version:'2.2.0' });
    if (pathname === '/api/status') {
      const session = readSession();
      return json(res, 200, { ok:true, login:Boolean(session), user:session ? { mid:session.mid, uname:session.uname, face:session.face } : null });
    }
    if (pathname === '/api/auth/qr/create' && req.method === 'POST') return json(res, 200, { ok:true, ...(await createQr()) });
    if (pathname === '/api/auth/qr/poll' && req.method === 'GET') return json(res, 200, { ok:true, ...(await pollQr(url.searchParams.get('key') || '')) });
    if (pathname === '/api/auth/logout' && req.method === 'POST') { writeSession(null); return json(res, 200, { ok:true }); }
    if (pathname === '/api/bootstrap' && req.method === 'GET') return json(res, 200, { ok:true, data:await bootstrap(url.searchParams.get('refresh') === '1') });
    if (pathname === '/api/move' && req.method === 'POST') return json(res, 200, { ok:true, data:await moveResources(await readBody(req)) });
    if (pathname === '/api/folders' && req.method === 'POST') {
      const body = await readBody(req);
      const title = String(body.title || '').trim();
      if (!title || title.length > 30) throw new Error('收藏夹名称不能为空，且不能超过 30 字');
      const data = await biliPost('/x/v3/fav/folder/add', { title, intro:String(body.intro || '').slice(0,200), privacy:1 });
      return json(res, 200, { ok:true, data });
    }
    const folderMatch = pathname.match(/^\/api\/folders\/(\d+)$/);
    if (folderMatch && req.method === 'PUT') {
      const body = await readBody(req);
      const title = String(body.title || '').trim();
      if (!title || title.length > 30) throw new Error('收藏夹名称不能为空，且不能超过 30 字');
      const data = await biliPost('/x/v3/fav/folder/edit', { media_id:folderMatch[1], title, intro:String(body.intro || '').slice(0,200), privacy:body.privacy ? 1 : 0 });
      return json(res, 200, { ok:true, data });
    }
    if (folderMatch && req.method === 'DELETE') {
      const data = await biliPost('/x/v3/fav/folder/del', { media_ids:folderMatch[1] });
      return json(res, 200, { ok:true, data });
    }
    if (pathname === '/api/img' && req.method === 'GET') return await serveImage(url.searchParams.get('u') || '', res);

    if ((req.method === 'GET' || req.method === 'HEAD') && (pathname === '/' || pathname === '/index.html')) return serveFile(res, 'index.html', 'text/html; charset=utf-8');
    if ((req.method === 'GET' || req.method === 'HEAD') && pathname === '/qrcode.min.js') return serveFile(res, 'qrcode.min.js', 'text/javascript; charset=utf-8');
    return json(res, 404, { ok:false, error:'Not Found' });
  } catch (error) {
    const status = error instanceof AuthError ? 401 : 502;
    json(res, status, { ok:false, authRequired:error instanceof AuthError, error:error.message || String(error) });
  }
});

function listen(port, retries = 12) {
  server.once('error', error => {
    if (error.code === 'EADDRINUSE' && retries > 0) setTimeout(() => listen(port + 1, retries - 1), 200);
    else { console.error('启动失败：', error.message); process.exit(1); }
  });
  server.listen(port, '127.0.0.1', () => {
    ensureDataDirs();
    const address = `http://127.0.0.1:${port}`;
    console.log(`\n  藏序 · B站直连版已启动\n  ${address}\n  Cookie 仅保存在本机 data/session.json\n  按 Ctrl+C 退出\n`);
    if (process.platform === 'win32' && !process.env.NO_OPEN) exec(`start "" "${address}"`, () => {});
  });
}
listen(START_PORT);

/**
 * Gopeed 夸克网盘免转存直链提取扩展
 * 接口口径对齐 quark-link 的 src/quark/api.rs 与 src/quark/constants.rs
 * 骨架参考 muyan556/gopeed-extension-quark (MIT)
 */
import superagent from 'superagent';

const USER_AGENT =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) ' +
  'quark-cloud-drive/2.5.20 Chrome/100.0.4896.160 Electron/18.3.5.12-a038f7b798 ' +
  'Safari/537.36 Channel/pckk_other_ch';

const API_BASE_URL = 'https://drive-pc.quark.cn';
const PAN_ORIGIN = 'https://pan.quark.cn';
const DOWNLOAD_REFERER = 'https://pan.quark.cn/';
const DEFAULT_PDIR_FID = '0';
const PAGE_SIZE = 50;
const MAX_PAGES = 200;
const API_STATUS_OK = 200;
const API_CODE_OK = 0;
const CODE_SESSION_EXPIRED = 31001;

const SHARE_TOKEN_URL = API_BASE_URL + '/1/clouddrive/share/sharepage/token?pr=ucpro&fr=pc';
const SHARE_DETAIL_URL = API_BASE_URL + '/1/clouddrive/share/sharepage/detail?pr=ucpro&fr=pc';
const DOWNLOAD_URL = API_BASE_URL + '/1/clouddrive/file/download?pr=ucpro&fr=pc&sys=win32&ve=3.23.2';

// 解析分享链接：短码、提取码、起始目录 fid（对齐 quark-link parse_share_text）
function parseShareUrl(url) {
  if (!url || typeof url !== 'string') throw new Error('无效的分享链接');
  const clean = url.replace(/\[.*?\]/g, '').trim();
  const marker = 'pan.quark.cn/s/';
  const pos = clean.toLowerCase().indexOf(marker);
  if (pos < 0) throw new Error('无法识别夸克分享链接');
  const rest = clean.slice(pos + marker.length);
  const idMatch = rest.match(/^([a-zA-Z0-9]+)/);
  if (!idMatch) throw new Error('无法识别夸克分享链接');
  const pwdId = idMatch[1];
  const tail = clean.slice(pos);

  let passcode = '';
  const pwMatch = tail.match(/[?&](?:pwd|password|pw)=([a-zA-Z0-9]{4,8})/i);
  if (pwMatch) passcode = pwMatch[1];
  if (!passcode) {
    for (const tag of ['提取码', '访问码', '密码']) {
      const idx = clean.indexOf(tag);
      if (idx >= 0) {
        const after = clean.slice(idx + tag.length).replace(/^[：:\s]+/, '');
        const m = after.match(/^([a-zA-Z0-9]{4,8})/);
        if (m) {
          passcode = m[1];
          break;
        }
      }
    }
  }

  const dirMatch = tail.match(/#\/list\/share\/([a-zA-Z0-9]+)/);
  const pdirFid = dirMatch ? dirMatch[1] : DEFAULT_PDIR_FID;
  return { pwdId: pwdId, passcode: passcode, pdirFid: pdirFid };
}

// Cookie 管理：扩展设置变化时同步到 storage；响应 Set-Cookie 合并 __puus/__pus
function getCookie() {
  const settingsCookie = ((gopeed.settings && gopeed.settings.cookie) || '').trim();
  const lastSettingsCookie = gopeed.storage.get('last_settings_cookie') || '';
  if (settingsCookie !== lastSettingsCookie) {
    gopeed.storage.set('quark_cookie', settingsCookie);
    gopeed.storage.set('last_settings_cookie', settingsCookie);
    gopeed.logger.debug('已同步扩展设置中的 Cookie');
  }
  return (gopeed.storage.get('quark_cookie') || '').trim();
}

function updateCookie(newCookie) {
  if (!newCookie) return;
  gopeed.storage.set('quark_cookie', newCookie);
  gopeed.logger.debug('Cookie 已更新');
}

function absorbSetCookie(response) {
  try {
    const headers = response.headers || {};
    const raw = headers['set-cookie'];
    const setCookies = Array.isArray(raw) ? raw : (raw ? [raw] : []);
    let parts = getCookie().split(';').map(function (s) { return s.trim(); }).filter(Boolean);
    let changed = false;
    for (const line of setCookies) {
      if (!line || typeof line !== 'string') continue;
      const pair = line.split(';')[0].trim();
      const eq = pair.indexOf('=');
      if (eq <= 0) continue;
      const name = pair.slice(0, eq).trim();
      if (name !== '__puus' && name !== '__pus') continue;
      const idx = parts.findIndex(function (p) { return p.split('=')[0].trim() === name; });
      if (idx >= 0) parts[idx] = pair;
      else parts.push(pair);
      changed = true;
    }
    if (changed) updateCookie(parts.join('; '));
  } catch (e) {
    gopeed.logger.debug('合并 Set-Cookie 失败：' + e.message);
  }
}

// 统一请求：串行、不自动重试（降低风控），先合并 Cookie 再判业务状态
async function requestApi(url, method, data, extraHeaders) {
  const cookie = getCookie();
  if (!cookie) throw new Error('未配置 Cookie，请在扩展设置中填入夸克 Cookie');
  const headers = {
    'Cookie': cookie,
    'User-Agent': USER_AGENT,
    'Content-Type': 'application/json;charset=UTF-8'
  };
  if (extraHeaders) Object.assign(headers, extraHeaders);
  try {
    let req = method === 'POST' ? superagent.post(url).send(data || {}) : superagent.get(url);
    const response = await req.set(headers).ok(function () { return true; });
    absorbSetCookie(response);
    const status = response.status;
    if (status >= 400) throw new Error('HTTP ' + status);
    let body;
    try {
      body = (response.body && typeof response.body === 'object') ? response.body : JSON.parse(response.text || '{}');
    } catch (e) {
      throw new Error('响应不是 JSON（HTTP ' + status + '）：' + (response.text || '').slice(0, 200));
    }
    if (body.status === CODE_SESSION_EXPIRED || body.code === CODE_SESSION_EXPIRED) {
      throw new Error('夸克登录态已失效，请重新复制 Cookie 到扩展设置');
    }
    return body;
  } catch (error) {
    const msg = error.message || String(error);
    if (msg.indexOf('夸克登录态已失效') >= 0 || msg.indexOf('未配置 Cookie') >= 0) throw error;
    throw new Error('网络请求失败：' + msg);
  }
}

// 1. 获取分享凭证 stoken
async function apiGetToken(pwdId, passcode) {
  const res = await requestApi(SHARE_TOKEN_URL, 'POST', {
    pwd_id: pwdId,
    passcode: passcode || '',
    support_visit_limit_private_share: true
  });
  if (res.status !== API_STATUS_OK && res.code !== API_CODE_OK) {
    throw new Error('获取分享凭证失败：' + (res.message || '服务端未给出原因'));
  }
  const data = res.data || {};
  if (!data.stoken) throw new Error('获取分享凭证失败：响应缺少 data.stoken');
  return { stoken: data.stoken, title: data.title || 'Quark_Download' };
}

// 2. 列起始目录这一层：自动翻页、按 fid 去重（对齐 quark-list_files）
async function apiListFiles(pwdId, stoken, pdirFid) {
  const all = [];
  const seen = {};
  for (let page = 1; page <= MAX_PAGES; page++) {
    const url = SHARE_DETAIL_URL
      + '&pwd_id=' + encodeURIComponent(pwdId)
      + '&stoken=' + encodeURIComponent(stoken)
      + '&pdir_fid=' + encodeURIComponent(pdirFid)
      + '&ver=2&force=0&_page=' + page + '&_size=' + PAGE_SIZE
      + '&_fetch_banner=0&_fetch_share=0&fetch_relate_conversation=0&_fetch_total=1'
      + '&_sort=file_type:asc,file_name:asc';
    const res = await requestApi(url, 'GET', null, {
      'Origin': PAN_ORIGIN,
      'Referer': DOWNLOAD_REFERER
    });
    if (res.status !== API_STATUS_OK && res.code !== API_CODE_OK) {
      throw new Error('获取分享文件列表失败：' + (res.message || '服务端未给出原因'));
    }
    const items = (res.data && res.data.list) || [];
    if (items.length === 0) break;
    const before = all.length;
    for (const item of items) {
      const key = item.fid ? item.fid : (item.pdir_fid + '/' + item.file_name);
      if (!seen[key]) {
        seen[key] = true;
        all.push({
          fid: item.fid || '',
          file_name: item.file_name || '',
          size: item.size || 0,
          dir: !!item.dir,
          share_fid_token: item.share_fid_token || item.fid_token || ''
        });
      }
    }
    if (all.length === before) break;
  }
  return all;
}

// 3. 免转存取链：一次只传一个 fid + fids_token，不写个人网盘
async function apiGetDownloadLink(pwdId, stoken, fid, fidToken) {
  const res = await requestApi(DOWNLOAD_URL, 'POST', {
    fids: [fid],
    fids_token: [fidToken],
    pwd_id: pwdId,
    stoken: stoken,
    speedup_session: '',
    token: ''
  }, { 'Referer': DOWNLOAD_REFERER });
  if (res.status !== API_STATUS_OK && res.code !== API_CODE_OK) {
    throw new Error('取直链失败：' + (res.message || '服务端未给出原因'));
  }
  const item = res.data && res.data[0];
  const url = item && item.download_url;
  if (!url) throw new Error('取直链失败：响应里没有 download_url');
  return {
    download_url: url,
    file_name: item.file_name || item.filename || '',
    cookie: getCookie()
  };
}

// onResolve：把起始目录这一层的文件展开成 Gopeed 下载任务
gopeed.events.onResolve(async function (ctx) {
  try {
    const settingsCookie = ((gopeed.settings && gopeed.settings.cookie) || '').trim();
    if (!settingsCookie) throw new Error('未配置 Cookie，请在扩展设置中填入夸克 Cookie');

    const parsed = parseShareUrl(ctx.req.url);
    gopeed.logger.info('=== 夸克免转存解析开始 ===');
    gopeed.logger.info('1. 正在获取分享凭证...');
    const tokenData = await apiGetToken(parsed.pwdId, parsed.passcode);
    gopeed.logger.info('2. 正在列起始目录（只列这一层，pdir_fid=' + parsed.pdirFid + '）...');
    const files = await apiListFiles(parsed.pwdId, tokenData.stoken, parsed.pdirFid);
    if (files.length === 0) throw new Error('起始目录为空，没有可取链的文件');

    const results = [];
    let skipped = 0;
    for (let i = 0; i < files.length; i++) {
      const file = files[i];
      if (file.dir) {
        skipped++;
        gopeed.logger.warn('跳过目录「' + file.file_name + '」：本扩展不展开子目录');
        continue;
      }
      try {
        const link = await apiGetDownloadLink(
          parsed.pwdId, tokenData.stoken, file.fid, file.share_fid_token
        );
        const name = link.file_name || file.file_name;
        results.push({
          name: name,
          size: file.size,
          req: {
            url: link.download_url,
            labels: {
              pwd_id: parsed.pwdId,
              stoken: tokenData.stoken,
              fid: file.fid,
              fid_token: file.share_fid_token
            },
            extra: {
              header: {
                'User-Agent': USER_AGENT,
                'Cookie': link.cookie,
                'Referer': DOWNLOAD_REFERER
              }
            }
          }
        });
        gopeed.logger.info('已取直链：' + name);
      } catch (err) {
        skipped++;
        gopeed.logger.error('第 ' + (i + 1) + ' 项「' + file.file_name + '」取链失败：' + err.message);
      }
    }

    if (results.length === 0) {
      throw new Error('没有成功获取到任何直链（跳过/失败 ' + skipped + ' 项）。请检查 Cookie 是否有效、链接是否仍可访问。');
    }
    let finalTitle = tokenData.title;
    if (skipped > 0) finalTitle += '（跳过 ' + skipped + ' 项）';
    ctx.res = { name: finalTitle, files: results };
    gopeed.logger.info('=== 解析完成：' + results.length + ' 个文件直链，跳过 ' + skipped + ' 项 ===');
  } catch (error) {
    gopeed.logger.error('致命错误：' + error.message);
    throw new MessageError(error.message);
  }
});

// onStart：下载开始前探测直链是否过期，过期就凭分享凭证免转存重取
gopeed.events.onStart(async function (ctx) {
  const meta = ctx.task && ctx.task.meta;
  const req = meta && meta.req;
  if (!req || !req.labels || !req.labels.fid) return;
  const labels = req.labels;
  if (!labels.pwd_id || !labels.stoken) return;
  gopeed.logger.debug('任务开始，检查下载直链是否过期...');
  try {
    const headers = (req.extra && req.extra.header) || {};
    const expired = await checkLinkExpire(req.url, headers);
    if (!expired) {
      gopeed.logger.debug('下载直链仍然有效');
      return;
    }
    gopeed.logger.debug('下载直链已过期，正在免转存重新取链...');
    const link = await apiGetDownloadLink(
      labels.pwd_id, labels.stoken, labels.fid, labels.fid_token || ''
    );
    req.url = link.download_url;
    if (req.extra && req.extra.header) {
      req.extra.header['Cookie'] = link.cookie;
      req.extra.header['User-Agent'] = USER_AGENT;
      req.extra.header['Referer'] = DOWNLOAD_REFERER;
    }
    gopeed.logger.debug('已换新的下载直链');
  } catch (error) {
    gopeed.logger.error('下载直链刷新失败：' + error.message);
  }
});

async function checkLinkExpire(url, headers) {
  try {
    const query = new URL(url).searchParams;
    const expires = query.get('Expires');
    if (expires && Date.now() < parseInt(expires, 10) * 1000) {
      const requestHeaders = { 'Range': 'bytes=0-0' };
      Object.assign(requestHeaders, headers || {});
      const response = await fetch(url, { method: 'GET', headers: requestHeaders });
      return response.status < 200 || response.status >= 400;
    }
  } catch (error) {
    gopeed.logger.warn('检查链接有效期时发生错误：' + error.message);
  }
  return true;
}

# 夸克网盘直链提取（免转存）— Gopeed 扩展

模仿 `muyan556/gopeed-extension-quark` 写成的 Gopeed（Go Speed）扩展，接口口径对齐本仓库 `quark-link` 的免转存取链实现。

**与参考插件的区别**：不把文件转存到自己的夸克网盘，不查配额、不轮询转存任务、不删除临时文件；直接凭分享凭证调 `file/download` 取直链，只列链接 `#/list/share/<fid>` 指定的起始目录这一层，不递归子目录。

## 安装

**方式一：仓库地址安装（推荐）**

在 Gopeed 扩展页点「从 URL 安装」，填入：`https://github.com/dccmmtop/GoSpeedQurakDownload`

**方式二：本地安装**

1. 打开 Gopeed →「扩展」页面；
2. 连续点击「安装」按钮 5 次开启开发者模式；
3. 点「安装本地扩展」，选择本目录（含 `manifest.json` 的那一层）。

## 配置 Cookie

本扩展**不内置扫码登录**，需要手填夸克登录态：

1. 浏览器无痕模式打开 `https://pan.quark.cn/` 并登录；
2. `F12` → Network → 刷新页面 → 找到任意 `list` 请求；
3. 复制 `Request Headers` 里整条 `Cookie` 值，粘贴到扩展设置「夸克 Cookie」并保存。

扩展会把每次响应 `Set-Cookie` 里的 `__puus` / `__pus` 自动合并进 Cookie 并持久化；Cookie 失效时重新复制即可。

## 用法

粘贴夸克分享链接创建下载任务（不要勾「直接下载」），支持：

- `https://pan.quark.cn/s/xxxxxxxxx`
- `https://pan.quark.cn/s/xxxxxxxxx?pwd=1234`
- 整段分享文案（含 `提取码：1234`）
- `https://pan.quark.cn/s/xxxxxxxxx#/list/share/folderid`（从该目录这一层开始）

`onResolve` 逐条免转存取链并生成 Gopeed 任务，每个任务自带当次合并后的 `Cookie`、业务 UA、`Referer: https://pan.quark.cn/`；`onStart` 在下载开始前检查直链 `Expires`，过期时自动重调免转存接口换新直链。

## 限制与排障

- Cookie 必须包含 `__pus` 与 `__puus`（未登录或只有游客 Cookie 会触发 23018 等限制）。
- 只列起始目录这一层，遇到子目录会跳过；把链接定位到文件所在那一层即可。
- 裸直链会被夸克 CDN 以 412 拒绝，任务已带齐请求头，不要手动删掉。
- 报错 `31001` 是登录态失效，重新复制 Cookie；`23018` / `21001` 等直接透传服务端原因，本扩展不做转存回退。
- 日志位置：Gopeed 的 `storage/logs/extension.log`，条目带 `[quark-link@quark-direct]` 前缀。

## 构建

```bash
npm install
npm run build
```

产物为 `dist/index.js`，`manifest.json` 的入口即指向它。

## 免责声明

夸克接口并非官方公开接口，基于抓包与开源项目整理，可能随平台策略调整失效。请仅用于访问自己有合法权限的分享内容。图标与构建骨架复用自 `muyan556/gopeed-extension-quark`（MIT License）。

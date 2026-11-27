# 飞牛下载助手 · fnOS Download

[![test](https://github.com/ntzlh/fnos-download-extension/actions/workflows/test.yml/badge.svg)](https://github.com/ntzlh/fnos-download-extension/actions/workflows/test.yml)

把浏览器里的网页链接、磁力链接、ed2k 链接一键发送到**局域网内飞牛 fnOS 自带的「下载」**，并直接保存到你指定的目录。交互方式类似群晖的 *Download Station* 浏览器插件，但走的是飞牛原生的 WebSocket API，不需要在 NAS 上装任何额外服务。

![icon](icons/icon128.png)

## 界面

<p align="center">
  <img src="docs/screenshots/popup.jpg" width="380" alt="弹窗：发送页面、选择目录、查看任务">
  <img src="docs/screenshots/options.jpg" width="600" alt="设置页：连接、默认目录、诊断日志">
</p>

## 功能

- **一键发送**：弹窗发送当前页面，或粘贴任意链接发送
- **右键菜单**：链接上右键「发送链接到飞牛下载」，页面上右键发送本页，选中文字发送其中的链接
- **指定目录**：内置目录浏览器，直接浏览 NAS 上的存储空间选目录；每个链接都下到你选的位置
- **任务面板**：在弹窗里查看进度、速度、大小，支持暂停 / 继续 / 重试 / 删除
- **快捷键**：`Alt+Shift+F` 打开弹窗
- **系统通知**：发送成功或失败时提示
- **纯本地**：只连你配置的 NAS，没有任何中转或第三方服务
- **权限克制**：不申请「读取所有网站数据」权限，只通过 WebSocket 直连 NAS

## 安装

### 方式一：加载已解压的扩展（推荐）

1. 从 [Releases](https://github.com/ntzlh/fnos-download-extension/releases/latest) 下载最新的 `fnos-download-extension-v*.zip`，或直接使用本目录
2. 打开 Chrome，地址栏输入 `chrome://extensions`
3. 右上角打开「开发者模式」
4. 点「加载已解压的扩展程序」，选择包含 `manifest.json` 的文件夹
5. 把「飞牛下载助手」固定到工具栏

> Edge 同样适用：`edge://extensions` → 开发者模式 → 加载解压缩的扩展。

## 配置

1. 点击工具栏图标 → 「设置」（或右键图标 → 选项）
2. 填写：
   - **地址**：NAS 的局域网 IP 或主机名，如 `192.168.1.4`
   - **端口**：HTTP 默认 `5666`，HTTPS 默认 `5667`
   - **用户名 / 密码**：飞牛账号。建议新建一个**普通账号**专供下载使用
3. 点「测试连接」，应显示主机名、系统版本和默认下载目录
4. 在「默认保存目录」里点「浏览」，选择下载位置，例如 `/vol1/1000/downloads`
5. 保存

> 保存目录必须**已存在**且当前账号有写权限。首次可以先用飞牛「下载」应用里显示的默认目录。

## 使用

| 场景 | 操作 |
| --- | --- |
| 发送当前网页 | 点图标 → 「发送本页到飞牛」 |
| 发送某个链接 | 在链接上右键 → 「发送链接到飞牛下载」 |
| 发送磁力 / ed2k | 选中链接文字右键，或粘贴到弹窗输入框 |
| 临时换目录 | 弹窗里点「保存到」那一行，选完即生效 |
| 管理任务 | 弹窗下方任务列表，悬停显示操作按钮 |

支持的链接：`http`、`https`、`ftp`、`ftps`、`magnet`、`ed2k`、`thunder`。

> 删除任务默认**不删除已下载的文件**。

## 工作原理

插件直接模拟飞牛 Web 端的 WebSocket 协议（`ws://<nas>:5666/websocket?type=main`）：

1. `util.crypto.getRSAPub` 取服务器 RSA 公钥和会话 `si`
2. 用随机 AES-256 密钥加密 `user.login`，再用 RSA（PKCS#1 v1.5）加密 AES 密钥后发送
3. 用返回的 `secret` 派生 HMAC-SHA256 密钥，之后每个请求前拼接签名
4. 调用 `appcgi.downloadcenter.task.addUris` 添加下载任务，`outputDir` 即保存目录
5. `file.ls` 用于浏览目录，`appcgi.downloadcenter.task.*` 用于任务查询和操作

更完整的接口说明见 [docs/API-NOTES.md](docs/API-NOTES.md)。

## 安全与隐私

- 插件只连接你在设置里填写的 NAS 地址，不向任何第三方发送数据。
- 只申请 `storage`、`contextMenus`、`notifications`、`activeTab` 四个权限；**不申请**全站访问权限，也没有任何内容脚本。
- **密码**默认保存在 `chrome.storage.local`（本机浏览器配置目录），以便自动重连；取消「记住密码」后只保存在当前浏览器会话的内存里。
- 登录成功后还会保存飞牛的 `token` / `secret` 用于免密恢复会话，可在设置里「清除登录状态」。
- 密码在浏览器本地是明文存储的（Chrome 扩展的通用限制），建议使用**专用普通账号**，不要用管理员账号。
- 诊断日志会把 `password` / `token` / `secret` 等字段打码。

## 常见问题

**连接被拒绝 / 超时**
确认 NAS 已开机、IP 和端口正确、电脑与 NAS 在同一局域网；飞牛默认 HTTP 端口 `5666`。

**HTTPS 连接失败（自签证书）**
先在浏览器直接打开 `https://<nas>:5667`，接受/信任证书后再试；或者直接使用 HTTP `5666`。

**提示需要登录 / 密码错误**
点弹窗里的「输入密码」重试；若账号改过密码，到设置里重新填写。飞牛账号连续输错可能触发风控。

**账号开了两步验证**
暂不支持两步验证登录。建议在飞牛里新建一个不开两步验证的普通账号，专用于下载。

**发送失败，错误码 100010002 / 100010003**
保存目录为空或不存在。重新在弹窗里选择目录；目录需要先在飞牛里创建好。

**任务列表显示「格式无法识别」**
不同 fnOS 版本的任务字段略有差异，插件做了兼容解析，但个别版本仍可能识别不了。这不影响发送下载；欢迎把设置页的「诊断日志」反馈出来。

**FN Connect 外网访问能用吗？**
不能。插件只支持局域网直连（`http://IP:5666` 或 `https://IP:5667`），不支持飞牛中继域名。

## 兼容性

- Chrome / Edge / 其他 Chromium 116+
- 面向 fnOS 1.x 开发；更早版本可能缺少 `task.addUris`，可在设置页看诊断日志确认

## 开发

```bash
npm ci               # 仅测试需要（ws）
npm test             # 协议 + 后台消息流测试（使用内置 mock fnOS）
npm run package      # 生成 dist/fnos-download-extension-v1.0.0.zip
python3 tools/make_icons.py   # 重新生成图标
```

目录结构：

```
manifest.json
src/
  background.js          # service worker：连接、右键菜单、消息路由
  popup.html/js/css      # 弹窗
  options.html/js/css    # 设置页
  common/settings.js     # 配置与凭据存储
  fnos/                  # 协议实现（无 UI 依赖，可在 Node 中测试）
    client.js            # WebSocket 客户端、登录、签名、心跳
    crypto.js            # AES / HMAC / 登录帧
    rsa.js               # RSA PKCS#1 v1.5（BigInt 实现）
    api.js               # 下载中心 + 文件浏览
    errors.js            # 错误码
  ui/                    # 共享样式、图标、目录浏览器
tests/                   # mock fnOS + 协议/后台测试
tools/                   # 图标生成、打包
```

### 测试说明

`tests/mock-server.mjs` 模拟了飞牛的 WebSocket 握手、RSA/AES 登录、HMAC 校验、下载任务接口。测试会验证：

- RSA PKCS#1 v1.5 加密可被 OpenSSL 正确解密
- 登录 → 签名请求 → 添加磁力任务 → 查询任务 → 目录浏览 → 暂停任务
- token 免密恢复、token 过期回退、两步验证识别
- 后台消息流、日志脱敏、修改地址后清除登录状态

## 已知限制

- 只支持一个 NAS / 一个账号
- 不支持两步验证
- 不接管浏览器自带的下载（需要额外抓取 Cookie/鉴权，暂不做）
- 任务暂停/删除的参数名在不同 fnOS 版本间可能有差异，插件会依次尝试常见写法

## License

MIT

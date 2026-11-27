# fnOS 接口笔记

这份笔记记录插件用到的飞牛 Web API 细节，方便后续维护。协议来自社区抓包/逆向项目（见文末），不是飞牛官方文档；不同系统版本可能有细微差异。

## 通信方式

- 地址：`ws://<host>:5666/websocket?type=main`（HTTPS 为 `wss://<host>:5667/...`）
- 每条消息是一个 JSON 文本帧
- 登录后，每条请求前要拼接签名：`base64(HMAC-SHA256(key, json)) + json`
- 心跳：每 30 秒发送 `{"req":"ping"}`，服务端回 `{"res":"pong"}`

## 握手

```json
{"req":"util.crypto.getRSAPub","reqid":"..."}
```

响应：

```json
{"pub":"-----BEGIN PUBLIC KEY-----\n...","si":"72057757246685317","result":"succ","reqid":"..."}
```

`si` 是本次连接的会话 ID，登录时必须带上。

## 登录

1. 生成 32 字节随机 AES 密钥、16 字节 IV。
2. 把登录 JSON 用 AES-256-CBC（PKCS#7）加密，Base64 得到 `aes`。
3. 用服务器 RSA 公钥以 **PKCS#1 v1.5** 加密 AES 密钥，Base64 得到 `rsa`。
4. 发送：

```json
{
  "req": "encrypted",
  "iv": "<base64(iv)>",
  "rsa": "<base64(rsa_encrypt(aes_key))>",
  "aes": "<base64(aes_encrypt(login_json))>"
}
```

登录 JSON 明文：

```json
{
  "reqid": "...",
  "user": "admin",
  "password": "***",
  "stay": true,
  "deviceType": "Browser",
  "deviceName": "Chrome Extension",
  "did": "<device id>",
  "req": "user.login",
  "si": "<si>"
}
```

成功响应包含 `uid`、`admin`、`token`、`longToken`、`secret`、`backId`。其中 `secret` 是用同一把 AES 密钥/IV 加密的 **HMAC 原始密钥字节**。

客户端处理方式：

```text
raw  = AES-CBC-Decrypt(secret, aesKey, iv)   // 32 字节原始密钥
sign = base64(raw)                            // 之后签名时再 base64 解码
```

WebCrypto 不支持 RSA PKCS#1 v1.5 加密，所以 `src/fnos/rsa.js` 用 BigInt 自己做了编码和模幂运算。

## 请求签名

```text
json = JSON.stringify({...字段, req, reqid})   // 无空格
sig  = base64(HMAC-SHA256(base64_decode(secret), utf8(json)))
frame = sig + json
```

`util.crypto.getRSAPub`、`util.getSI`、`encrypted` 这三种请求不需要签名。

> 签名必须覆盖实际发送的字节；字段顺序不重要，但签名用的字符串要和发出的 JSON 完全一致。

## 下载中心

### 添加任务

```json
{
  "req": "appcgi.downloadcenter.task.addUris",
  "reqid": "...",
  "uris": ["https://example.com/a.iso"],
  "outputDir": "/vol1/1000/downloads"
}
```

`outputDir` 是 NAS 上的绝对路径（`/vol{存储空间}/{用户}/子目录`），目录必须已存在且有写权限。

社区实现里也有单数 `uri` 的写法，插件会依次尝试 `uris` → `uri` → `urls`，只有返回「参数错误」时才换下一种。

### 任务列表

```json
{"req":"appcgi.downloadcenter.task.query","reqid":"...","init_flag":true,"state_filter":65535}
```

响应示例：

```json
{"tasks":[{"id":42,"name":"a.iso","progress":0.42,"state":1,"size":4000000000,"downloaded":1680000000,"speed":12500000}],"result":"succ","reqid":"..."}
```

不同版本字段名不完全一致，`src/fnos/api.js` 会兼容 `tasks/list/items`、`progress/percent`、`state/status` 等常见写法。

### 任务操作

| 操作 | req |
| --- | --- |
| 暂停 | `appcgi.downloadcenter.task.pause` |
| 继续 | `appcgi.downloadcenter.task.resume` |
| 重试 | `appcgi.downloadcenter.task.retry` |
| 删除 | `appcgi.downloadcenter.task.delete` |

任务 ID 参数名同样存在版本差异，插件依次尝试 `taskIds` → `task_ids` → `ids` → `id`。

### 默认目录

```json
{"req":"appcgi.downloadcenter.config.getDefaultSaveDir","reqid":"..."}
```

响应里通常有 `dir` 或 `path` 字段。

## 文件浏览

```json
{"req":"file.ls","reqid":"...","path":"vol1/1000/downloads"}
```

- 需要签名
- `path` 不带开头的 `/`，格式为 `vol{存储空间id}/{用户uid}/子目录`
- `path: null` 表示用户根目录
- 响应 `files[]` 中 `dir: 1` 表示文件夹

存储空间列表：

```json
{"req":"stor.getUserStorage","reqid":"...","spaceInfo":true,"storInfo":true,"quotaInfo":true}
```

## 错误码（节选）

| errno | 含义 |
| --- | --- |
| 4224 | 没有登录 |
| 8192 | 参数错误 |
| 4100 | 文件或目录不存在 |
| 4112 | 目标路径不是目录 |
| 4352 | 权限不足 |
| 65534 | 验签失败 |
| 131072 | 用户名或密码错误 |
| 135168 | 登录凭证无效 |
| 100010001 | 添加任务失败 |
| 100010002 | 请求缺少 outputDir |
| 100010003 | 拷贝目录不存在 |
| 100010008 | 重复任务 |
| 100010012 | 任务不存在 |

## 参考

- [fnOS Web API 文档](https://fnosp.github.io/fnnas-api/)（社区）
- [FNOSP/fnnas-api](https://github.com/FNOSP/fnnas-api)
- [fnos npm SDK](https://www.npmjs.com/package/fnos)
- [fnos-mcp](https://github.com/Muwei-TA/fnos-mcp)（trim-cli 封装，含 `download add-uri` 命令）

飞牛官方没有公开这套协议，接口可能随版本变化。遇到兼容性问题时，设置页的「诊断日志」会记录实际收发的帧。

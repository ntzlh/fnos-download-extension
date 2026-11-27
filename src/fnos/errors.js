/**
 * Error codes and messages for the fnOS WebSocket API.
 * Codes are taken from the public fnOS Web API documentation.
 */

export const ERRNO_MESSAGES = {
  4096: '系统内部错误',
  4097: '系统繁忙，请稍后重试',
  4100: '文件或目录不存在',
  4101: '无效的文件名或路径',
  4103: '存储空间不存在或未挂载',
  4112: '目标路径不是目录',
  4121: '文件系统只读',
  4224: '尚未登录，请重新登录',
  4352: '权限不足',
  4386: '可用容量不足',
  8192: '参数错误',
  131072: '用户名或密码错误',
  131073: '用户名不存在',
  135168: '登录凭证无效或已过期',
  37120: '下载任务出错',
  65280: '无效的操作',
  65281: '无权限操作',
  65296: '任务已存在',
  65534: '请求签名校验失败',
  65535: '未知错误',
  100000001: '操作太频繁，请稍后再试',
  100000002: '参数错误',
  84934657: '无效的任务 ID',
  100010001: '添加下载任务失败',
  100010002: '请求缺少保存目录（outputDir）',
  100010003: '保存目录不存在',
  100010005: '保存目录无法写入',
  100010006: '磁盘空间不足',
  100010007: '请求缺少任务 ID 参数',
  100010008: '任务已存在（重复添加）',
  100010012: '任务不存在',
};

export function errnoMessage(errno, fallback) {
  if (errno == null) return fallback || '未知错误';
  return ERRNO_MESSAGES[errno] || fallback || `飞牛返回错误码 ${errno}`;
}

/** Error thrown for protocol-level failures (errno present in the response). */
export class FnosApiError extends Error {
  constructor(message, { errno = null, req = null, raw = null } = {}) {
    super(message);
    this.name = 'FnosApiError';
    this.errno = errno;
    this.req = req;
    this.raw = raw;
  }
}

/** Error that means "credentials must be re-entered". */
export class AuthRequiredError extends Error {
  constructor(message = '需要重新登录') {
    super(message);
    this.name = 'AuthRequiredError';
    this.code = 'AUTH_REQUIRED';
  }
}

/** Error that means "the extension has not been configured yet". */
export class NotConfiguredError extends Error {
  constructor(message = '请先在设置中配置飞牛 NAS 地址和账号') {
    super(message);
    this.name = 'NotConfiguredError';
    this.code = 'NOT_CONFIGURED';
  }
}

/** Error for two-factor protected accounts (not supported by the extension yet). */
export class TwoFactorRequiredError extends Error {
  constructor(message = '该账号启用了两步验证') {
    super(message);
    this.name = 'TwoFactorRequiredError';
    this.code = 'TWO_FACTOR_REQUIRED';
  }
}

export function isAuthErrno(errno) {
  return errno === 4224 || errno === 135168 || errno === 65534;
}

export function describeNetworkError(error, url) {
  const text = String(error && error.message ? error.message : error);
  if (/certificate|SSL|TLS|self.signed/i.test(text)) {
    return `无法建立安全连接：证书不被信任。请先在浏览器打开 ${url} 并信任证书，或改用 HTTP 端口（默认 5666）。`;
  }
  if (/refused|ECONNREFUSED/i.test(text)) {
    return `连接被拒绝：请确认飞牛 NAS 已开机、地址端口正确，且防火墙允许访问 ${url}。`;
  }
  if (/timeout|timed out/i.test(text)) {
    return `连接超时：请确认电脑与飞牛 NAS 在同一局域网，且地址端口正确。`;
  }
  if (/ENOTFOUND|getaddrinfo|Name or service not known/i.test(text)) {
    return `找不到主机：请检查地址是否填写正确。`;
  }
  if (/无法建立 WebSocket/i.test(text)) {
    return `无法连接 ${url}：请确认 NAS 已开机、地址和端口正确，并与电脑处于同一局域网。`;
  }
  return `连接失败：${text}`;
}

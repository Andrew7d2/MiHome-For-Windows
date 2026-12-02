import type { Device } from './types';
export function specStatusText(issue: Device['specIssue']): string {
  switch (issue) {
    case 'unsupported':
      return '此型号暂无公开的设备功能规格，暂时无法在这里控制。';
    case 'temporary':
      return '设备功能暂时加载失败，请检查网络并稍后刷新。';
    case 'invalid':
      return '设备返回的功能规格异常，请稍后刷新。';
    case 'auth':
      return '登录状态暂不可用，请重新连接账号后刷新。';
    case 'empty':
      return '此设备的公开规格暂未提供可用的控制或读数。';
    default:
      return '设备功能尚未加载，请刷新重试。';
  }
}

import { useState } from 'react';
import type { DeviceDiagnostic } from '../../shared/diagnostics';
import { bridge } from '../bridge';
import { errorMessage } from '../../shared/errors';

export function DeviceDiagnostics({ did }: { did: string }) {
  const [report, setReport] = useState<DeviceDiagnostic>();
  const [error, setError] = useState('');
  const load = () =>
    void bridge
      .diagnostics(did)
      .then(setReport)
      .catch((e) => setError(errorMessage(e)));
  return (
    <details
      className="device-diagnostics"
      onToggle={(e) => {
        if (e.currentTarget.open) load();
      }}
    >
      <summary>高级诊断</summary>
      <p className="muted">报告不包含账号、设备标识、家庭名称、地址、密钥或属性值。</p>
      {error && <p role="alert">{error}</p>}
      {report && (
        <>
          <dl>
            <dt>型号</dt>
            <dd>{report.model}</dd>
            <dt>最近读取路径</dt>
            <dd>
              {report.communication.route === 'unknown'
                ? '尚无通信记录'
                : report.communication.route}
            </dd>
            <dt>最后响应</dt>
            <dd>
              {report.communication.respondedAt
                ? new Date(report.communication.respondedAt).toLocaleString()
                : '—'}
            </dd>
            <dt>错误类型</dt>
            <dd>
              {(
                {
                  auth: '登录失效',
                  network: '网络异常',
                  timeout: '响应超时',
                  device: '设备拒绝读取',
                  response: '响应异常',
                  unsupported: '暂无公开规格',
                  validation: '参数无效',
                  temporary: '暂时无法读取规格',
                  invalid: '规格异常',
                  empty: '规格为空',
                } as Record<string, string>
              )[report.communication.error ?? report.specIssue ?? ''] ?? '无'}
            </dd>
          </dl>
          <div className="diagnostic-table">
            <table>
              <thead>
                <tr>
                  <th>服务 / 属性</th>
                  <th>名称</th>
                  <th>能力</th>
                  <th>读数</th>
                </tr>
              </thead>
              <tbody>
                {report.properties.map((p) => (
                  <tr key={`${p.siid}.${p.piid}`}>
                    <td>
                      {p.siid} / {p.piid}
                    </td>
                    <td>{p.name}</td>
                    <td>
                      {p.access
                        .map((a) => ({ read: '读', write: '写', notify: '通知' })[a] ?? a)
                        .join('、')}
                    </td>
                    <td
                      title={
                        p.updatedAt
                          ? `最近成功读取 ${new Date(p.updatedAt).toLocaleString()}`
                          : undefined
                      }
                    >
                      {!report.online
                        ? '离线'
                        : {
                            ok: '已确认',
                            stale: '上次读数',
                            unavailable: report.communication.error ? '读取失败' : '状态未知',
                          }[p.status]}
                      {p.updatedAt && (
                        <small> · {new Date(p.updatedAt).toLocaleTimeString()}</small>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <div className="data-tools">
            <button className="button secondary small" onClick={load}>
              刷新诊断
            </button>
            <button
              className="button secondary small"
              onClick={() =>
                void bridge.exportDiagnostics(did).catch((e) => setError(errorMessage(e)))
              }
            >
              导出脱敏报告
            </button>
          </div>
        </>
      )}
    </details>
  );
}

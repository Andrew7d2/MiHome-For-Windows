import { Bell, Layers, RefreshCw } from 'lucide-react';
import type { Device, HomeMessage } from '../../shared/types';
import { Empty, KindIcon, SectionHeading } from './ui';

export function CloudMessages({
  homeName,
  messages,
  busy,
  error,
  onRefresh,
  devices,
}: {
  homeName: string;
  messages: HomeMessage[];
  busy: boolean;
  error: string;
  onRefresh: () => void;
  devices: Device[];
}) {
  return (
    <section className="panel cloud-messages">
      <SectionHeading
        title="米家通知"
        subtitle={`${homeName} · ${messages.length} 条通知 · ${messages.filter((message) => message.read === false).length} 条未读`}
      >
        <button className="button secondary small" disabled={busy} onClick={onRefresh}>
          <RefreshCw size={14} className={busy ? 'spinning' : ''} />
          刷新通知
        </button>
      </SectionHeading>
      {error && (
        <p role="alert" className="inline-error">
          通知暂未同步：{error}
        </p>
      )}
      {busy && !messages.length ? (
        <div className="history-loading">
          <span className="loader" />
          正在读取当前家庭的通知…
        </div>
      ) : messages.length ? (
        <div className="message-list">
          {messages.map((message) => {
            const device = devices.find((device) => device.did === message.deviceId);
            return (
              <article key={message.id} className={`message-row ${message.level}`}>
                <span className={`notice-icon ${message.read === false ? 'unread' : ''}`}>
                  {device ? (
                    <KindIcon kind={device.kind} device={device} />
                  ) : message.category === '场景日志' ? (
                    <Layers size={22} />
                  ) : (
                    <Bell size={22} />
                  )}
                </span>
                <div>
                  <small>
                    {message.category}
                    {device ? ` · ${device.roomName}` : ''}
                  </small>
                  <h3>{message.title}</h3>
                  <p>{message.body}</p>
                  <small>{new Date(message.at).toLocaleString('zh-CN')}</small>
                </div>
                {message.read === false && <span className="unread-dot" aria-label="未读" />}
              </article>
            );
          })}
        </div>
      ) : (
        !error && (
          <Empty
            icon={Bell}
            title="当前家庭暂无米家通知"
            body="显示米家云端返回的设备提醒与场景日志。"
          />
        )
      )}
      <p className="data-footnote">
        这里只显示当前家庭。阅读此页面不会自动修改米家 App 的已读状态。
      </p>
    </section>
  );
}

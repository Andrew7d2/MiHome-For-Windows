import { DataTools } from '../components/DataTools';
import { EnvironmentOverview } from '../components/EnvironmentOverview';
import { EnvironmentTrends } from '../components/EnvironmentTrends';
import type { PageContext } from './types';

export default function EnvironmentPage({
  connected,
  devices,
  history,
  historyBusy,
  historyDays,
  setHistoryDays,
  disconnected,
}: Pick<
  PageContext,
  | 'connected'
  | 'devices'
  | 'history'
  | 'historyBusy'
  | 'historyDays'
  | 'setHistoryDays'
  | 'disconnected'
>) {
  return connected ? (
    <>
      <div className="page-intro">
        <h2>家的舒适，看得见</h2>
        <p>环境读数来自设备当前可读取的属性。</p>
      </div>
      <DataTools kind="environment" />
      <EnvironmentOverview devices={devices} />
      <EnvironmentTrends
        devices={devices}
        history={history}
        busy={historyBusy}
        days={historyDays}
        onDays={setHistoryDays}
      />
    </>
  ) : (
    <section className="panel">{disconnected}</section>
  );
}

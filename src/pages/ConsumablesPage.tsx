import { MaintenancePanel } from '../components/MaintenancePanel';
import type { PageContext } from './types';

export default function ConsumablesPage({
  connected,
  devices,
  openDevice,
  disconnected,
}: Pick<PageContext, 'connected' | 'devices' | 'openDevice' | 'disconnected'>) {
  return connected ? (
    <>
      <div className="page-intro">
        <h2>让设备保持好状态</h2>
        <p>电池电量与耗材寿命，分别查看，一目了然。</p>
      </div>
      <MaintenancePanel devices={devices} onOpen={openDevice} battery />
      <MaintenancePanel devices={devices} onOpen={openDevice} />
      <p className="data-footnote">
        暂不可读表示设备未返回读数；上次读数会标明时间。点击设备查看详情。
      </p>
    </>
  ) : (
    <section className="panel">{disconnected}</section>
  );
}

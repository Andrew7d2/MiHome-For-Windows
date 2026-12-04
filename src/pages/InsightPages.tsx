import { DataTools } from '../components/DataTools';
import { EnvironmentOverview } from '../components/EnvironmentOverview';
import { EnvironmentTrends } from '../components/EnvironmentTrends';
import { EnergyDashboard } from '../components/EnergyDashboard';
import { EnergyTrends } from '../components/EnergyTrends';
import { MaintenancePanel } from '../components/MaintenancePanel';
import type { PageContext } from './types';
import { orderScope } from '../../shared/device-ui';
import { tariffCaveat } from '../../shared/tariff';
import { EnergyPeriods } from '../components/EnergyPeriods';
import type { Settings } from '../../shared/types';

export function EnvironmentPage({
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

export function EnergyPage({
  snapshot,
  connected,
  devices,
  history,
  historyBusy,
  dailyEnergy,
  energyBusy,
  energyError,
  historyDays,
  setHistoryDays,
  openDevice,
  onEnergyOrder,
  orderBusy,
  saveSettings,
  disconnected,
}: Pick<
  PageContext,
  | 'snapshot'
  | 'connected'
  | 'devices'
  | 'history'
  | 'historyBusy'
  | 'dailyEnergy'
  | 'energyBusy'
  | 'energyError'
  | 'historyDays'
  | 'setHistoryDays'
  | 'openDevice'
  | 'onEnergyOrder'
  | 'orderBusy'
  | 'disconnected'
> & { saveSettings: (settings: Settings) => Promise<void> }) {
  return connected ? (
    <>
      <div className="page-intro">
        <h2>每一度电，都心中有数</h2>
        <p>
          查看设备的功率和用电量，电池状态可在耗材页查看。
          {tariffCaveat(snapshot.settings.electricityTariff)}
        </p>
      </div>
      <DataTools kind="energy" />
      {energyError && (
        <p className="inline-error" role="alert">
          用电记录暂未读取：{energyError}
        </p>
      )}
      <EnergyDashboard
        devices={devices}
        history={history}
        daily={dailyEnergy}
        busy={energyBusy}
        price={snapshot.settings.electricityPrice}
        tariff={snapshot.settings.electricityTariff}
        scope={orderScope(snapshot)}
        onOpen={openDevice}
        order={snapshot.settings.energyOrders?.[orderScope(snapshot)] ?? []}
        onOrder={onEnergyOrder}
        orderBusy={orderBusy}
      >
        <EnergyTrends
          daily={dailyEnergy}
          energyBusy={energyBusy}
          history={history}
          busy={historyBusy}
          days={historyDays}
          onDays={setHistoryDays}
          devices={devices}
          price={snapshot.settings.electricityPrice}
          tariff={snapshot.settings.electricityTariff}
          scope={orderScope(snapshot)}
        />
      </EnergyDashboard>
      <EnergyPeriods
        key={orderScope(snapshot)}
        scope={orderScope(snapshot)}
        settings={snapshot.settings}
        devices={devices}
        daily={dailyEnergy}
        history={history}
        save={saveSettings}
      />
      <p className="data-footnote">
        历史为应用采集或云端返回的真实记录；没有数据的时间段不会补造。电价可在设置中修改。
      </p>
    </>
  ) : (
    <section className="panel">{disconnected}</section>
  );
}

export function ConsumablesPage({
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

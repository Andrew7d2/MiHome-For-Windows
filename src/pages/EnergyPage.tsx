import { DataTools } from '../components/DataTools';
import { EnergyDashboard } from '../components/EnergyDashboard';
import { EnergyTrends } from '../components/EnergyTrends';
import { EnergyPeriods } from '../components/EnergyPeriods';
import { orderScope } from '../../shared/device-ui';
import { tariffCaveat } from '../../shared/tariff';
import type { Settings } from '../../shared/types';
import type { PageContext } from './types';

export default function EnergyPage({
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

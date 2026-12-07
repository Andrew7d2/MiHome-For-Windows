import { lazy, Suspense, type ComponentProps } from 'react';
import type { SettingsPage as SettingsPageContent } from '../components/SettingsPage';
import { PageLoadBoundary } from '../components/PageLoadBoundary';
import type { Page } from '../lib/navigation';
import { HomePage } from './HomePage';
import { DevicesPage, RoomsPage, ScenesPage } from './HouseholdPages';
import type { PageContext } from './types';
import type { Device } from '../../shared/types';
import { orderScope } from '../../shared/device-ui';
import type { HomeAction } from '../../shared/home-actions';

const AccountPage = lazy(() =>
  import('../components/AccountPage').then(({ AccountPage }) => ({ default: AccountPage })),
);
const SecurityPage = lazy(() =>
  import('../components/SecurityPage').then(({ SecurityPage }) => ({ default: SecurityPage })),
);
const SettingsPage = lazy(() =>
  import('../components/SettingsPage').then(({ SettingsPage }) => ({ default: SettingsPage })),
);
const VacuumPage = lazy(() =>
  import('../features/vacuum/VacuumPage').then(({ VacuumPage }) => ({ default: VacuumPage })),
);
const EnvironmentPage = lazy(() => import('./EnvironmentPage'));
const EnergyPage = lazy(() => import('./EnergyPage'));
const ConsumablesPage = lazy(() => import('./ConsumablesPage'));

interface PageContentProps extends PageContext {
  page: Page;
  busy: boolean;
  onHomeAction: (action: Exclude<HomeAction, 'scene'>) => void;
  openSecurityCamera: (device: Device) => Promise<void>;
  settingsActions: Omit<ComponentProps<typeof SettingsPageContent>, 'snapshot' | 'busy'>;
}

export function PageContent(props: PageContentProps) {
  return (
    <PageLoadBoundary key={props.page}>
      <Suspense
        fallback={
          <section className="panel page-loading" aria-busy="true">
            <span className="loader" />
          </section>
        }
      >
        <PageRoute {...props} />
      </Suspense>
    </PageLoadBoundary>
  );
}

function PageRoute(props: PageContentProps) {
  switch (props.page) {
    case 'home':
      return <HomePage {...props} />;
    case 'rooms':
      return <RoomsPage {...props} />;
    case 'devices':
      return <DevicesPage {...props} />;
    case 'vacuum':
      return (
        <VacuumPage devices={props.devices} onOpen={props.openDevice} connected={props.connected} />
      );
    case 'scenes':
      return (
        <ScenesPage
          {...props}
          busy={props.busy}
          saveDailyTasks={props.settingsActions.save}
          onTrayScenes={(ids) => {
            const traySceneIds = { ...props.snapshot.settings.traySceneIds };
            const scope = orderScope(props.snapshot);
            if (ids === undefined) delete traySceneIds[scope];
            else traySceneIds[scope] = ids;
            void props.settingsActions.save({ ...props.snapshot.settings, traySceneIds });
          }}
        />
      );
    case 'security':
      return props.connected ? (
        <SecurityPage
          snapshot={props.snapshot}
          busy={props.busy}
          onOpen={props.openSecurityCamera}
          onSave={props.settingsActions.save}
        />
      ) : (
        <section className="panel">{props.disconnected}</section>
      );
    case 'environment':
      return <EnvironmentPage {...props} />;
    case 'energy':
      return <EnergyPage {...props} saveSettings={props.settingsActions.save} />;
    case 'consumables':
      return <ConsumablesPage {...props} />;
    case 'account':
      return (
        <AccountPage
          snapshot={props.snapshot}
          busy={props.busy}
          login={props.settingsActions.login}
          logout={props.settingsActions.logout}
          onBack={() => props.setPage('home')}
        />
      );
    case 'settings':
      return (
        <SettingsPage snapshot={props.snapshot} busy={props.busy} {...props.settingsActions} />
      );
  }
}

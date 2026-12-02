import { Plug } from 'lucide-react';
import { useEffect, useState, type ReactNode } from 'react';
import type { DeviceKind, Device } from '../../shared/types';
import { KIND_ICONS } from '../lib/device';
import { deviceIconUrl } from '../../shared/device-icon';

export function RoomIllustration({
  variant = 0,
  large = false,
}: {
  variant?: number;
  large?: boolean;
}) {
  return (
    <div className={`room-art art-${variant % 4} ${large ? 'large' : ''}`} aria-hidden="true">
      <div className="art-window">
        <i />
        <i />
        <i />
      </div>
      <div className="art-sunlight" />
      <div className="art-picture">
        <i />
      </div>
      <div className="art-lamp">
        <i />
      </div>
      <div className="art-plant">
        <i />
        <i />
        <i />
        <b />
      </div>
      <div className="art-sofa">
        <i />
        <b />
        <span />
      </div>
      <div className="art-rug" />
      <div className="art-table">
        <i />
      </div>
      <div className="art-floor" />
    </div>
  );
}

export function KindIcon({
  kind,
  className = '',
  device,
}: {
  kind: DeviceKind;
  className?: string;
  device?: Pick<Device, 'icon'>;
}) {
  const source = deviceIconUrl(device?.icon);
  const [failed, setFailed] = useState(false);
  useEffect(() => setFailed(false), [source]);
  const Icon = KIND_ICONS[kind];
  if (source && !failed)
    return (
      <img
        className={`device-artwork ${className}`}
        src={source}
        alt=""
        referrerPolicy="no-referrer"
        decoding="async"
        loading="lazy"
        draggable={false}
        onError={() => setFailed(true)}
      />
    );
  return <Icon className={className} size={22} strokeWidth={1.7} />;
}

export function Empty({
  icon: Icon = Plug,
  title,
  body,
  children,
}: {
  icon?: typeof Plug;
  title: string;
  body: string;
  children?: ReactNode;
}) {
  return (
    <div className="empty-state">
      <span className="empty-icon">
        <Icon size={32} strokeWidth={1.4} />
      </span>
      <h3>{title}</h3>
      <p>{body}</p>
      {children}
    </div>
  );
}

export function SectionHeading({
  title,
  subtitle,
  children,
}: {
  title: string;
  subtitle?: string;
  children?: ReactNode;
}) {
  return (
    <div className="section-heading">
      <div>
        <h2>{title}</h2>
        {subtitle && <p>{subtitle}</p>}
      </div>
      {children}
    </div>
  );
}

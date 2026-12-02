import { MessageCircle, X } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import type { Device } from '../../shared/types';
import { isSpeakerDevice } from '../../shared/speaker';
import { SpeakerVoiceInput } from './SpeakerVoiceInput';

export function FloatingSpeaker({
  devices,
  busy,
  onVoice,
}: {
  devices: Device[];
  busy: boolean;
  onVoice: (device: Device, text: string) => Promise<boolean>;
}) {
  const speaker =
    devices.find((device) => isSpeakerDevice(device) && device.online) ??
    devices.find(isSpeakerDevice);
  const [expanded, setExpanded] = useState(false);
  const panel = useRef<HTMLDivElement>(null);
  useEffect(() => setExpanded(false), [speaker?.did]);
  useEffect(() => {
    if (expanded) panel.current?.querySelector('input')?.focus({ preventScroll: true });
  }, [expanded]);
  if (!speaker) return null;
  return (
    <div
      className="floating-speaker"
      onKeyDown={(event) => {
        if (event.key === 'Escape') setExpanded(false);
      }}
    >
      <div className="floating-speaker-panel" hidden={!expanded} ref={panel}>
        <div className="floating-speaker-heading">
          <span>小爱对话</span>
          <button
            type="button"
            className="icon-button"
            aria-label="收起小爱对话"
            onClick={() => setExpanded(false)}
          >
            <X size={15} />
          </button>
        </div>
        <SpeakerVoiceInput
          key={speaker.did}
          device={speaker}
          disabled={busy || !speaker.online}
          onVoice={onVoice}
        />
      </div>
      <button
        type="button"
        className="voice-fab"
        aria-label="小爱对话"
        aria-expanded={expanded}
        onClick={() => setExpanded(!expanded)}
      >
        <MessageCircle size={22} />
      </button>
    </div>
  );
}

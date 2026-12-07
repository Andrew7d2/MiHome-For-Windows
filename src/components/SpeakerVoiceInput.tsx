import { useEffect, useRef, useState } from 'react';
import type { Device } from '../../shared/types';
export function SpeakerVoiceInput({
  device,
  disabled,
  onVoice,
}: {
  device: Device;
  disabled: boolean;
  onVoice: (device: Device, text: string) => Promise<boolean>;
}) {
  const [text, setText] = useState('');
  const [pending, setPending] = useState(false);
  const sending = useRef(false);
  const generation = useRef(0);
  useEffect(() => {
    const requests = generation;
    setText('');
    setPending(false);
    sending.current = false;
    return () => {
      requests.current++;
    };
  }, [device.did]);
  const textAction = device.actions.find((action) => action.name === 'execute-text-directive');
  const supportsText = textAction && [1, 2].includes(textAction.in.length);
  return (
    <>
      {' '}
      {supportsText ? (
        <form
          className="voice-control"
          onSubmit={async (event) => {
            event.preventDefault();
            if (disabled || sending.current || !text.trim()) return;
            sending.current = true;
            setPending(true);
            const request = generation.current;
            try {
              if ((await onVoice(device, text.trim())) && request === generation.current)
                setText('');
            } finally {
              if (request === generation.current) {
                sending.current = false;
                setPending(false);
              }
            }
          }}
        >
          <input
            type="text"
            aria-label="音箱文字指令"
            placeholder="对小爱说句话，回车执行"
            value={text}
            onChange={(event) => setText(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === 'Enter' && (event.nativeEvent.isComposing || event.repeat))
                event.preventDefault();
            }}
            maxLength={500}
            disabled={disabled || pending}
          />
        </form>
      ) : (
        <p className="drawer-empty-text voice-unavailable">当前型号不提供文字指令。</p>
      )}
    </>
  );
}

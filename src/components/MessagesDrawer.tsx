import { useEffect, useLayoutEffect, useRef, type ComponentProps } from 'react';
import { X } from 'lucide-react';
import { MessagesPage } from '../pages/HouseholdPages';

export function MessagesDrawer({
  onClose,
  ...props
}: ComponentProps<typeof MessagesPage> & { onClose: () => void }) {
  const close = useRef<HTMLButtonElement>(null);
  const closeAction = useRef(onClose);
  useLayoutEffect(() => {
    closeAction.current = onClose;
  }, [onClose]);
  useEffect(() => {
    const previous = document.activeElement as HTMLElement | null;
    close.current?.focus();
    const key = (event: KeyboardEvent) => {
      if (event.key === 'Escape') closeAction.current();
    };
    window.addEventListener('keydown', key);
    return () => {
      window.removeEventListener('keydown', key);
      previous?.focus();
    };
  }, []);
  return (
    <aside className="detail-drawer messages-drawer" aria-label="消息中心">
      <div className="drawer-header">
        <div>
          <span className="eyebrow">家庭动态</span>
          <h2>消息中心</h2>
        </div>
        <button ref={close} className="icon-button" aria-label="关闭消息" onClick={onClose}>
          <X size={19} />
        </button>
      </div>
      <div className="drawer-body">
        <MessagesPage {...props} />
      </div>
    </aside>
  );
}

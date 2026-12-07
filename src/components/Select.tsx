import { Check, ChevronDown } from 'lucide-react';
import { useCallback, useEffect, useId, useRef, useState, type ReactNode } from 'react';
import { createPortal } from 'react-dom';

interface Option {
  value: string;
  label: string;
  disabled?: boolean;
}
export function Select({
  value,
  options,
  onChange,
  label,
  id,
  disabled = false,
  leading,
  menuClassName = '',
  matchTriggerWidth = false,
}: {
  value: string;
  options: Option[];
  onChange: (value: string) => void;
  label: string;
  id?: string;
  disabled?: boolean;
  leading?: ReactNode;
  menuClassName?: string;
  matchTriggerWidth?: boolean;
}) {
  const menuId = useId();
  const trigger = useRef<HTMLButtonElement>(null);
  const menu = useRef<HTMLDivElement>(null);
  const [open, setOpen] = useState(false);
  const [active, setActive] = useState(0);
  const [position, setPosition] = useState({ top: 0, left: 0, width: 0, maxHeight: 280 });
  const enabled = options.map((option, i) => (option.disabled ? -1 : i)).filter((i) => i >= 0);
  const optionCount = options.length;
  const placeMenu = useCallback(() => {
    const rect = trigger.current!.getBoundingClientRect();
    const space = window.innerHeight - rect.bottom - 12;
    const below = space >= Math.min(220, optionCount * 44 + 12);
    const height = Math.min(280, below ? space : rect.top - 12);
    const width = Math.min(
      matchTriggerWidth ? rect.width : Math.max(180, rect.width),
      window.innerWidth - 12,
    );
    setPosition({
      top: below ? rect.bottom + 6 : Math.max(6, rect.top - height - 6),
      left: Math.max(6, Math.min(rect.left, window.innerWidth - width - 6)),
      width,
      maxHeight: height,
    });
  }, [optionCount, matchTriggerWidth]);
  function show() {
    if (disabled || !enabled.length) return;
    placeMenu();
    const selected = options.findIndex((option) => option.value === value && !option.disabled);
    setActive(selected >= 0 ? selected : enabled[0]);
    setOpen(true);
  }
  useEffect(() => {
    if (!open) return;
    if (disabled) {
      setOpen(false);
      return;
    }
    const close = (e: Event) => {
      if (!menu.current?.contains(e.target as Node) && !trigger.current?.contains(e.target as Node))
        setOpen(false);
    };
    const reposition = (e: Event) => {
      if (menu.current?.contains(e.target as Node)) return;
      const rect = trigger.current!.getBoundingClientRect();
      if (rect.bottom < 0 || rect.top > window.innerHeight) setOpen(false);
      else placeMenu();
    };
    document.addEventListener('pointerdown', close);
    window.addEventListener('resize', reposition);
    document.addEventListener('scroll', reposition, true);
    return () => {
      document.removeEventListener('pointerdown', close);
      window.removeEventListener('resize', reposition);
      document.removeEventListener('scroll', reposition, true);
    };
  }, [open, disabled, placeMenu]);
  useEffect(() => {
    if (!open || !menu.current) return;
    const item = menu.current.querySelector<HTMLElement>(`[data-index="${active}"]`);
    if (!item) return;
    const top = item.offsetTop;
    const bottom = top + item.offsetHeight;
    if (top < menu.current.scrollTop) menu.current.scrollTop = top;
    else if (bottom > menu.current.scrollTop + menu.current.clientHeight)
      menu.current.scrollTop = bottom - menu.current.clientHeight;
  }, [open, active]);
  const choose = (i: number) => {
    if (options[i]?.disabled) return;
    onChange(options[i].value);
    setOpen(false);
    trigger.current?.focus();
  };
  return (
    <>
      <button
        ref={trigger}
        id={id}
        type="button"
        className="select-trigger"
        role="combobox"
        aria-label={label}
        aria-expanded={open}
        aria-controls={menuId}
        aria-haspopup="listbox"
        aria-activedescendant={open ? `${menuId}-${active}` : undefined}
        disabled={disabled}
        onClick={() => (open ? setOpen(false) : show())}
        onKeyDown={(e) => {
          if (e.key === 'Escape') {
            setOpen(false);
            e.preventDefault();
          }
          if (e.key === 'Tab') setOpen(false);
          if (['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(e.key)) {
            e.preventDefault();
            if (!open) {
              show();
              return;
            }
            const index = enabled.indexOf(active);
            setActive(
              e.key === 'Home'
                ? enabled[0]
                : e.key === 'End'
                  ? enabled.at(-1)!
                  : enabled[
                      (index + (e.key === 'ArrowDown' ? 1 : -1) + enabled.length) % enabled.length
                    ],
            );
          }
          if (open && (e.key === 'Enter' || e.key === ' ')) {
            e.preventDefault();
            choose(active);
          }
        }}
      >
        {leading}
        <span>{options.find((option) => option.value === value)?.label ?? '请选择'}</span>
        <ChevronDown size={16} />
      </button>
      {open &&
        createPortal(
          <div
            ref={menu}
            id={menuId}
            role="listbox"
            aria-label={label}
            className={`select-menu ${menuClassName}`.trim()}
            style={position}
            onScroll={(e) => e.stopPropagation()}
          >
            {options.map((option, i) => (
              <button
                type="button"
                role="option"
                id={`${menuId}-${i}`}
                data-index={i}
                aria-selected={option.value === value}
                title={option.label}
                key={option.value}
                disabled={option.disabled}
                className={active === i ? 'highlighted' : ''}
                tabIndex={-1}
                onPointerMove={() => !option.disabled && setActive(i)}
                onPointerDown={(e) => e.preventDefault()}
                onClick={() => choose(i)}
              >
                <span>{option.label}</span>
                {option.value === value && <Check size={16} />}
              </button>
            ))}
          </div>,
          document.body,
        )}
    </>
  );
}

import { ArrowDown, ArrowUp, GripVertical } from 'lucide-react';

export function OrderButtons({
  name,
  index,
  count,
  disabled,
  onMove,
}: {
  name: string;
  index: number;
  count: number;
  disabled: boolean;
  onMove: (offset: number) => void;
}) {
  return (
    <div className="order-buttons">
      <GripVertical size={16} aria-hidden="true" />
      <span>{index + 1}</span>
      <button
        type="button"
        aria-label={`上移 ${name}`}
        disabled={disabled || index === 0}
        onClick={() => onMove(-1)}
      >
        <ArrowUp size={16} />
      </button>
      <button
        type="button"
        aria-label={`下移 ${name}`}
        disabled={disabled || index === count - 1}
        onClick={() => onMove(1)}
      >
        <ArrowDown size={16} />
      </button>
    </div>
  );
}

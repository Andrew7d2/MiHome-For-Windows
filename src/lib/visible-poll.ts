interface PollHost {
  hidden: () => boolean;
  schedule: (run: () => void, interval: number) => () => void;
  subscribe: (run: () => void) => () => void;
}
const browserHost: PollHost = {
  hidden: () => document.hidden,
  schedule: (run, interval) => {
    const timer = setInterval(run, interval);
    return () => clearInterval(timer);
  },
  subscribe: (run) => {
    window.addEventListener('focus', run);
    document.addEventListener('visibilitychange', run);
    return () => {
      window.removeEventListener('focus', run);
      document.removeEventListener('visibilitychange', run);
    };
  },
};

/* 可见时轮询，合并重叠读取并丢弃关闭后的结果。 */
export function visiblePoll<T>(
  options: {
    interval: number;
    read: (force: boolean) => Promise<T>;
    paused?: () => boolean;
    immediate?: boolean;
    onTick?: () => void;
    onStart?: () => void;
    onValue?: (value: T) => void;
    onError?: (error: unknown) => void;
    onSettled?: () => void;
  },
  host: PollHost = browserHost,
) {
  let active = true,
    pending = false;
  const refresh = async (force = false) => {
    if (!active || host.hidden()) return;
    options.onTick?.();
    if (pending || options.paused?.()) return;
    pending = true;
    try {
      options.onStart?.();
      const value = await options.read(force);
      if (active) options.onValue?.(value);
    } catch (error) {
      if (active) options.onError?.(error);
    } finally {
      pending = false;
      if (active) options.onSettled?.();
    }
  };
  const trigger = () => void refresh();
  const unschedule = host.schedule(trigger, options.interval);
  const unsubscribe = host.subscribe(trigger);
  if (options.immediate !== false) trigger();
  return {
    refresh,
    stop: () => {
      active = false;
      unschedule();
      unsubscribe();
    },
  };
}

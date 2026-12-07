import { Component, type ReactNode } from 'react';

export class PageLoadBoundary extends Component<{ children: ReactNode }, { failed: boolean }> {
  state = { failed: false };

  static getDerivedStateFromError(): { failed: true } {
    return { failed: true };
  }

  render() {
    if (!this.state.failed) return this.props.children;
    return (
      <section className="panel">
        <p className="inline-error" role="alert">
          暂时无法加载此页面。
        </p>
        <button className="button primary" onClick={() => window.location.reload()}>
          重新加载
        </button>
      </section>
    );
  }
}

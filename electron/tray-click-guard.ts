export class TrayClickGuard {
  private iconBlurAt = -Infinity;
  blurredOverIcon(now: number): void {
    this.iconBlurAt = now;
  }
  shouldToggleFromIcon(now: number): boolean {
    const elapsed = now - this.iconBlurAt;
    this.iconBlurAt = -Infinity;
    return elapsed < 0 || elapsed > 600;
  }
}

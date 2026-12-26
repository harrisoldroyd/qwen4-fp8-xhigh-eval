import type { InventoryService } from "./inventory.ts";

export class ReservationExpiryJob {
  private readonly inventory: InventoryService;
  private readonly intervalMs: number;
  private timer: ReturnType<typeof setInterval> | null = null;

  constructor(inventory: InventoryService, intervalMs = 30_000) {
    this.inventory = inventory;
    this.intervalMs = intervalMs;
  }

  start(): void {
    if (this.timer) return;
    this.timer = setInterval(() => {
      void this.runOnce().catch((error) => {
        console.error("[reservation-expiry] sweep failed:", error);
      });
    }, this.intervalMs);
    this.timer.unref?.();
  }

  stop(): void {
    if (!this.timer) return;
    clearInterval(this.timer);
    this.timer = null;
  }

  async runOnce(): Promise<number> {
    return this.inventory.expireHeldReservations();
  }
}

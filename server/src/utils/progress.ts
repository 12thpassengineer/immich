export type Progress = { total: number; completed: number; remaining: number };

export class ProgressTracker {
  private batches = new Map<string, { total: number; remaining: number }>();

  update(name: string, remaining: number) {
    const batch = this.batches.get(name);
    if (remaining === 0) {
      this.batches.delete(name);
      return;
    }

    if (!batch) {
      this.batches.set(name, { total: remaining, remaining });
      return;
    }

    batch.total += Math.max(0, remaining - batch.remaining);
    batch.remaining = remaining;
  }

  get(name: string): Progress | undefined {
    const batch = this.batches.get(name);
    return batch && { ...batch, completed: batch.total - batch.remaining };
  }
}

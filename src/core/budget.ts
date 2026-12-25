import type { Budget } from './types.ts';

/** Cap for one review or one local run. Every change is synchronous, so parallel calls cannot overshoot. */
export class MemoryBudget implements Budget {
  spent = 0; private held = new Map<string, number>(); private next = 0;
  readonly cap: number; private readonly parent: Budget | undefined; private parents = new Map<string, string>();
  constructor(capMicroUsd: number, parent?: Budget) { this.cap = capMicroUsd; this.parent = parent; }
  private get reserved(): number { let n = 0; for (const v of this.held.values()) n += v; return n; }
  async reserve(micro: number): Promise<string | null> {
    if (this.spent + this.reserved + micro > this.cap) return null;
    const id = String(this.next++);
    this.held.set(id, micro);
    if (this.parent) {
      const p = await this.parent.reserve(micro).catch((e: unknown) => { this.held.delete(id); throw e; });
      if (p === null) { this.held.delete(id); return null; }
      this.parents.set(id, p);
    }
    return id;
  }
  async settle(id: string, micro: number): Promise<void> {
    if (!this.held.delete(id)) return;
    this.spent += micro;
    const p = this.parents.get(id); if (p) await this.parent!.settle(p, micro);
  }
  async uncertain(id: string): Promise<void> {
    const held = this.held.get(id); if (held === undefined) return;
    this.held.delete(id); this.spent += held;
    const p = this.parents.get(id); if (p) await this.parent!.uncertain(p);
  }
}

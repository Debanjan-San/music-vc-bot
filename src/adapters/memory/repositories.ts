import { decideLease, nextLease } from '../../core/session/lease.ts';
import type { Lease } from '../../core/session/lease.ts';
import { uuid } from '../../shared/ids.ts';
import type {
  LeaseRepository,
  PairingPatch,
  PairingRecord,
  PairingRepository,
  SettingsRepository,
} from '../../ports/repositories.ts';

export class MemoryPairingRepository implements PairingRepository {
  readonly #rows: PairingRecord[] = [];

  async latest(): Promise<PairingRecord | null> {
    const sorted = [...this.#rows].sort((a, b) => b.createdAt - a.createdAt);
    return sorted[0] ?? null;
  }

  async active(): Promise<PairingRecord | null> {
    const sorted = [...this.#rows]
      .filter((row) => row.status === 'queued' || row.status === 'code' || row.status === 'error')
      .sort((a, b) => b.createdAt - a.createdAt);
    return sorted[0] ?? null;
  }

  async create(phone: string, now: number): Promise<PairingRecord> {
    const row: PairingRecord = {
      id: uuid(),
      phone,
      status: 'queued',
      code: null,
      codeExpiresAt: null,
      attempts: 0,
      nextRequestAt: now,
      lastError: null,
      createdAt: now,
      updatedAt: now,
    };
    this.#rows.push(row);
    return row;
  }

  async update(id: string, patch: PairingPatch, now: number): Promise<PairingRecord | null> {
    const index = this.#rows.findIndex((row) => row.id === id);
    if (index < 0) return null;
    const previous = this.#rows[index];
    if (!previous) return null;
    const next: PairingRecord = { ...previous, ...patch, updatedAt: now };
    this.#rows[index] = next;
    return next;
  }

  async remove(id: string): Promise<boolean> {
    const index = this.#rows.findIndex((row) => row.id === id);
    if (index < 0) return false;
    this.#rows.splice(index, 1);
    return true;
  }
}

export class MemorySettingsRepository implements SettingsRepository {
  readonly #values = new Map<string, string>();

  async get(key: string): Promise<string | null> {
    return this.#values.get(key) ?? null;
  }

  async set(key: string, value: string): Promise<void> {
    this.#values.set(key, value);
  }

  async delete(key: string): Promise<boolean> {
    return this.#values.delete(key);
  }

  async list(prefix = ''): Promise<Readonly<Record<string, string>>> {
    const out: Record<string, string> = {};
    for (const [key, value] of this.#values) {
      if (key.startsWith(prefix)) out[key] = value;
    }
    return out;
  }
}

export class MemoryLeaseRepository implements LeaseRepository {
  #lease: Lease | null = null;

  async get(): Promise<Lease | null> {
    return this.#lease;
  }

  async tryAcquire(holder: string, now: number, ttlMs: number): Promise<Lease | null> {
    const decision = decideLease(this.#lease, holder, now);
    if (decision.action !== 'acquire') return null;
    this.#lease = nextLease(this.#lease, decision, holder, now, ttlMs);
    return this.#lease;
  }

  async renew(holder: string, now: number, ttlMs: number): Promise<Lease | null> {
    const decision = decideLease(this.#lease, holder, now);
    if (decision.action !== 'renew') return null;
    this.#lease = nextLease(this.#lease, decision, holder, now, ttlMs);
    return this.#lease;
  }

  async release(holder: string): Promise<void> {
    if (this.#lease?.holder === holder) this.#lease = null;
  }
}

export interface MemoryRepositories {
  readonly pairing: MemoryPairingRepository;
  readonly settings: MemorySettingsRepository;
  readonly lease: MemoryLeaseRepository;
}

export function createMemoryRepositories(): MemoryRepositories {
  return {
    pairing: new MemoryPairingRepository(),
    settings: new MemorySettingsRepository(),
    lease: new MemoryLeaseRepository(),
  };
}

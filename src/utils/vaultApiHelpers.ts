import { StrKey } from "stellar-sdk";

export class VaultApiValidationError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "VaultApiValidationError";
  }
}

export function isValidStellarPublicKey(value: string): boolean {
  try {
    return StrKey.isValidEd25519PublicKey(value);
  } catch {
    return false;
  }
}

export function parsePositiveVaultAmount(raw: unknown): string | number {
  if (typeof raw === "string") {
    const trimmed = raw.trim();
    if (!trimmed) {
      throw new VaultApiValidationError("amount must be a positive number");
    }
    const parsed = Number(trimmed);
    if (!Number.isFinite(parsed) || parsed <= 0) {
      throw new VaultApiValidationError("amount must be a positive number");
    }
    return trimmed;
  }

  if (typeof raw === "number") {
    if (!Number.isFinite(raw) || raw <= 0) {
      throw new VaultApiValidationError("amount must be a positive number");
    }
    return raw;
  }

  throw new VaultApiValidationError("amount must be a positive number");
}

function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value));
}

export function clampPollOptions(options: {
  pollIntervalMs?: number;
  maxPollAttempts?: number;
}): {
  pollIntervalMs?: number;
  maxPollAttempts?: number;
} {
  return {
    pollIntervalMs:
      options.pollIntervalMs !== undefined
        ? clamp(options.pollIntervalMs, 250, 10_000)
        : undefined,
    maxPollAttempts:
      options.maxPollAttempts !== undefined
        ? clamp(options.maxPollAttempts, 1, 60)
        : undefined,
  };
}

type CacheRecord<T> = {
  value: T;
  expiresAt: number;
};

export class BoundedTtlCache<T> {
  private readonly store = new Map<string, CacheRecord<T>>();
  private readonly ttlMs: number;
  private readonly maxEntries: number;

  constructor(ttlMs: number, maxEntries = 100) {
    this.ttlMs = ttlMs;
    this.maxEntries = maxEntries;
  }

  get(key: string, now = Date.now()): T | undefined {
    const entry = this.store.get(key);
    if (!entry) {
      return undefined;
    }

    if (entry.expiresAt <= now) {
      this.store.delete(key);
      return undefined;
    }

    return entry.value;
  }

  set(key: string, value: T, now = Date.now()): void {
    if (this.store.has(key)) {
      this.store.delete(key);
    } else if (this.store.size >= this.maxEntries) {
      for (const [entryKey, entry] of this.store.entries()) {
        if (entry.expiresAt <= now) {
          this.store.delete(entryKey);
        }
      }

      if (this.store.size >= this.maxEntries) {
        const oldestKey = this.store.keys().next().value;
        if (oldestKey !== undefined) {
          this.store.delete(oldestKey);
        }
      }
    }

    this.store.set(key, {
      value,
      expiresAt: now + this.ttlMs,
    });
  }

  clear(): void {
    this.store.clear();
  }
}

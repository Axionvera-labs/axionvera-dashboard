/** @jest-environment node */
import type { NextApiRequest, NextApiResponse } from "next";
import { Keypair, nativeToScVal, xdr } from "stellar-sdk";
import { Server } from "@stellar/stellar-sdk/rpc";

import {
  BoundedTtlCache,
  VaultApiValidationError,
  clampPollOptions,
  isValidStellarPublicKey,
  parsePositiveVaultAmount,
} from "@/utils/vaultApiHelpers";
import liveStateHandler, { liveStateCache } from "@/pages/api/vault/live-state";
import prepareWriteHandler from "@/pages/api/vault/prepare-write";
import submitSignedHandler from "@/pages/api/vault/submit-signed";
import transactionsHandler, { transactionsCache } from "@/pages/api/vault/transactions";

jest.mock("@stellar/stellar-sdk", () => {
  const actual = jest.requireActual("stellar-sdk");
  return {
    ...actual,
  };
});

jest.mock("@stellar/stellar-sdk/rpc", () => ({
  Server: jest.fn(),
}));

const MockedServer = Server as jest.MockedClass<typeof Server>;

function createMockReqRes(options: {
  method?: string;
  query?: Record<string, string | string[]>;
  body?: unknown;
} = {}) {
  const req = {
    method: options.method ?? "GET",
    query: options.query ?? {},
    body: options.body,
  } as unknown as NextApiRequest;

  const headers: Record<string, string> = {};
  let statusCode = 200;
  let jsonBody: unknown;

  const res = {
    setHeader: jest.fn((key: string, value: string) => {
      headers[key] = value;
      return res;
    }),
    status: jest.fn((code: number) => {
      statusCode = code;
      return res;
    }),
    json: jest.fn((body: unknown) => {
      jsonBody = body;
      return res;
    }),
  } as unknown as NextApiResponse;

  return {
    req,
    res,
    getStatus: () => statusCode,
    getBody: () => jsonBody as Record<string, unknown>,
    getHeaders: () => headers,
  };
}

describe("vaultApiHelpers", () => {
  const validPubkey = Keypair.random().publicKey();

  test("isValidStellarPublicKey validates Ed25519 Stellar public keys", () => {
    expect(isValidStellarPublicKey(validPubkey)).toBe(true);
    expect(isValidStellarPublicKey("not-a-stellar-key")).toBe(false);
    expect(isValidStellarPublicKey("")).toBe(false);
    expect(isValidStellarPublicKey("CTESTCONTRACTID")).toBe(false);
  });

  test("parsePositiveVaultAmount accepts positive numbers and numeric strings", () => {
    expect(parsePositiveVaultAmount(" 12.5 ")).toBe("12.5");
    expect(parsePositiveVaultAmount(42)).toBe(42);
    expect(() => parsePositiveVaultAmount("0")).toThrow(VaultApiValidationError);
    expect(() => parsePositiveVaultAmount("-5")).toThrow(VaultApiValidationError);
    expect(() => parsePositiveVaultAmount("abc")).toThrow(VaultApiValidationError);
    expect(() => parsePositiveVaultAmount(undefined)).toThrow(VaultApiValidationError);
  });

  test("clampPollOptions clamps interval and attempt bounds", () => {
    expect(clampPollOptions({ pollIntervalMs: 50, maxPollAttempts: 500 })).toEqual({
      pollIntervalMs: 250,
      maxPollAttempts: 60,
    });
    expect(clampPollOptions({ pollIntervalMs: 50_000, maxPollAttempts: 0 })).toEqual({
      pollIntervalMs: 10_000,
      maxPollAttempts: 1,
    });
    expect(clampPollOptions({})).toEqual({
      pollIntervalMs: undefined,
      maxPollAttempts: undefined,
    });
  });

  test("BoundedTtlCache evicts expired and oldest entries", () => {
    const cache = new BoundedTtlCache<string>(1000, 2);
    cache.set("a", "1", 0);
    cache.set("b", "2", 100);
    expect(cache.get("a", 500)).toBe("1");
    expect(cache.get("a", 1000)).toBeUndefined();

    cache.set("c", "3", 200);
    cache.set("d", "4", 300);
    expect(cache.get("b", 300)).toBeUndefined();
    expect(cache.get("c", 300)).toBe("3");
    expect(cache.get("d", 300)).toBe("4");
  });
});

describe("vault API route handlers", () => {
  const walletA = Keypair.random().publicKey();
  const walletB = Keypair.random().publicKey();
  const originalContractId = process.env.NEXT_PUBLIC_AXIONVERA_VAULT_CONTRACT_ID;
  const originalGlobalRequire = (globalThis as Record<string, unknown>).require;

  beforeAll(() => {
    (globalThis as Record<string, unknown>).require = require;
  });

  beforeEach(() => {
    jest.clearAllMocks();
    liveStateCache.clear();
    transactionsCache.clear();
    process.env.NEXT_PUBLIC_AXIONVERA_VAULT_CONTRACT_ID = "CTESTVAULTCONTRACT";
  });

  afterAll(() => {
    if (originalGlobalRequire === undefined) {
      delete (globalThis as Record<string, unknown>).require;
    } else {
      (globalThis as Record<string, unknown>).require = originalGlobalRequire;
    }
    if (originalContractId === undefined) {
      delete process.env.NEXT_PUBLIC_AXIONVERA_VAULT_CONTRACT_ID;
    } else {
      process.env.NEXT_PUBLIC_AXIONVERA_VAULT_CONTRACT_ID = originalContractId;
    }
  });

  describe("/api/vault/live-state", () => {
    test("returns 405 on non-GET", async () => {
      const { req, res, getStatus } = createMockReqRes({ method: "POST" });
      await liveStateHandler(req, res);
      expect(getStatus()).toBe(405);
    });

    test("returns 400 for invalid Stellar public key", async () => {
      const { req, res, getStatus, getBody } = createMockReqRes({
        method: "GET",
        query: { user: "INVALID_KEY" },
      });
      await liveStateHandler(req, res);
      expect(getStatus()).toBe(400);
      expect(getBody().error).toMatch(/invalid stellar public key/i);
    });

    test("caches per-user without overwriting other users and honors fresh=1", async () => {
      // eslint-disable-next-line @typescript-eslint/no-var-requires
      const core = require("@axionvera/core") as typeof import("@axionvera/core");
      const totalSpy = jest.spyOn(core.StellarVaultReader.prototype, "totalDeposits").mockResolvedValue("100");
      const balanceSpy = jest
        .spyOn(core.StellarVaultReader.prototype, "userBalance")
        .mockImplementation(async (addr: string) => (addr === walletA ? "10" : "25"));
      const pendingSpy = jest.spyOn(core.StellarVaultReader.prototype, "pendingRewards").mockResolvedValue("1");
      const claimableSpy = jest.spyOn(core.StellarVaultReader.prototype, "claimableRewards").mockResolvedValue("2");

      try {
        const resA1 = createMockReqRes({ method: "GET", query: { user: walletA } });
        await liveStateHandler(resA1.req, resA1.res);
        expect(resA1.getBody()).toMatchObject({ userBalance: "10", cached: false });
        expect(resA1.getStatus()).toBe(200);

        const resB1 = createMockReqRes({ method: "GET", query: { user: walletB } });
        await liveStateHandler(resB1.req, resB1.res);
        expect(resB1.getStatus()).toBe(200);
        expect(resB1.getBody()).toMatchObject({ userBalance: "25", cached: false });

        const resA2 = createMockReqRes({ method: "GET", query: { user: walletA } });
        await liveStateHandler(resA2.req, resA2.res);
        expect(resA2.getStatus()).toBe(200);
        expect(resA2.getBody()).toMatchObject({ userBalance: "10", cached: true });

        const resAFresh = createMockReqRes({ method: "GET", query: { user: walletA, fresh: "1" } });
        await liveStateHandler(resAFresh.req, resAFresh.res);
        expect(resAFresh.getStatus()).toBe(200);
        expect(resAFresh.getBody()).toMatchObject({ userBalance: "10", cached: false });
      } finally {
        totalSpy.mockRestore();
        balanceSpy.mockRestore();
        pendingSpy.mockRestore();
        claimableSpy.mockRestore();
      }
    });
  });

  describe("/api/vault/prepare-write", () => {
    test("returns 405 on non-POST", async () => {
      const { req, res, getStatus } = createMockReqRes({ method: "GET" });
      await prepareWriteHandler(req, res);
      expect(getStatus()).toBe(405);
    });

    test("returns 400 on invalid sourcePublicKey", async () => {
      const { req, res, getStatus, getBody } = createMockReqRes({
        method: "POST",
        body: { action: "deposit", sourcePublicKey: "BAD_KEY", amount: 10 },
      });
      await prepareWriteHandler(req, res);
      expect(getStatus()).toBe(400);
      expect(getBody().ok).toBe(false);
    });

    test("returns 400 (not 500) on missing, zero, or negative amount", async () => {
      for (const amount of [undefined, 0, -5, "0", "not-a-number"]) {
        const { req, res, getStatus, getBody } = createMockReqRes({
          method: "POST",
          body: { action: "deposit", sourcePublicKey: walletA, amount },
        });
        await prepareWriteHandler(req, res);
        expect(getStatus()).toBe(400);
        expect(getBody().ok).toBe(false);
      }
    });
  });

  describe("/api/vault/submit-signed", () => {
    test("returns 405 on non-POST", async () => {
      const { req, res, getStatus } = createMockReqRes({ method: "GET" });
      await submitSignedHandler(req, res);
      expect(getStatus()).toBe(405);
    });

    test("returns 400 on invalid sourcePublicKey", async () => {
      const { req, res, getStatus } = createMockReqRes({
        method: "POST",
        body: { signedXdr: "SIGNED_XDR", sourcePublicKey: "INVALID" },
      });
      await submitSignedHandler(req, res);
      expect(getStatus()).toBe(400);
    });

    test("clamps excessive poll options before calling submitSignedTransaction", async () => {
      // eslint-disable-next-line @typescript-eslint/no-var-requires
      const core = require("@axionvera/core") as typeof import("@axionvera/core");
      const submitSpy = jest
        .spyOn(core.StellarVaultWriter.prototype, "submitSignedTransaction")
        .mockResolvedValue({
          status: "success",
          hash: "tx-hash-1",
          ledger: 123,
        } as never);

      try {
        const { req, res, getStatus, getBody } = createMockReqRes({
          method: "POST",
          body: {
            signedXdr: "SIGNED_XDR",
            sourcePublicKey: walletA,
            poll: true,
            pollIntervalMs: 999_999,
            maxPollAttempts: 500,
          },
        });
        await submitSignedHandler(req, res);
        expect(getStatus()).toBe(200);
        expect(getBody().ok).toBe(true);
        expect(submitSpy).toHaveBeenCalledWith("SIGNED_XDR", {
          poll: true,
          pollIntervalMs: 10_000,
          maxPollAttempts: 60,
        });
      } finally {
        submitSpy.mockRestore();
      }
    });
  });

  describe("/api/vault/transactions", () => {
    test("returns 405 on non-GET", async () => {
      const { req, res, getStatus } = createMockReqRes({ method: "POST" });
      await transactionsHandler(req, res);
      expect(getStatus()).toBe(405);
    });

    test("returns 400 for invalid Stellar public key", async () => {
      const { req, res, getStatus } = createMockReqRes({
        method: "GET",
        query: { user: "INVALID" },
      });
      await transactionsHandler(req, res);
      expect(getStatus()).toBe(400);
    });

    test("stops pagination early when page is under limit and caches results", async () => {
      const getLatestLedger = jest.fn().mockResolvedValue({ sequence: 200_000 });
      const getEvents = jest.fn().mockResolvedValue({
        cursor: "next-cursor-1",
        events: [
          {
            id: "evt-1",
            txHash: "hash-deposit-1",
            ledgerClosedAt: "2026-01-01T00:00:00Z",
            topic: [nativeToScVal("vault", { type: "symbol" }), nativeToScVal("deposit", { type: "symbol" })],
            value: xdr.ScVal.scvVec([
              nativeToScVal(walletA, { type: "address" }),
              nativeToScVal(50n, { type: "i128" }),
            ]),
          },
          {
            id: "evt-2",
            txHash: "hash-other-wallet",
            ledgerClosedAt: "2026-01-01T00:01:00Z",
            topic: [nativeToScVal("deposit", { type: "symbol" })],
            value: xdr.ScVal.scvVec([
              nativeToScVal(walletB, { type: "address" }),
              nativeToScVal(99n, { type: "i128" }),
            ]),
          },
        ],
      });

      MockedServer.mockImplementation(
        () =>
          ({
            getLatestLedger,
            getEvents,
          }) as unknown as Server,
      );

      const res1 = createMockReqRes({ method: "GET", query: { user: walletA } });
      await transactionsHandler(res1.req, res1.res);

      expect(res1.getStatus()).toBe(200);
      expect(getEvents).toHaveBeenCalledTimes(1);
      expect(res1.getBody()).toEqual({
        count: 1,
        transactions: [
          {
            id: "hash-deposit-1",
            type: "deposit",
            amount: "50",
            status: "success",
            createdAt: "2026-01-01T00:00:00Z",
            hash: "hash-deposit-1",
          },
        ],
      });

      const res2 = createMockReqRes({ method: "GET", query: { user: walletA } });
      await transactionsHandler(res2.req, res2.res);
      expect(res2.getStatus()).toBe(200);
      expect(getEvents).toHaveBeenCalledTimes(1);

      const resFresh = createMockReqRes({ method: "GET", query: { user: walletA, fresh: "1" } });
      await transactionsHandler(resFresh.req, resFresh.res);
      expect(resFresh.getStatus()).toBe(200);
      expect(getEvents).toHaveBeenCalledTimes(2);
    });
  });
});

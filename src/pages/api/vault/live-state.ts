import type { NextApiRequest, NextApiResponse } from "next";
import { BoundedTtlCache, isValidStellarPublicKey } from "@/utils/vaultApiHelpers";

type AxionveraCoreModule = typeof import("@axionvera/core");

type LiveStateResponse =
  | {
      contractId: string;
      network: string;
      totalDeposits: string;
      userBalance: string;
      pendingRewards: string;
      claimableRewards: string;
      cached: boolean;
      fetchedAt: string;
    }
  | {
      error: string;
    };

type LiveStateValue = Extract<LiveStateResponse, { contractId: string }>;

export const liveStateCache = new BoundedTtlCache<LiveStateValue>(15_000, 100);

function loadStellarVaultReader(): AxionveraCoreModule["StellarVaultReader"] {
  const runtimeRequire = eval("require") as NodeRequire;
  const core = runtimeRequire("@axionvera/core") as AxionveraCoreModule;
  return core.StellarVaultReader;
}

function readQueryString(value: string | string[] | undefined): string | undefined {
  if (Array.isArray(value)) {
    return value[0]?.trim() || undefined;
  }

  return value?.trim() || undefined;
}

export default async function handler(
  req: NextApiRequest,
  res: NextApiResponse<LiveStateResponse>
): Promise<void> {
  if (req.method !== "GET") {
    res.setHeader("Allow", "GET");
    res.status(405).json({ error: "Method not allowed" });
    return;
  }

  const contractId = process.env.NEXT_PUBLIC_AXIONVERA_VAULT_CONTRACT_ID;
  const network = process.env.NEXT_PUBLIC_STELLAR_NETWORK ?? "testnet";
  const rpcUrl =
    process.env.NEXT_PUBLIC_SOROBAN_RPC_URL ?? "https://soroban-testnet.stellar.org";
  const userAddress =
    readQueryString(req.query.user) ??
    process.env.NEXT_PUBLIC_AXIONVERA_TEST_WALLET_ADDRESS;

  if (!contractId) {
    res.status(500).json({
      error: "NEXT_PUBLIC_AXIONVERA_VAULT_CONTRACT_ID is not configured",
    });
    return;
  }

  if (!userAddress) {
    res.status(400).json({
      error: "user query param or NEXT_PUBLIC_AXIONVERA_TEST_WALLET_ADDRESS is required",
    });
    return;
  }

  if (!isValidStellarPublicKey(userAddress)) {
    res.status(400).json({
      error: "Invalid Stellar public key",
    });
    return;
  }

  const sourcePublicKey = userAddress;

  const cacheKey = `${contractId}:${network}:${sourcePublicKey}:${userAddress}`;
  const now = Date.now();
  const bypassCache = readQueryString(req.query.fresh) === "1";

  const cachedValue = bypassCache ? undefined : liveStateCache.get(cacheKey, now);
  if (cachedValue) {
    res.status(200).json({
      ...cachedValue,
      cached: true,
    });
    return;
  }

  try {
    const StellarVaultReader = loadStellarVaultReader();

    const reader = new StellarVaultReader({
      contractId,
      sourcePublicKey,
      rpcUrl,
    });

    const [totalDeposits, userBalance, pendingRewards, claimableRewards] =
      await Promise.all([
        reader.totalDeposits(),
        reader.userBalance(userAddress),
        reader.pendingRewards(userAddress),
        reader.claimableRewards(userAddress),
      ]);

    const value = {
      contractId,
      network,
      totalDeposits,
      userBalance,
      pendingRewards,
      claimableRewards,
      cached: false,
      fetchedAt: new Date().toISOString(),
    };

    liveStateCache.set(cacheKey, value, now);

    res.status(200).json(value);
  } catch (error) {
    res.status(500).json({
      error: error instanceof Error ? error.message : "Failed to read live vault state",
    });
  }
}

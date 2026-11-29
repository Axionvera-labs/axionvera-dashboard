/**
 * @module wallets/adapters/albedo
 *
 * Albedo wallet adapter.
 *
 * Albedo (https://albedo.link) is a web-based Stellar intent service.
 * It does not require a browser extension — users are redirected to the Albedo
 * web app which handles signing and returns results via a popup / intent flow.
 *
 * Capabilities
 * ------------
 * - publicKey       ✓
 * - signTransaction ✓
 * - signAuthEntry   ✗
 *
 * Because Albedo is always "available" (it's web-based), `isAvailable()`
 * always returns `true` in browser environments.
 */

import { NETWORK, StellarNetwork } from "@/utils/networkConfig";
import { WalletAdapterError, WalletMeta, WalletProvider } from "../types";

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

/** Lazy-load the Albedo intent library to avoid bundling it when not used. */
async function loadAlbedo() {
  const mod = await import("@albedo-link/intent");
  return mod.default;
}

const PUBLIC_NETWORK_PASSPHRASE = "Public Global Stellar Network ; September 2015";

function resolveAlbedoNetwork(networkPassphrase: string): "public" | "testnet" {
  return networkPassphrase === PUBLIC_NETWORK_PASSPHRASE ? "public" : "testnet";
}

function isAlbedoUserRejection(cause: unknown): boolean {
  if (!cause || typeof cause !== "object") {
    return typeof cause === "string" && /reject|cancel|denied|closed/i.test(cause);
  }

  const record = cause as { code?: unknown; message?: unknown };
  if (record.code === -4) {
    return true;
  }

  return typeof record.message === "string" && /reject|cancel|denied|closed/i.test(record.message);
}

// ---------------------------------------------------------------------------
// Session storage key
// ---------------------------------------------------------------------------

const ALBEDO_SESSION_KEY = "axionvera:albedo:pubkey";

// ---------------------------------------------------------------------------
// Metadata
// ---------------------------------------------------------------------------

const ALBEDO_META: WalletMeta = {
  id: "albedo",
  label: "Albedo",
  description: "Web-based Stellar wallet — no extension required.",
  installUrl: "https://albedo.link",
  icon: `<svg viewBox="0 0 40 40" fill="none" xmlns="http://www.w3.org/2000/svg">
    <rect width="40" height="40" rx="10" fill="#1A1A2E"/>
    <circle cx="20" cy="20" r="9" fill="none" stroke="#E94560" strokeWidth="2.5"/>
    <circle cx="20" cy="20" r="4" fill="#E94560"/>
    <path d="M20 5v4M20 31v4M5 20h4M31 20h4" stroke="#E94560" strokeWidth="2" strokeLinecap="round"/>
  </svg>`,
  capabilities: {
    publicKey: true,
    signTransaction: true,
    signAuthEntry: false,
  },
};

// ---------------------------------------------------------------------------
// Adapter
// ---------------------------------------------------------------------------

export class AlbedoAdapter implements WalletProvider {
  readonly meta: WalletMeta = ALBEDO_META;

  /** Albedo is web-based; it is always "available" in browser environments. */
  async isAvailable(): Promise<boolean> {
    return typeof window !== "undefined";
  }

  /**
   * We store the Albedo public key in sessionStorage after a successful
   * connect so the session can be restored on page refresh.
   */
  async isConnected(): Promise<boolean> {
    if (typeof window === "undefined") return false;
    const stored = sessionStorage.getItem(ALBEDO_SESSION_KEY);
    return Boolean(stored);
  }

  async connect(): Promise<{ address: string; network: StellarNetwork }> {
    if (typeof window === "undefined") {
      throw new WalletAdapterError(
        "NOT_AVAILABLE",
        "Albedo is only available in the browser.",
      );
    }

    let albedo: Awaited<ReturnType<typeof loadAlbedo>>;
    try {
      albedo = await loadAlbedo();
    } catch (cause) {
      throw new WalletAdapterError(
        "NOT_AVAILABLE",
        "Failed to load the Albedo intent library.",
        cause,
      );
    }

    let result: { pubkey: string };
    try {
      result = await albedo.publicKey({});
    } catch (cause) {
      // Albedo throws when the user closes the popup or rejects the request.
      throw new WalletAdapterError(
        "USER_REJECTED",
        "User rejected the Albedo authorization request.",
        cause,
      );
    }

    const address = result.pubkey;

    // Persist session for page refreshes.
    try {
      sessionStorage.setItem(ALBEDO_SESSION_KEY, address);
    } catch {
      // sessionStorage may be blocked (e.g. private mode). Non-fatal.
    }

    return { address, network: NETWORK };
  }

  async signTransaction(
    transactionXdr: string,
    options: {
      networkPassphrase: string;
      accountToSign: string;
    },
  ): Promise<string> {
    if (typeof window === "undefined") {
      throw new WalletAdapterError(
        "NOT_AVAILABLE",
        "Albedo transaction signing is only available in the browser.",
      );
    }

    let albedo: Awaited<ReturnType<typeof loadAlbedo>>;
    try {
      albedo = await loadAlbedo();
    } catch (cause) {
      throw new WalletAdapterError(
        "NOT_AVAILABLE",
        "Failed to load the Albedo intent library.",
        cause,
      );
    }

    let result: { signed_envelope_xdr?: string };
    try {
      result = await albedo.tx({
        xdr: transactionXdr,
        pubkey: options.accountToSign,
        network: resolveAlbedoNetwork(options.networkPassphrase),
        submit: false,
      });
    } catch (cause) {
      if (cause instanceof WalletAdapterError) {
        throw cause;
      }

      if (isAlbedoUserRejection(cause)) {
        throw new WalletAdapterError(
          "USER_REJECTED",
          "User rejected the Albedo signing request.",
          cause,
        );
      }

      throw new WalletAdapterError(
        "UNKNOWN",
        "Failed to sign transaction with Albedo.",
        cause,
      );
    }

    if (
      typeof result?.signed_envelope_xdr !== "string" ||
      result.signed_envelope_xdr.trim().length === 0
    ) {
      throw new WalletAdapterError(
        "UNKNOWN",
        "Albedo did not return a signed transaction.",
        result,
      );
    }

    return result.signed_envelope_xdr;
  }

  async disconnect(): Promise<void> {
    try {
      sessionStorage.removeItem(ALBEDO_SESSION_KEY);
    } catch {
      // Ignore storage errors during disconnect.
    }
  }

  async getActiveSession(): Promise<{ address: string; network: StellarNetwork } | null> {
    if (typeof window === "undefined") return null;
    try {
      const address = sessionStorage.getItem(ALBEDO_SESSION_KEY);
      if (!address) return null;
      return { address, network: NETWORK };
    } catch {
      return null;
    }
  }
}

/** Factory function used by the wallet registry. */
export function createAlbedoAdapter(): WalletProvider {
  return new AlbedoAdapter();
}

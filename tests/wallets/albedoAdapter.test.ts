import albedo from "@albedo-link/intent";

import { AlbedoAdapter } from "@/wallets/adapters/albedo";
import { WalletAdapterError } from "@/wallets/types";
import { signWalletTransaction } from "@/services/walletService";

jest.mock("@albedo-link/intent", () => ({
  __esModule: true,
  default: {
    publicKey: jest.fn(),
    tx: jest.fn(),
  },
}));

const mockedAlbedo = albedo as jest.Mocked<typeof albedo>;

describe("AlbedoAdapter", () => {
  const accountToSign = "GALBEDOTESTPUBLICKEY1234567890";
  const unsignedXdr = "UNSIGNED_TEST_XDR";

  beforeEach(() => {
    jest.clearAllMocks();
  });

  test("exposes signTransaction capability", () => {
    const adapter = new AlbedoAdapter();
    expect(adapter.meta.capabilities.signTransaction).toBe(true);
  });

  test("signs a testnet transaction via albedo.tx and returns signed_envelope_xdr", async () => {
    mockedAlbedo.tx.mockResolvedValue({
      signed_envelope_xdr: "SIGNED_TESTNET_XDR",
    } as never);

    const adapter = new AlbedoAdapter();
    const signed = await adapter.signTransaction(unsignedXdr, {
      networkPassphrase: "Test SDF Network ; September 2015",
      accountToSign,
    });

    expect(signed).toBe("SIGNED_TESTNET_XDR");
    expect(mockedAlbedo.tx).toHaveBeenCalledWith({
      xdr: unsignedXdr,
      pubkey: accountToSign,
      network: "testnet",
      submit: false,
    });
  });

  test("uses public network when given the Stellar public network passphrase", async () => {
    mockedAlbedo.tx.mockResolvedValue({
      signed_envelope_xdr: "SIGNED_PUBLIC_XDR",
    } as never);

    const adapter = new AlbedoAdapter();
    const signed = await adapter.signTransaction(unsignedXdr, {
      networkPassphrase: "Public Global Stellar Network ; September 2015",
      accountToSign,
    });

    expect(signed).toBe("SIGNED_PUBLIC_XDR");
    expect(mockedAlbedo.tx).toHaveBeenCalledWith({
      xdr: unsignedXdr,
      pubkey: accountToSign,
      network: "public",
      submit: false,
    });
  });

  test("throws WalletAdapterError with USER_REJECTED when user cancels signing", async () => {
    mockedAlbedo.tx.mockRejectedValue({
      code: -4,
      message: "Action request was rejected by the user",
    });

    const adapter = new AlbedoAdapter();

    await expect(
      adapter.signTransaction(unsignedXdr, {
        networkPassphrase: "Test SDF Network ; September 2015",
        accountToSign,
      }),
    ).rejects.toMatchObject({
      name: "WalletAdapterError",
      code: "USER_REJECTED",
    });
  });

  test("throws WalletAdapterError with UNKNOWN when signed_envelope_xdr is missing", async () => {
    mockedAlbedo.tx.mockResolvedValue({} as never);

    const adapter = new AlbedoAdapter();

    await expect(
      adapter.signTransaction(unsignedXdr, {
        networkPassphrase: "Test SDF Network ; September 2015",
        accountToSign,
      }),
    ).rejects.toThrow(WalletAdapterError);
  });

  test("signWalletTransaction delegates to AlbedoAdapter", async () => {
    mockedAlbedo.tx.mockResolvedValue({
      signed_envelope_xdr: "SIGNED_VIA_SERVICE_XDR",
    } as never);

    const signed = await signWalletTransaction("albedo", unsignedXdr, {
      networkPassphrase: "Test SDF Network ; September 2015",
      accountToSign,
    });

    expect(signed).toBe("SIGNED_VIA_SERVICE_XDR");
  });
});

import { createContext, type ReactNode, useContext, useState } from "react";
import type { Address } from "viem";
import { useAccount, useConnect, useDisconnect } from "wagmi";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogTitle,
} from "@/components/ui/dialog";
import { MotionButton as Button } from "@/components/ui/motion-button";
import { toast } from "@/components/ui/toast";
import { switchAnvilAccount } from "./anvil-accounts";
import { short } from "./market";
import { anvilEnabled, walletModal } from "./wallet-config";

type WalletView = "Connect" | "Account";
const OpenWallet = createContext<(view: WalletView) => void>(() => {});

export function useOpenWallet() {
  return useContext(OpenWallet);
}

export function WalletDialogs({
  children,
  local,
}: {
  children: ReactNode;
  local: boolean;
}) {
  const [view, setView] = useState<WalletView>();
  const [notice, setNotice] = useState("");
  const [switching, setSwitching] = useState(false);
  const { address, addresses, chainId, connector } = useAccount();
  const { connect, connectors, isPending: connecting } = useConnect();
  const { disconnect, isPending: disconnecting } = useDisconnect();
  const testAccounts =
    anvilEnabled &&
    connector?.id === "midnight-anvil" &&
    connector.type === "anvil" &&
    (chainId === 31337 || chainId === 31338)
      ? (addresses ?? []).filter((account) => account !== address)
      : [];

  async function selectTestAccount(account: Address) {
    if (!connector || switching || disconnecting) return;
    setSwitching(true);
    setNotice("Switching test account…");
    try {
      await switchAnvilAccount(connector, account, localStorage);
      setView(undefined);
    } catch (error) {
      setNotice(
        error instanceof Error
          ? error.message
          : "Could not switch test account.",
      );
    } finally {
      setSwitching(false);
    }
  }

  function open(view: WalletView) {
    if (walletModal && !local) {
      const modal = walletModal;
      void modal
        .ready()
        .then(() => modal.open({ view }))
        .catch(() => {
          toast.add({
            title: "Could not open the wallet dialog",
            type: "error",
          });
        });
    } else {
      setNotice("");
      setView(view);
    }
  }

  return (
    <OpenWallet.Provider value={open}>
      {children}
      {view && (
        <Dialog
          open={!!view}
          onOpenChange={(open) => !open && !switching && setView(undefined)}
        >
          <DialogContent className="max-h-[calc(100dvh-2rem)] overflow-y-auto">
            <DialogTitle>
              {view === "Account" ? "Wallet" : "Connect wallet"}
            </DialogTitle>
            {view === "Account" && address ? (
              <>
                <DialogDescription className="break-all">
                  {address}
                </DialogDescription>
                <Button
                  variant="outline"
                  disabled={switching}
                  onClick={() => {
                    void navigator.clipboard.writeText(address).then(
                      () => setNotice("Address copied."),
                      () => setNotice("Could not copy the address."),
                    );
                  }}
                >
                  Copy address
                </Button>
                {testAccounts.length > 0 && (
                  <div className="grid gap-2">
                    <h3 className="text-label font-medium">
                      Switch test account
                    </h3>
                    {testAccounts.map((account) => (
                      <Button
                        key={account}
                        variant="outline"
                        className="h-auto min-h-10 py-2 font-mono text-label wrap-anywhere whitespace-normal"
                        disabled={switching || disconnecting}
                        onClick={() => void selectTestAccount(account)}
                      >
                        {account}
                      </Button>
                    ))}
                  </div>
                )}
                <Button
                  variant="outline"
                  disabled={disconnecting || switching}
                  onClick={() => {
                    disconnect(
                      { connector },
                      {
                        onSuccess: () => setView(undefined),
                        onError: () =>
                          setNotice("Could not disconnect the wallet."),
                      },
                    );
                  }}
                >
                  Disconnect
                </Button>
              </>
            ) : (
              <div className="grid gap-2">
                {connectors.map((connector) => (
                  <Button
                    key={connector.uid}
                    variant="outline"
                    disabled={connecting}
                    onClick={() => {
                      setNotice("");
                      connect(
                        { connector },
                        {
                          onSuccess: () => setView(undefined),
                          onError: (error) => setNotice(error.message),
                        },
                      );
                    }}
                  >
                    {connector.id === "injected"
                      ? "Browser Wallet"
                      : connector.name}
                  </Button>
                ))}
              </div>
            )}
            {notice && <p role="status">{notice}</p>}
          </DialogContent>
        </Dialog>
      )}
    </OpenWallet.Provider>
  );
}

export function WalletButton({ disabled = false }: { disabled?: boolean }) {
  const { address, isConnecting, isReconnecting } = useAccount();
  const open = useOpenWallet();
  return (
    <Button
      variant="outline"
      className="wallet-button"
      disabled={isConnecting || isReconnecting || disabled}
      onClick={() => open(address ? "Account" : "Connect")}
    >
      <span>{address ? short(address) : "Connect wallet"}</span>
    </Button>
  );
}

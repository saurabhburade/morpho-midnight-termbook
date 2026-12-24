import { createContext, type ReactNode, useContext, useState } from "react";
import { useAccount, useConnect, useDisconnect } from "wagmi";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogTitle,
} from "@/components/ui/dialog";
import { MotionButton as Button } from "@/components/ui/motion-button";
import { toast } from "@/components/ui/toast";
import { short } from "./market";
import { walletModal } from "./wallet-config";

type WalletView = "Connect" | "Account";
const OpenWallet = createContext<(view: WalletView) => void>(() => {});

export function useOpenWallet() {
  return useContext(OpenWallet);
}

export function WalletDialogs({ children }: { children: ReactNode }) {
  const [view, setView] = useState<WalletView>();
  const [notice, setNotice] = useState("");
  const { address, connector } = useAccount();
  const { connect, connectors, isPending: connecting } = useConnect();
  const { disconnect, isPending: disconnecting } = useDisconnect();

  function open(view: WalletView) {
    if (walletModal) {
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
          onOpenChange={(open) => !open && setView(undefined)}
        >
          <DialogContent>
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
                  onClick={() => {
                    void navigator.clipboard.writeText(address).then(
                      () => setNotice("Address copied."),
                      () => setNotice("Could not copy the address."),
                    );
                  }}
                >
                  Copy address
                </Button>
                <Button
                  variant="outline"
                  disabled={disconnecting}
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

export function WalletButton({ pending }: { pending?: string }) {
  const { address, isConnecting, isReconnecting } = useAccount();
  const open = useOpenWallet();
  return (
    <Button
      variant="outline"
      className="wallet-button"
      disabled={isConnecting || isReconnecting || !!pending}
      onClick={() => open(address ? "Account" : "Connect")}
    >
      <span>{address ? short(address) : "Connect wallet"}</span>
    </Button>
  );
}

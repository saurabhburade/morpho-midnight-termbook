import type { Address, Hex } from "viem";

type DisplayToken = {
  address: Address;
  symbol: string;
  decimals: number;
  name?: string;
  iconUrl:
    | `https://cdn.morpho.org/${string}`
    | `https://raw.githubusercontent.com/trustwallet/assets/${string}`;
};

export type DisplayMarket = {
  chainId: 1 | 8453;
  id: Hex;
  blue: Address;
  oracle: Address;
  irm: Address;
  lltvWad: string;
  loan: DisplayToken;
  collateral: DisplayToken;
};

// Public display data only. The first entry on each chain opens on its home page.
// Verified via idToMarketParams and ERC-20 reads at Base 74566994 and Ethereum 26699281.
export const markets: readonly DisplayMarket[] = [
  {
    chainId: 8453,
    id: "0x8793cf302b8ffd655ab97bd1c695dbd967807e8367a65cb2f4edaf1380ba1bda",
    blue: "0xBBBBBbbBBb9cC5e90e3b3Af64bdAF62C37EEFFCb",
    oracle: "0xFEa2D58cEfCb9fcb597723c6bAE66fFE4193aFE4",
    irm: "0x46415998764C29aB2a25CbeA6254146D50D22687",
    lltvWad: "860000000000000000",
    loan: {
      address: "0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913",
      symbol: "USDC",
      decimals: 6,
      name: "USD Coin",
      iconUrl: "https://cdn.morpho.org/assets/logos/usdc.svg",
    },
    collateral: {
      address: "0x4200000000000000000000000000000000000006",
      symbol: "WETH",
      decimals: 18,
      name: "Wrapped Ether",
      iconUrl: "https://cdn.morpho.org/assets/logos/weth.svg",
    },
  },
  {
    chainId: 8453,
    id: "0x9103c3b4e834476c9a62ea009ba2c884ee42e94e6e314a26f04d312434191836",
    blue: "0xBBBBBbbBBb9cC5e90e3b3Af64bdAF62C37EEFFCb",
    oracle: "0x663BECd10daE6C4A3Dcd89F1d76c1174199639B9",
    irm: "0x46415998764C29aB2a25CbeA6254146D50D22687",
    lltvWad: "860000000000000000",
    loan: {
      address: "0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913",
      symbol: "USDC",
      decimals: 6,
      name: "USD Coin",
      iconUrl: "https://cdn.morpho.org/assets/logos/usdc.svg",
    },
    collateral: {
      address: "0xcbB7C0000aB88B473b1f5aFd9ef808440eed33Bf",
      symbol: "cbBTC",
      decimals: 8,
      name: "Coinbase Wrapped BTC",
      iconUrl: "https://cdn.morpho.org/assets/logos/cbbtc.svg",
    },
  },
  {
    chainId: 1,
    id: "0x94b823e6bd8ea533b4e33fbc307faea0b307301bc48763acc4d4aa4def7636cd",
    blue: "0xBBBBBbbBBb9cC5e90e3b3Af64bdAF62C37EEFFCb",
    oracle: "0x0F948CBa8231Db7898ef36A4212581Ad7b1B4580",
    irm: "0x870aC11D48B15DB9a138Cf899d20F13F79Ba00BC",
    lltvWad: "860000000000000000",
    loan: {
      address: "0xA0b86991c6218b36c1d19D4a2e9Eb0cE3606eB48",
      symbol: "USDC",
      decimals: 6,
      name: "USD Coin",
      iconUrl: "https://cdn.morpho.org/assets/logos/usdc.svg",
    },
    collateral: {
      address: "0xC02aaA39b223FE8D0A0e5C4F27eAD9083C756Cc2",
      symbol: "WETH",
      decimals: 18,
      name: "Wrapped Ether",
      iconUrl: "https://cdn.morpho.org/assets/logos/weth.svg",
    },
  },
];

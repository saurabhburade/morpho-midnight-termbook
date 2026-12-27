// SPDX-License-Identifier: GPL-2.0-or-later
pragma solidity 0.8.34;

import {ECDSA} from "@openzeppelin/contracts/utils/cryptography/ECDSA.sol";
import {IERC20, SafeERC20} from "@openzeppelin/contracts/token/ERC20/utils/SafeERC20.sol";
import {IMidnight, Market, Offer} from "midnight/interfaces/IMidnight.sol";
import {TickLib, MAX_TICK} from "midnight/libraries/TickLib.sol";
import {WAD} from "midnight/libraries/ConstantsLib.sol";

// Both settlement paths share the product's lock and native ratifier context.
abstract contract TermProductTransient {
    bytes32 internal transient activeDigest;
    address internal transient activeTaker;
    bool internal transient fillInProgress;
    bytes32 internal transient exactOffer;
}

interface IExactAprTermProduct {
    struct MarketTerms {
        bytes32 marketId;
        uint256 maturity;
        uint256 settlementFee;
        uint32 continuousFee;
        uint8 tickSpacing;
        bool initialized;
    }

    function core() external view returns (IMidnight);
    function marketAt(bytes32 tradingMarketId, uint32 tenor, uint256 executionTimestamp)
        external
        view
        returns (Market memory);
    function marketTerms(bytes32 tradingMarketId, uint32 tenor, uint256 executionTimestamp)
        external
        returns (MarketTerms memory);
}

/// @notice Exact APR settlement delegated by TermProduct to its resolver.
abstract contract ExactAprSettlement is TermProductTransient {
    using SafeERC20 for IERC20;

    struct ExactAprQuote {
        address lender;
        bytes32 tradingMarketId;
        uint128 principal;
        uint64 aprWad;
        uint32 tenor;
        uint64 expiry;
        bytes32 salt;
    }

    struct Leg {
        uint16 tick;
        uint128 units;
        uint256 assets;
    }

    struct ExactAprPlan {
        uint128 maturityAmount;
        Leg first;
        Leg second;
    }

    struct ExactAprState {
        mapping(bytes32 digest => bool) closed;
    }

    bytes32 private constant EXACT_STATE_SLOT = keccak256("Morpho.TermProduct.ExactApr.v1");
    bytes32 private constant DOMAIN_TYPEHASH =
        keccak256("EIP712Domain(string name,string version,uint256 chainId,address verifyingContract)");
    bytes32 private constant EXACT_QUOTE_TYPEHASH = keccak256(
        "ExactAprQuote(address lender,bytes32 tradingMarketId,uint128 principal,uint64 aprWad,uint32 tenor,uint64 expiry,bytes32 salt)"
    );

    error InvalidExactAprQuote();
    error ExactAprQuoteClosed();
    error UnsupportedExactAprPricing();
    error UnexpectedExactAprSettlement();
    error ReentrantExactAprFill();

    event ExactAprFilled(
        bytes32 indexed digest,
        bytes32 indexed marketId,
        address indexed lender,
        address borrower,
        uint128 principal,
        uint128 maturityAmount,
        uint256 maturity
    );
    event ExactAprCancelled(bytes32 indexed digest, address indexed lender);

    function exactQuoteDigest(ExactAprQuote calldata quote) public view returns (bytes32) {
        bytes32 domain = keccak256(
            abi.encode(
                DOMAIN_TYPEHASH, keccak256("Morpho Midnight Term Product"), keccak256("4"), block.chainid, address(this)
            )
        );
        return keccak256(abi.encodePacked("\x19\x01", domain, keccak256(abi.encode(EXACT_QUOTE_TYPEHASH, quote))));
    }

    /// @notice Previews the runtime price split at a given execution timestamp. Use eth_call.
    function previewExactQuote(ExactAprQuote calldata quote, uint256 executionTimestamp)
        external
        returns (ExactAprPlan memory)
    {
        IExactAprTermProduct.MarketTerms memory terms = IExactAprTermProduct(address(this))
            .marketTerms(quote.tradingMarketId, quote.tenor, executionTimestamp);
        return _plan(quote, terms.tickSpacing, terms.settlementFee, terms.continuousFee);
    }

    function exactQuoteClosed(bytes32 digest) external view returns (bool) {
        return _exactState().closed[digest];
    }

    function cancelExactQuote(ExactAprQuote calldata quote) external {
        require(msg.sender == quote.lender, InvalidExactAprQuote());
        bytes32 digest = exactQuoteDigest(quote);
        _close(digest);
        emit ExactAprCancelled(digest, msg.sender);
    }

    /// @notice Chooses the price ticks at execution and fills the entire quote atomically.
    function fillExactQuote(ExactAprQuote calldata quote, bytes calldata signature, uint128 collateralAssets)
        external
        returns (bytes32 id, uint128 total)
    {
        require(!fillInProgress, ReentrantExactAprFill());
        fillInProgress = true;
        address borrower = msg.sender;
        // forge-lint: disable-next-line(block-timestamp)
        require(borrower != quote.lender && block.timestamp <= quote.expiry, InvalidExactAprQuote());
        bytes32 digest = exactQuoteDigest(quote);
        _close(digest);
        require(ECDSA.recover(digest, signature) == quote.lender, InvalidExactAprQuote());

        IExactAprTermProduct product = IExactAprTermProduct(address(this));
        IMidnight midnight = product.core();
        Market memory market = product.marketAt(quote.tradingMarketId, quote.tenor, block.timestamp);
        id = midnight.touchMarket(market);
        ExactAprPlan memory plan =
            _plan(quote, midnight.tickSpacing(id), midnight.settlementFee(id, quote.tenor), midnight.continuousFee(id));
        total = plan.maturityAmount;
        require(midnight.debt(id, quote.lender) == 0 && midnight.credit(id, borrower) == 0, InvalidExactAprQuote());
        if (collateralAssets != 0) _supplyCollateral(midnight, market, id, borrower, collateralAssets);

        IERC20 token = IERC20(market.loanToken);
        uint256 lenderBefore = token.balanceOf(quote.lender);
        uint256 borrowerBefore = token.balanceOf(borrower);
        activeTaker = borrower;
        _takeExact(midnight, market, quote, digest, plan.first, false);
        if (plan.second.units != 0) _takeExact(midnight, market, quote, digest, plan.second, true);
        delete activeTaker;
        require(
            token.balanceOf(quote.lender) + quote.principal == lenderBefore
                && token.balanceOf(borrower) == borrowerBefore + quote.principal,
            UnexpectedExactAprSettlement()
        );
        fillInProgress = false;
        emit ExactAprFilled(digest, id, quote.lender, borrower, quote.principal, total, market.maturity);
    }

    function _exactState() private pure returns (ExactAprState storage state) {
        bytes32 slot = EXACT_STATE_SLOT;
        assembly ("memory-safe") {
            state.slot := slot
        }
    }

    function _close(bytes32 digest) private {
        ExactAprState storage state = _exactState();
        require(!state.closed[digest], ExactAprQuoteClosed());
        state.closed[digest] = true;
    }

    function _plan(ExactAprQuote calldata quote, uint8 spacing, uint256 fee, uint32 continuousFee)
        private
        pure
        returns (ExactAprPlan memory plan)
    {
        require(spacing > 0 && MAX_TICK % spacing == 0 && fee == 0 && continuousFee == 0, UnsupportedExactAprPricing());
        require(quote.principal > 0 && quote.tenor > 0, InvalidExactAprQuote());
        uint256 numerator = uint256(quote.principal) * quote.aprWad * quote.tenor;
        uint256 total = uint256(quote.principal) + _ceilDiv(numerator, WAD * 365 days);
        require(total <= type(uint128).max, InvalidExactAprQuote());
        // forge-lint: disable-next-line(unsafe-typecast)
        plan.maturityAmount = uint128(total);

        return _split(quote.principal, plan.maturityAmount, spacing, true);
    }

    // Native bids round payments down and asks round up. Keep both legs
    // in the same maker group so Midnight accounts for the aggregate spend.
    function _split(uint256 principal, uint128 units, uint8 spacing, bool buy)
        internal
        pure
        returns (ExactAprPlan memory plan)
    {
        require(spacing != 0 && MAX_TICK % spacing == 0, UnsupportedExactAprPricing());
        plan.maturityAmount = units;
        uint256 lo;
        uint256 hi = MAX_TICK / spacing;
        while (lo < hi) {
            uint256 mid = (lo + hi) / 2;
            if (_payment(units, TickLib.tickToPrice(mid * spacing), buy) < principal) lo = mid + 1;
            else hi = mid;
        }
        // forge-lint: disable-next-line(unsafe-typecast)
        uint16 upper = uint16(lo * spacing);
        uint256 highPrice = TickLib.tickToPrice(upper);
        uint256 paid = _payment(units, highPrice, buy);
        if (paid == principal) {
            plan.first = Leg(upper, units, paid);
            return plan;
        }
        require(lo > 0 && paid > principal, UnsupportedExactAprPricing());
        uint16 lower = upper - spacing;
        uint256 lowPrice = TickLib.tickToPrice(lower);
        require(lowPrice > 0, UnsupportedExactAprPricing());
        // Moving a unit changes the combined payment by at most one.
        lo = buy ? _ceilDiv(WAD, lowPrice) : 1;
        hi = units - (buy ? _ceilDiv(WAD, highPrice) : 1);
        while (lo <= hi) {
            // forge-lint: disable-next-line(unsafe-typecast)
            uint128 mid = uint128((lo + hi) / 2);
            uint256 first = _payment(mid, lowPrice, buy);
            uint256 second = _payment(units - mid, highPrice, buy);
            if (first + second == principal) {
                plan.first = Leg(lower, mid, first);
                plan.second = Leg(upper, units - mid, second);
                return plan;
            }
            if (first + second > principal) lo = uint256(mid) + 1;
            else hi = mid - 1;
        }
        revert UnsupportedExactAprPricing();
    }

    function _payment(uint256 units, uint256 price, bool buy) private pure returns (uint256) {
        return buy ? units * price / WAD : _ceilDiv(units * price, WAD);
    }

    function _ceilDiv(uint256 amount, uint256 divisor) private pure returns (uint256) {
        return amount == 0 ? 0 : (amount - 1) / divisor + 1;
    }

    function _takeExact(
        IMidnight midnight,
        Market memory market,
        ExactAprQuote calldata quote,
        bytes32 digest,
        Leg memory leg,
        bool second
    ) private {
        Offer memory offer = Offer({
            market: market,
            buy: true,
            maker: quote.lender,
            start: 0,
            expiry: quote.expiry,
            tick: leg.tick,
            group: keccak256(abi.encode(address(this), digest, second)),
            callback: address(0),
            callbackData: "",
            receiverIfMakerIsSeller: address(0),
            ratifier: address(this),
            reduceOnly: false,
            maxUnits: leg.units,
            maxAssets: 0,
            continuousFeeCap: 0
        });
        exactOffer = keccak256(abi.encode(offer));
        (uint256 paid, uint256 received) = midnight.take(offer, "", leg.units, activeTaker, activeTaker, address(0), "");
        delete exactOffer;
        require(paid == leg.assets && received == leg.assets, UnexpectedExactAprSettlement());
    }

    function _supplyCollateral(IMidnight midnight, Market memory market, bytes32 id, address borrower, uint128 assets)
        private
    {
        IERC20 token = IERC20(market.collateralParams[0].token);
        uint256 balance = token.balanceOf(address(this));
        uint256 collateral = midnight.collateral(id, borrower, 0);
        token.safeTransferFrom(borrower, address(this), assets);
        require(token.balanceOf(address(this)) == balance + assets, UnexpectedExactAprSettlement());
        token.forceApprove(address(midnight), assets);
        midnight.supplyCollateral(market, 0, assets, borrower);
        token.forceApprove(address(midnight), 0);
        require(
            token.balanceOf(address(this)) == balance && midnight.collateral(id, borrower, 0) == collateral + assets,
            UnexpectedExactAprSettlement()
        );
    }
}

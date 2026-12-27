// SPDX-License-Identifier: GPL-2.0-or-later
pragma solidity 0.8.34;

import {EIP712} from "@openzeppelin/contracts/utils/cryptography/EIP712.sol";
import {ECDSA} from "@openzeppelin/contracts/utils/cryptography/ECDSA.sol";
import {IERC20, SafeERC20} from "@openzeppelin/contracts/token/ERC20/utils/SafeERC20.sol";
import {IMidnight, Market, Offer, CollateralParams} from "midnight/interfaces/IMidnight.sol";
import {IRatifier} from "midnight/interfaces/IRatifier.sol";
import {IdLib} from "midnight/libraries/IdLib.sol";
import {TickLib, MAX_TICK} from "midnight/libraries/TickLib.sol";
import {CALLBACK_SUCCESS, WAD} from "midnight/libraries/ConstantsLib.sol";
import {BlueMarketParams, IBlue, IBlueBuyCallback, IBlueBuyCallbackFactory} from "./interfaces/IBlueFunding.sol";
import {ExactAprSettlement, TermProductTransient} from "./ExactAprSettlement.sol";

/// @notice Fills signed fixed-rate lend bids and borrow asks on Midnight.
/// @dev Maturity is the fill timestamp plus the signed tenor.
contract TermProduct is IRatifier, EIP712, TermProductTransient {
    using SafeERC20 for IERC20;

    /// @dev Times are in seconds. The inclusive window controls when a quote can fill.
    /// maxAssets caps raw loan assets paid on bids or received on asks. continuousFeeCap is WAD per second.
    /// A zero allowedTaker opens the quote to any eligible taker.
    /// For asks, collateralPerUnitWad is raw collateral per raw debt unit scaled by 1e18 and rounded up when applied.
    /// maxCollateral caps cumulative collateral in raw units. Both collateral fields are zero for bids.
    /// A nonzero blueMarketId funds a bid via the maker's official Blue callback registered under salt.
    /// Revolving wallet bids can reuse redeemed principal during the signed window.
    struct Quote {
        bytes32 tradingMarketId;
        address maker;
        bool buy;
        uint32 tenor;
        uint64 start;
        uint64 expiry;
        uint16 tick;
        uint128 maxAssets;
        uint32 continuousFeeCap;
        address allowedTaker;
        bytes32 policyHash;
        bytes32 salt;
        uint128 collateralPerUnitWad;
        uint128 maxCollateral;
        bytes32 blueMarketId;
        bool revolving;
        bool lockCollateral;
    }

    /// @dev assetLimit is the minimum bid proceeds or maximum ask payment, in raw loan-token units.
    /// Bid collateral uses the sole collateral index (zero) and raw token units. Both collateral fields are zero for asks.
    struct FillRequest {
        uint128 units;
        uint256 assetLimit;
        uint8 collateralIndex;
        uint128 collateralAssets;
    }

    /// @dev Fees are WAD-scaled, with the continuous fee expressed per second.
    /// initialized reflects market state before the preview.
    struct MarketTerms {
        bytes32 marketId;
        uint256 maturity;
        uint256 settlementFee;
        uint32 continuousFee;
        uint8 tickSpacing;
        bool initialized;
    }

    struct Settlement {
        uint256 buyerAssets;
        uint256 sellerAssets;
    }

    error InvalidMarket();
    error InvalidTenor();
    error InvalidQuote();
    error InvalidBlueFunding();
    error InvalidCollateralLock();
    error InsufficientEscrow();
    error QuoteStillOpen();
    error InvalidWindow();
    error OutsideWindow();
    error InvalidSignature();
    error InvalidTaker();
    error UnauthorizedFill();
    error UnauthorizedRatification();
    error OfferMismatch();
    error OppositePosition();
    error InvalidTick();
    error ContinuousFeeAboveCap();
    error InvalidFill();
    error ZeroSettlement();
    error PriceBound();
    error QuoteCancelled();
    error BudgetExceeded();
    error CollateralBudgetExceeded();
    error UnexpectedSettlement();
    error TokenDelta();
    error ReentrancyGuardReentrantCall();

    /// @notice Records a fill against its shared quote budget. Asset amounts are in raw loan-token units.
    event Filled(
        bytes32 indexed digest,
        bytes32 indexed group,
        bytes32 indexed marketId,
        bytes32 tradingMarketId,
        bytes32 policyHash,
        address maker,
        address taker,
        bool buy,
        uint32 tenor,
        uint256 maturity,
        uint128 units,
        uint256 buyerAssets,
        uint256 sellerAssets
    );

    bytes32 public constant QUOTE_TYPEHASH = keccak256(
        "Quote(bytes32 tradingMarketId,address maker,bool buy,uint32 tenor,uint64 start,uint64 expiry,uint16 tick,uint128 maxAssets,uint32 continuousFeeCap,address allowedTaker,bytes32 policyHash,bytes32 salt,uint128 collateralPerUnitWad,uint128 maxCollateral,bytes32 blueMarketId,bool revolving,bool lockCollateral)"
    );
    bytes32 private constant APR_TYPEHASH = keccak256(
        "Quote(bytes32 tradingMarketId,address maker,bool buy,uint32 tenor,uint64 start,uint64 expiry,uint16 aprBps,uint128 maxAssets,uint32 continuousFeeCap,address allowedTaker,bytes32 policyHash,bytes32 salt,uint128 collateralPerUnitWad,uint128 maxCollateral,bytes32 blueMarketId,bool revolving,bool lockCollateral)"
    );
    // Reserved high bit in the existing wire tuple, outside the native grid.
    uint16 private constant APR_FLAG = 0x8000;
    bytes32 public constant POLICY_HASH = keccak256("Blue.singleCollateral.cursor=300000000000000000.rcf=0.gates=0.v1");
    bytes32 public constant GROUP_NAMESPACE = keccak256("TermProduct.MidnightGroup.v1");
    uint128 public constant CANCELLATION = type(uint128).max;

    IMidnight public immutable core;
    MarketResolver public immutable resolver;
    IBlueBuyCallbackFactory public immutable blueFactory;
    IBlue public immutable blue;

    mapping(uint32 tenor => bool allowed) public isTenorAllowed;
    uint32[] private enabledTenors;
    mapping(bytes32 digest => uint128 posted) public collateralPosted;
    mapping(bytes32 digest => uint256 assets) public collateralEscrow;

    event CollateralLocked(bytes32 indexed digest, address indexed maker, uint256 assets);
    event CollateralReleased(bytes32 indexed digest, address indexed maker, uint256 assets);

    struct RevolvingPosition {
        uint128 principal;
        uint128 units;
    }

    mapping(bytes32 digest => mapping(bytes32 marketId => RevolvingPosition)) public revolvingPositions;
    mapping(bytes32 digest => uint128 assets) public restoredPrincipal;

    event PrincipalRestored(bytes32 indexed digest, bytes32 indexed marketId, uint128 units, uint128 principal);

    modifier nonReentrant() {
        require(!fillInProgress, ReentrancyGuardReentrantCall());
        fillInProgress = true;
        _;
        fillInProgress = false;
    }

    constructor(IMidnight midnight, uint32[] memory initialTenors, IBlueBuyCallbackFactory factory)
        EIP712("Morpho Midnight Term Product", "4")
    {
        core = midnight;
        blueFactory = factory;
        require(factory.MIDNIGHT() == address(midnight), InvalidBlueFunding());
        blue = IBlue(factory.BLUE());
        require(address(blue).code.length != 0, InvalidBlueFunding());
        resolver = new MarketResolver(midnight, blue);
        require(initialTenors.length != 0, InvalidTenor());
        for (uint256 i; i < initialTenors.length; ++i) {
            uint32 tenor = initialTenors[i];
            require(
                tenor != 0 && tenor % 1 days == 0 && tenor <= 100 * 365 days && !isTenorAllowed[tenor], InvalidTenor()
            );
            isTenorAllowed[tenor] = true;
            enabledTenors.push(tenor);
        }
    }

    /// @notice APR quotes are enabled on Base and the two local signing chains.
    function supportsExactApr() public view returns (bool) {
        return block.chainid == 8453 || block.chainid == 31337 || block.chainid == 31338;
    }

    /// @dev Dispatch only the Exact APR entry points to the immutable resolver.
    fallback() external {
        if (!supportsExactApr()) revert();
        uint32 digestSelector = uint32(ExactAprSettlement.exactQuoteDigest.selector);
        uint32 closedSelector = uint32(ExactAprSettlement.exactQuoteClosed.selector);
        uint32 previewSelector = uint32(ExactAprSettlement.previewExactQuote.selector);
        uint32 fillSelector = uint32(ExactAprSettlement.fillExactQuote.selector);
        uint32 cancelSelector = uint32(ExactAprSettlement.cancelExactQuote.selector);
        address target = address(resolver);
        assembly ("memory-safe") {
            let selector := shr(224, calldataload(0))
            let exactCall :=
                or(
                    or(eq(selector, digestSelector), eq(selector, closedSelector)),
                    or(eq(selector, previewSelector), or(eq(selector, fillSelector), eq(selector, cancelSelector)))
                )
            if iszero(exactCall) { revert(0, 0) }
            let pointer := mload(0x40)
            calldatacopy(pointer, 0, calldatasize())
            let ok := delegatecall(gas(), target, pointer, calldatasize(), 0, 0)
            returndatacopy(pointer, 0, returndatasize())
            if iszero(ok) { revert(pointer, returndatasize()) }
            return(pointer, returndatasize())
        }
    }

    /// @notice Lists configured tenors in seconds.
    function tenors() external view returns (uint32[] memory) {
        return enabledTenors;
    }

    function marketAt(bytes32 tradingMarketId, uint32 tenor, uint256 executionTimestamp)
        public
        view
        returns (Market memory market)
    {
        require(isTenorAllowed[tenor], InvalidTenor());
        market = resolver.resolve(tradingMarketId);
        // Local forks can use an isolated execution and signing domain.
        market.chainId = block.chainid;
        market.maturity = executionTimestamp + tenor;
    }

    function quoteDigest(Quote memory quote) public view returns (bytes32) {
        if (quote.tick >= APR_FLAG && supportsExactApr()) {
            quote.tick -= APR_FLAG;
            bytes32 hash = keccak256(abi.encode(APR_TYPEHASH, quote));
            quote.tick += APR_FLAG;
            return _hashTypedDataV4(hash);
        }
        return _hashTypedDataV4(keccak256(abi.encode(QUOTE_TYPEHASH, quote)));
    }

    /// @notice Derives the Midnight budget group shared by all fills of a quote.
    function quoteGroup(bytes32 digest) public pure returns (bytes32) {
        return keccak256(abi.encode(GROUP_NAMESPACE, digest));
    }

    /// @notice Checks the static terms and EOA signature. Can be called outside the fill window.
    function validateQuote(Quote memory quote, bytes memory signature) public view returns (bytes32 digest) {
        digest = _validateQuoteTerms(quote);
        resolver.verify(digest, signature, quote.maker);
    }

    function _validateQuoteTerms(Quote memory quote) private view returns (bytes32 digest) {
        require(quote.policyHash == POLICY_HASH, InvalidMarket());
        resolver.resolve(quote.tradingMarketId);
        require(isTenorAllowed[quote.tenor], InvalidTenor());
        require(quote.start <= quote.expiry && quote.expiry != 0, InvalidWindow());
        require(
            (quote.tick >= APR_FLAG && supportsExactApr())
                || (quote.tick <= MAX_TICK && TickLib.tickToPrice(quote.tick) != 0),
            InvalidTick()
        );
        require(
            quote.blueMarketId == bytes32(0) || (quote.buy && address(blueFactory) != address(0)), InvalidBlueFunding()
        );
        require(
            quote.maker != address(0) && quote.allowedTaker != quote.maker && quote.maxAssets != 0
                && quote.maxAssets < CANCELLATION
                && (quote.buy
                        ? quote.collateralPerUnitWad == 0 && quote.maxCollateral == 0
                        : quote.collateralPerUnitWad != 0 && quote.maxCollateral != 0),
            InvalidQuote()
        );
        require(!quote.lockCollateral || !quote.buy, InvalidCollateralLock());
        require(!quote.revolving || (quote.buy && quote.blueMarketId == bytes32(0)), InvalidQuote());
        digest = quoteDigest(quote);
    }

    /// @notice Returns the registered Blue callback and its currently withdrawable loan assets.
    function blueBidCapacity(Quote calldata quote, uint256 executionTimestamp)
        external
        view
        returns (address callback, uint256 assets)
    {
        bytes memory data;
        (callback, data) = _blueFunding(quote);
        Market memory market = marketAt(quote.tradingMarketId, quote.tenor, executionTimestamp);
        assets = IBlueBuyCallback(callback).buyerAssetsBound(IdLib.toId(market), market, quote.maker, data);
    }

    /// @notice Funds a signed locked borrow quote up to its unposted collateral cap.
    /// @dev Future quotes may be funded. A retry deposits only the shortfall.
    function lockQuoteCollateral(Quote calldata quote) external nonReentrant returns (uint256 assets) {
        bytes32 digest = _validateQuoteTerms(quote);
        require(msg.sender == quote.maker && quote.lockCollateral, InvalidCollateralLock());
        // forge-lint: disable-next-line(block-timestamp)
        require(block.timestamp <= quote.expiry, OutsideWindow());
        uint256 consumed = core.consumed(quote.maker, quoteGroup(digest));
        require(consumed < quote.maxAssets, BudgetExceeded());
        uint256 required = quote.maxCollateral - collateralPosted[digest];
        assets = required - collateralEscrow[digest];
        if (assets == 0) return 0;
        collateralEscrow[digest] = required;
        _pull(IERC20(blue.idToMarketParams(quote.tradingMarketId).collateralToken), quote.maker, assets);
        emit CollateralLocked(digest, quote.maker, assets);
    }

    /// @notice Returns unused escrow after closing the quote; optionally cancels it atomically first.
    /// @dev With cancel=false, expiry, native cancellation, or loan-budget exhaustion is required.
    function withdrawQuoteCollateral(Quote calldata quote, bool cancel) external nonReentrant returns (uint256 assets) {
        require(msg.sender == quote.maker && quote.lockCollateral && !quote.buy, InvalidCollateralLock());
        bytes32 digest = quoteDigest(quote);
        bytes32 group = quoteGroup(digest);
        uint256 consumed = core.consumed(quote.maker, group);
        if (cancel) {
            if (consumed != CANCELLATION) core.setConsumed(group, CANCELLATION, quote.maker);
        } else {
            // Midnight permits fills at expiry; release only strictly after it.
            // forge-lint: disable-next-line(block-timestamp)
            require(block.timestamp > quote.expiry || consumed >= quote.maxAssets, QuoteStillOpen());
        }
        assets = _releaseCollateral(digest, quote.maker, quote.tradingMarketId);
    }

    function _releaseCollateral(bytes32 digest, address maker, bytes32 tradingMarketId)
        private
        returns (uint256 assets)
    {
        assets = collateralEscrow[digest];
        if (assets == 0) return 0;
        delete collateralEscrow[digest];
        IERC20 token = IERC20(blue.idToMarketParams(tradingMarketId).collateralToken);
        uint256 beforeBalance = token.balanceOf(address(this));
        uint256 makerBefore = token.balanceOf(maker);
        token.safeTransfer(maker, assets);
        require(
            token.balanceOf(address(this)) + assets == beforeBalance && token.balanceOf(maker) == makerBefore + assets,
            TokenDelta()
        );
        emit CollateralReleased(digest, maker, assets);
    }

    /// @notice Reads the maker-side loan budget, cancellation status, and cumulative collateral posted in raw units.
    function quoteStatus(Quote calldata quote)
        external
        view
        returns (bytes32 digest, bytes32 group, uint128 consumed, uint128 remaining, bool cancelled, uint128 posted)
    {
        digest = quoteDigest(quote);
        group = quoteGroup(digest);
        consumed = core.consumed(quote.maker, group);
        cancelled = consumed == CANCELLATION;
        uint128 limit = _limit(quote, digest);
        remaining = consumed >= limit ? 0 : limit - consumed;
        // Match Midnight's inclusive execution window.
        // forge-lint: disable-next-line(block-timestamp)
        if (quote.revolving && block.timestamp > quote.expiry) remaining = 0;
        posted = collateralPosted[digest];
    }

    // Midnight consumption is monotonic. Raise the lifetime limit only by principal actually redeemed.
    function _limit(Quote memory quote, bytes32 digest) private view returns (uint128) {
        if (!quote.revolving) return quote.maxAssets;
        uint128 restored = restoredPrincipal[digest];
        if (restored >= CANCELLATION - quote.maxAssets) return CANCELLATION - 1;
        return quote.maxAssets + restored;
    }

    /// @notice Redeem pooled Midnight credit to the maker's wallet and reopen its proportional principal.
    /// @dev Only the maker can allocate a withdrawal to a quote. Direct core withdrawals never reopen capacity.
    function redeemAndReplenish(Quote calldata quote, bytes32 marketId, uint128 units)
        external
        nonReentrant
        returns (uint128 principal)
    {
        require(quote.revolving && msg.sender == quote.maker, InvalidQuote());
        // Match Midnight's inclusive execution window.
        // forge-lint: disable-next-line(block-timestamp)
        require(block.timestamp <= quote.expiry, OutsideWindow());
        bytes32 digest = quoteDigest(quote);
        require(core.consumed(msg.sender, quoteGroup(digest)) != CANCELLATION, QuoteCancelled());
        RevolvingPosition storage position = revolvingPositions[digest][marketId];
        require(units != 0 && units <= position.units, InvalidFill());
        principal = uint128(uint256(position.principal) * units / position.units);
        position.units -= units;
        position.principal -= principal;
        restoredPrincipal[digest] += principal;

        IERC20 token = IERC20(core.toMarket(marketId).loanToken);
        uint256 beforeBalance = token.balanceOf(msg.sender);
        core.withdraw(core.toMarket(marketId), units, msg.sender, msg.sender);
        require(token.balanceOf(msg.sender) == beforeBalance + units, TokenDelta());
        emit PrincipalRestored(digest, marketId, units, principal);
    }

    /// @notice Previews Midnight pricing for a projected maturity.
    /// @dev Use eth_call. A mined call can initialize the projected market on Midnight.
    function marketTerms(bytes32 tradingMarketId, uint32 tenor, uint256 executionTimestamp)
        external
        returns (MarketTerms memory)
    {
        Market memory market = marketAt(tradingMarketId, tenor, executionTimestamp);
        bytes32 id = IdLib.toId(market);
        uint8 spacing = core.tickSpacing(id);
        bool initialized = spacing != 0;
        if (!initialized) {
            core.touchMarket(market);
            spacing = core.tickSpacing(id);
        }
        return
            MarketTerms(
                id, market.maturity, core.settlementFee(id, tenor), core.continuousFee(id), spacing, initialized
            );
    }

    /// @notice Fills a signed quote as the calling taker and opens credit and debt on Midnight.
    /// @dev Both parties authorize this product on Midnight. A bid draws from the maker's wallet or signed Blue position.
    function fill(Quote calldata quote, bytes calldata signature, FillRequest calldata request)
        external
        nonReentrant
        returns (bytes32 id, uint256 buyerAssets, uint256 sellerAssets)
    {
        return _fill(quote, signature, request, msg.sender, validateQuote(quote, signature));
    }

    /// One Filled log represents the trade. Link the second budget without doubling volume.
    event AskMatched(
        bytes32 indexed askDigest,
        bytes32 indexed bidDigest,
        bytes32 indexed marketId,
        uint128 units,
        uint256 buyerAssets,
        uint256 sellerAssets
    );

    /// @notice Anyone may relay two compatible signed quotes. The bid sets the price.
    /// The borrower receives at least the ask tick net of fees, using Midnight's bid rounding.
    function matchQuotes(
        Quote calldata bid,
        bytes calldata bidSignature,
        Quote calldata ask,
        bytes calldata askSignature,
        uint128 units
    ) external nonReentrant returns (bytes32 id, uint256 buyerAssets, uint256 sellerAssets) {
        require(
            bid.tradingMarketId == ask.tradingMarketId && bid.policyHash == ask.policyHash && bid.buy && !ask.buy
                && bid.tenor == ask.tenor && units != 0,
            InvalidFill()
        );
        bytes32 bidDigest = validateQuote(bid, bidSignature);
        bytes32 askDigest = validateQuote(ask, askSignature);
        _checkExecution(ask, bid.maker);
        _checkExecution(bid, ask.maker);
        Market memory market = marketAt(bid.tradingMarketId, bid.tenor, block.timestamp);
        id = core.touchMarket(market);
        uint256 fee = core.settlementFee(id, bid.tenor);
        require(core.continuousFee(id) <= ask.continuousFeeCap, ContinuousFeeAboveCap());
        Settlement memory amounts = resolver.price(
            bid.tick, bid.tenor, true, units, fee, core.tickSpacing(id), core.continuousFee(id), true, ask.tick
        );
        // Use the same group as manual fills and cancellations. Midnight consumes
        // the lender's group in take(), and the borrower authorizes this product.
        bytes32 group = quoteGroup(askDigest);
        uint256 used = core.consumed(ask.maker, group);
        require(used != CANCELLATION, QuoteCancelled());
        uint256 next = used + amounts.sellerAssets;
        require(next <= ask.maxAssets, BudgetExceeded());
        // forge-lint: disable-next-line(unsafe-typecast)
        core.setConsumed(group, uint128(next), ask.maker);
        FillRequest memory request = FillRequest(units, amounts.sellerAssets, 0, 0);
        // Reuse the validated ask slot for the matched bid, which checks it again.
        request.collateralIndex = _prepareCollateral(market, ask, askDigest, request, ask.maker);
        (id, buyerAssets, sellerAssets) = _fill(bid, bidSignature, request, ask.maker, bidDigest);
        require(sellerAssets == amounts.sellerAssets, UnexpectedSettlement());
        emit AskMatched(askDigest, bidDigest, id, units, buyerAssets, sellerAssets);
    }

    function _fill(
        Quote calldata quote,
        bytes calldata signature,
        FillRequest memory request,
        address taker,
        bytes32 digest
    ) private returns (bytes32 id, uint256 buyerAssets, uint256 sellerAssets) {
        _checkExecution(quote, taker);
        require(request.units != 0 && request.assetLimit != 0, InvalidFill());
        Offer memory offer = _offer(quote, digest);
        id = core.touchMarket(offer.market);

        uint8 spacing = core.tickSpacing(id);

        require(core.continuousFee(id) <= quote.continuousFeeCap, ContinuousFeeAboveCap());
        require(
            core.isAuthorized(quote.maker, address(this)) && core.isAuthorized(taker, address(this)), UnauthorizedFill()
        );
        _checkPositions(offer, id, taker);

        Settlement memory amounts = resolver.price(
            quote.tick,
            quote.tenor,
            quote.buy,
            request.units,
            core.settlementFee(id, quote.tenor),
            spacing,
            core.continuousFee(id),
            false,
            0
        );
        require(
            quote.buy ? amounts.sellerAssets >= request.assetLimit : amounts.buyerAssets <= request.assetLimit,
            PriceBound()
        );
        uint256 used = core.consumed(quote.maker, offer.group);
        require(used != CANCELLATION, QuoteCancelled());
        require(used + (quote.buy ? amounts.buyerAssets : amounts.sellerAssets) <= offer.maxAssets, BudgetExceeded());

        address seller = quote.buy ? taker : quote.maker;
        _prepareCollateral(offer.market, quote, digest, request, seller);
        (buyerAssets, sellerAssets) = _take(offer, abi.encode(quote, signature), request.units, digest, amounts, taker);
        if (quote.revolving) {
            RevolvingPosition storage position = revolvingPositions[digest][id];
            // _take matched the settlement bounded by the uint128 offer limit.
            // forge-lint: disable-next-line(unsafe-typecast)
            position.principal += uint128(buyerAssets);
            position.units += request.units;
        }
        _emitFill(quote, digest, id, taker, request.units, amounts);
    }

    function _emitFill(
        Quote calldata quote,
        bytes32 digest,
        bytes32 id,
        address taker,
        uint128 units,
        Settlement memory amounts
    ) private {
        emit Filled(
            digest,
            quoteGroup(digest),
            id,
            quote.tradingMarketId,
            quote.policyHash,
            quote.maker,
            taker,
            quote.buy,
            quote.tenor,
            block.timestamp + quote.tenor,
            units,
            amounts.buyerAssets,
            amounts.sellerAssets
        );
    }

    /// @notice Checks the signed offer during the active Midnight fill.
    /// @param ratifierData ABI-encoded maker quote and signature.
    function isRatified(Offer memory offer, bytes memory ratifierData, address taker) external view returns (bytes32) {
        require(
            msg.sender == address(core) && activeTaker != address(0) && activeTaker == taker, UnauthorizedRatification()
        );
        if (exactOffer != bytes32(0)) {
            require(ratifierData.length == 0 && keccak256(abi.encode(offer)) == exactOffer, OfferMismatch());
            return CALLBACK_SUCCESS;
        }
        (Quote memory quote, bytes memory signature) = abi.decode(ratifierData, (Quote, bytes));
        bytes32 digest = validateQuote(quote, signature);
        require(activeDigest == digest, UnauthorizedRatification());
        _checkExecution(quote, taker);
        require(keccak256(abi.encode(offer)) == keccak256(abi.encode(_offer(quote, digest))), OfferMismatch());
        bytes32 id = IdLib.toId(offer.market);
        require(core.continuousFee(id) <= quote.continuousFeeCap, ContinuousFeeAboveCap());
        _checkPositions(offer, id, taker);
        return CALLBACK_SUCCESS;
    }

    function _checkExecution(Quote memory quote, address taker) private view {
        // Midnight defines signed quote windows by the execution block timestamp.
        // forge-lint: disable-next-line(block-timestamp)
        require(block.timestamp >= quote.start && block.timestamp <= quote.expiry, OutsideWindow());
        require(
            taker != quote.maker && (quote.allowedTaker == address(0) || quote.allowedTaker == taker), InvalidTaker()
        );
    }

    function _offer(Quote memory quote, bytes32 digest) private view returns (Offer memory offer) {
        offer = Offer({
            market: marketAt(quote.tradingMarketId, quote.tenor, block.timestamp),
            buy: quote.buy,
            maker: quote.maker,
            start: quote.start,
            expiry: quote.expiry,
            tick: quote.tick,
            group: quoteGroup(digest),
            callback: address(0),
            callbackData: "",
            receiverIfMakerIsSeller: quote.buy ? address(0) : quote.maker,
            ratifier: address(this),
            reduceOnly: false,
            maxUnits: 0,
            maxAssets: _limit(quote, digest),
            continuousFeeCap: quote.continuousFeeCap
        });
        if (quote.blueMarketId != bytes32(0)) (offer.callback, offer.callbackData) = _blueFunding(quote);
    }

    function _blueFunding(Quote memory quote) private view returns (address callback, bytes memory data) {
        require(
            quote.buy && quote.blueMarketId != bytes32(0) && address(blueFactory) != address(0), InvalidBlueFunding()
        );
        return resolver.funding(blueFactory, quote.tradingMarketId, quote.blueMarketId, quote.maker, quote.salt);
    }

    function _checkPositions(Offer memory offer, bytes32 id, address taker) private view {
        address buyer = offer.buy ? offer.maker : taker;
        address seller = offer.buy ? taker : offer.maker;
        require(core.debt(id, buyer) == 0 && core.credit(id, seller) == 0, OppositePosition());
    }

    function _prepareCollateral(
        Market memory market,
        Quote calldata quote,
        bytes32 digest,
        FillRequest memory request,
        address seller
    ) private returns (uint8 slot) {
        uint256 index = request.collateralIndex;
        uint256 assets = request.collateralAssets;
        if (!quote.buy) {
            require(index == 0 && assets == 0, InvalidFill());

            assets = _ceilWad(uint256(request.units) * quote.collateralPerUnitWad);
            uint256 next = uint256(collateralPosted[digest]) + assets;
            require(next <= quote.maxCollateral, CollateralBudgetExceeded());
            // forge-lint: disable-next-line(unsafe-typecast)
            collateralPosted[digest] = uint128(next);
        }
        require(
            index < market.collateralParams.length
                && market.collateralParams[index].token == blue.idToMarketParams(quote.tradingMarketId).collateralToken,
            InvalidFill()
        );
        require(index <= type(uint8).max, InvalidFill());
        // forge-lint: disable-next-line(unsafe-typecast)
        slot = uint8(index);
        if (assets == 0) return slot;
        IERC20 token = IERC20(market.collateralParams[index].token);
        uint256 previous;
        if (quote.lockCollateral) {
            require(collateralEscrow[digest] >= assets, InsufficientEscrow());
            // Bounded above by this quote's escrow balance.
            unchecked {
                collateralEscrow[digest] -= assets;
            }
            previous = token.balanceOf(address(this)) - assets;
        } else {
            previous = _pull(token, seller, assets);
        }
        uint256 coreBalance = token.balanceOf(address(core));
        token.forceApprove(address(core), assets);
        // The only caller holds the transient fill lock throughout the balance comparison.
        // slither-disable-next-line reentrancy-balance
        core.supplyCollateral(market, index, assets, seller);
        token.forceApprove(address(core), 0);
        require(
            token.balanceOf(address(this)) == previous && token.balanceOf(address(core)) == coreBalance + assets,
            TokenDelta()
        );
    }

    function _take(
        Offer memory offer,
        bytes memory data,
        uint128 units,
        bytes32 digest,
        Settlement memory expected,
        address taker
    ) private returns (uint256 buyerAssets, uint256 sellerAssets) {
        (bool ok, bytes memory result) = address(resolver)
            .delegatecall(abi.encodeCall(MarketResolver.execute, (offer, data, units, digest, expected, taker)));
        if (!ok) {
            assembly ("memory-safe") { revert(add(result, 32), mload(result)) }
        }
        return abi.decode(result, (uint256, uint256));
    }

    function _pull(IERC20 token, address payer, uint256 assets) private returns (uint256 beforeBalance) {
        beforeBalance = token.balanceOf(address(this));
        uint256 payerBefore = token.balanceOf(payer);
        // A private caller binds payer to msg.sender or to the verified ask maker and signed collateral cap.
        // slither-disable-next-line arbitrary-send-erc20
        token.safeTransferFrom(payer, address(this), assets);
        require(
            token.balanceOf(address(this)) == beforeBalance + assets && token.balanceOf(payer) + assets == payerBefore,
            TokenDelta()
        );
    }

    function _ceilWad(uint256 amount) private pure returns (uint256) {
        return amount == 0 ? 0 : (amount - 1) / WAD + 1;
    }
}

/// Derive native terms from the canonical Blue tuple and one immutable policy.
contract MarketResolver is ExactAprSettlement {
    IMidnight private immutable core;
    IBlue private immutable blue;

    constructor(IMidnight midnight, IBlue morpho) {
        core = midnight;
        blue = morpho;
    }

    function resolve(bytes32 tradingMarketId) external view returns (Market memory market) {
        BlueMarketParams memory params = blue.idToMarketParams(tradingMarketId);
        require(
            params.loanToken != address(0) && params.collateralToken != address(0) && params.loanToken.code.length > 0
                && params.collateralToken.code.length > 0 && params.oracle.code.length > 0 && params.lltv > 0
                && params.lltv < WAD && keccak256(abi.encode(params)) == tradingMarketId,
            TermProduct.InvalidMarket()
        );
        require(core.isLltvEnabled(params.lltv) && core.isLiquidationCursorEnabled(0.3e18), TermProduct.InvalidMarket());
        CollateralParams[] memory collateral = new CollateralParams[](1);
        collateral[0] = CollateralParams(params.collateralToken, params.lltv, 0.3e18, params.oracle);
        // No gates or dust exemption. Keep the health recovery close factor for every loan denomination.
        market = Market(block.chainid, address(core), params.loanToken, collateral, 0, 0, address(0), address(0));
    }

    function verify(bytes32 digest, bytes memory signature, address maker) external pure {
        (address signer, ECDSA.RecoverError error,) = ECDSA.tryRecover(digest, signature);
        require(error == ECDSA.RecoverError.NoError && signer == maker, TermProduct.InvalidSignature());
    }

    function funding(
        IBlueBuyCallbackFactory blueFactory,
        bytes32 tradeId,
        bytes32 fundingId,
        address maker,
        bytes32 salt
    ) external view returns (address callback, bytes memory data) {
        callback = blueFactory.callbackOf(maker, salt);
        require(callback != address(0), TermProduct.InvalidBlueFunding());
        BlueMarketParams memory params = blue.idToMarketParams(fundingId);
        require(
            params.loanToken == blue.idToMarketParams(tradeId).loanToken && keccak256(abi.encode(params)) == fundingId,
            TermProduct.InvalidBlueFunding()
        );
        data = abi.encode(params);
    }

    using SafeERC20 for IERC20;
    uint16 private constant APR_FLAG = 0x8000;
    uint256 private constant YEAR_BPS = 365 days * 10000;

    function price(
        uint16 tick,
        uint32 tenor,
        bool buy,
        uint128 units,
        uint256 fee,
        uint8 spacing,
        uint32 continuousFee,
        bool matching,
        uint16 ask
    ) external pure returns (TermProduct.Settlement memory amounts) {
        require(spacing != 0, TermProduct.InvalidTick());
        if (tick >= APR_FLAG || (matching && ask >= APR_FLAG)) {
            require(fee == 0 && continuousFee == 0, UnsupportedExactAprPricing());
        }
        if (tick >= APR_FLAG) {
            uint256 factor = YEAR_BPS + uint256(tick - APR_FLAG) * tenor;
            uint256 principal = uint256(units) * YEAR_BPS / factor;
            require(principal > 0 && (principal * factor + YEAR_BPS - 1) / YEAR_BPS == units, TermProduct.PriceBound());
            amounts = TermProduct.Settlement(principal, principal);
        } else {
            require(tick % spacing == 0, TermProduct.InvalidTick());
            uint256 p = TickLib.tickToPrice(tick);
            require(!buy || p > fee, TermProduct.ZeroSettlement());
            amounts = buy
                ? TermProduct.Settlement(uint256(units) * p / WAD, uint256(units) * (p - fee) / WAD)
                : TermProduct.Settlement(
                    (uint256(units) * (p + fee) + WAD - 1) / WAD, (uint256(units) * p + WAD - 1) / WAD
                );
            require(amounts.sellerAssets != 0 && amounts.buyerAssets != 0, TermProduct.ZeroSettlement());
            if (matching) {
                require(uint256(units - 1) * (p - fee) / WAD < amounts.sellerAssets, TermProduct.PriceBound());
            }
        }
        if (matching) {
            if (ask < APR_FLAG) require(ask % spacing == 0, TermProduct.InvalidTick());
            require(_price(tick, tenor) >= _price(ask, tenor) + fee, TermProduct.PriceBound());
        }
    }

    function _price(uint16 code, uint32 tenor) private pure returns (uint256) {
        return
            code < APR_FLAG ? TickLib.tickToPrice(code) : WAD * YEAR_BPS / (YEAR_BPS + uint256(code - APR_FLAG) * tenor);
    }

    function _leg(Offer memory offer, Leg memory leg, address taker) private returns (uint256) {
        offer.tick = leg.tick;
        exactOffer = keccak256(abi.encode(offer));
        (uint256 paid, uint256 received) =
            core.take(offer, "", leg.units, taker, offer.buy ? taker : address(0), address(0), "");
        delete exactOffer;
        require(paid == leg.assets && received == paid, TermProduct.UnexpectedSettlement());
        return paid;
    }

    function execute(
        Offer memory offer,
        bytes memory data,
        uint128 units,
        bytes32 digest,
        TermProduct.Settlement memory expected,
        address taker
    ) external returns (uint256 buyerAssets, uint256 sellerAssets) {
        require(fillInProgress, TermProduct.InvalidFill());
        IERC20 token = IERC20(offer.market.loanToken);
        address buyer = offer.buy ? offer.maker : taker;
        address seller = offer.buy ? taker : offer.maker;
        uint256 buyerBefore = token.balanceOf(buyer);
        uint256 sellerBefore = token.balanceOf(seller);
        uint256 coreBefore = token.balanceOf(address(core));
        uint256 productBefore = token.balanceOf(address(this));

        if (!offer.buy) {
            _pull(token, buyer, expected.buyerAssets);
            token.forceApprove(address(core), expected.buyerAssets);
        }
        activeDigest = digest;
        activeTaker = taker;
        if (offer.tick >= APR_FLAG) {
            ExactAprPlan memory plan =
                _split(expected.buyerAssets, units, core.tickSpacing(IdLib.toId(offer.market)), offer.buy);
            buyerAssets = _leg(offer, plan.first, taker);
            if (plan.second.units != 0) buyerAssets += _leg(offer, plan.second, taker);
            sellerAssets = buyerAssets;
        } else {
            (buyerAssets, sellerAssets) =
                core.take(offer, data, units, taker, offer.buy ? seller : address(0), address(0), "");
        }
        delete activeTaker;
        delete activeDigest;
        if (!offer.buy) token.forceApprove(address(core), 0);

        require(
            buyerAssets == expected.buyerAssets && sellerAssets == expected.sellerAssets,
            TermProduct.UnexpectedSettlement()
        );
        uint256 walletDebit = offer.callback == address(0) ? buyerAssets : 0;
        require(
            token.balanceOf(address(this)) == productBefore && token.balanceOf(buyer) + walletDebit == buyerBefore
                && token.balanceOf(seller) == sellerBefore + sellerAssets
                && token.balanceOf(address(core)) == coreBefore + (buyerAssets - sellerAssets),
            TermProduct.TokenDelta()
        );
    }

    function _pull(IERC20 token, address payer, uint256 assets) private returns (uint256 beforeBalance) {
        beforeBalance = token.balanceOf(address(this));
        uint256 payerBefore = token.balanceOf(payer);
        // A private caller binds payer to msg.sender or to the verified ask maker and signed collateral cap.
        // slither-disable-next-line arbitrary-send-erc20
        token.safeTransferFrom(payer, address(this), assets);
        require(
            token.balanceOf(address(this)) == beforeBalance + assets && token.balanceOf(payer) + assets == payerBefore,
            TermProduct.TokenDelta()
        );
    }
}

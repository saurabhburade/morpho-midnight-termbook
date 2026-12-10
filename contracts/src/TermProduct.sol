// SPDX-License-Identifier: GPL-2.0-or-later
pragma solidity 0.8.34;

import {EIP712} from "@openzeppelin/contracts/utils/cryptography/EIP712.sol";
import {ECDSA} from "@openzeppelin/contracts/utils/cryptography/ECDSA.sol";
import {IERC20, SafeERC20} from "@openzeppelin/contracts/token/ERC20/utils/SafeERC20.sol";
import {IMidnight, Market, Offer, CollateralParams} from "midnight/interfaces/IMidnight.sol";
import {IRatifier} from "midnight/interfaces/IRatifier.sol";
import {IdLib} from "midnight/libraries/IdLib.sol";
import {TickLib, MAX_TICK} from "midnight/libraries/TickLib.sol";
import {CALLBACK_SUCCESS, WAD, CBP, DEFAULT_TICK_SPACING} from "midnight/libraries/ConstantsLib.sol";

/// @notice Wallet-funded, rolling-tenor origination on the verified Midnight core.
contract TermProduct is IRatifier, EIP712 {
    using SafeERC20 for IERC20;

    struct Quote {
        address maker;
        bool buy;
        uint32 tenor;
        uint64 start;
        uint64 expiry;
        uint16 tick;
        uint128 maxAssets;
        uint32 continuousFeeCap;
        address allowedTaker;
        bytes32 templateCommitment;
        bytes32 salt;
        uint128 wethPerUnitWad;
        uint128 maxWeth;
    }

    struct FillRequest {
        uint128 units;
        uint256 assetLimit;
        uint8 collateralIndex;
        uint128 collateralAssets;
    }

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

    error InvalidTemplate();
    error InvalidTenor();
    error InvalidQuote();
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

    event Filled(
        bytes32 indexed digest,
        bytes32 indexed group,
        bytes32 indexed marketId,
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
        "Quote(address maker,bool buy,uint32 tenor,uint64 start,uint64 expiry,uint16 tick,uint128 maxAssets,uint32 continuousFeeCap,address allowedTaker,bytes32 templateCommitment,bytes32 salt,uint128 wethPerUnitWad,uint128 maxWeth)"
    );
    bytes32 public constant GROUP_NAMESPACE = keccak256("TermProduct.MidnightGroup.v1");
    uint128 public constant CANCELLATION = type(uint128).max;

    IMidnight public immutable core;
    bytes32 public immutable templateCommitment;
    address public immutable loanToken;
    address public immutable weth;
    address private immutable collateralZeroToken;
    address private immutable collateralZeroOracle;
    uint256 private immutable collateralZeroLltv;
    uint256 private immutable collateralZeroCursor;
    address private immutable wethOracle;
    uint256 private immutable wethLltv;
    uint256 private immutable wethCursor;
    uint256 private immutable templateMaturity;
    uint256 private immutable rcfThreshold;
    address private immutable enterGate;
    address private immutable liquidatorGate;

    // Written only during construction. There is no policy setter.
    mapping(uint32 tenor => bool allowed) public isTenorAllowed;
    uint32[] private enabledTenors;
    mapping(bytes32 digest => uint128 posted) public wethPosted;

    bytes32 private transient activeDigest;
    address private transient activeTaker;
    bool private transient fillInProgress;

    modifier nonReentrant() {
        require(!fillInProgress, ReentrancyGuardReentrantCall());
        fillInProgress = true;
        _;
        fillInProgress = false;
    }

    constructor(IMidnight midnight, bytes32 templateId, address expectedWeth, uint32[] memory initialTenors)
        EIP712("Morpho Midnight Term Product", "1")
    {
        Market memory template = midnight.toMarket(templateId);
        require(
            template.chainId == 1 && template.midnight == address(midnight) && IdLib.toId(template) == templateId
                && template.collateralParams.length == 2 && template.collateralParams[0].token == template.loanToken
                && template.collateralParams[1].token == expectedWeth && expectedWeth != template.loanToken,
            InvalidTemplate()
        );
        core = midnight;
        templateCommitment = templateId;
        loanToken = template.loanToken;
        weth = expectedWeth;
        CollateralParams memory first = template.collateralParams[0];
        CollateralParams memory second = template.collateralParams[1];
        collateralZeroToken = first.token;
        collateralZeroOracle = first.oracle;
        collateralZeroLltv = first.lltv;
        collateralZeroCursor = first.liquidationCursor;
        wethOracle = second.oracle;
        wethLltv = second.lltv;
        wethCursor = second.liquidationCursor;
        templateMaturity = template.maturity;
        rcfThreshold = template.rcfThreshold;
        enterGate = template.enterGate;
        liquidatorGate = template.liquidatorGate;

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

    function tenors() external view returns (uint32[] memory) {
        return enabledTenors;
    }

    function canonicalMarket() external view returns (Market memory) {
        return _market(1, templateMaturity);
    }

    function marketAt(uint32 tenor, uint256 executionTimestamp) public view returns (Market memory) {
        require(isTenorAllowed[tenor], InvalidTenor());
        return _market(block.chainid, executionTimestamp + tenor);
    }

    function _market(uint256 chainId, uint256 maturity) private view returns (Market memory) {
        CollateralParams[] memory params = new CollateralParams[](2);
        params[0] =
            CollateralParams(collateralZeroToken, collateralZeroLltv, collateralZeroCursor, collateralZeroOracle);
        params[1] = CollateralParams(weth, wethLltv, wethCursor, wethOracle);
        return Market(chainId, address(core), loanToken, params, maturity, rcfThreshold, enterGate, liquidatorGate);
    }

    function quoteDigest(Quote memory quote) public view returns (bytes32) {
        return _hashTypedDataV4(keccak256(abi.encode(QUOTE_TYPEHASH, quote)));
    }

    function quoteGroup(bytes32 digest) public pure returns (bytes32) {
        return keccak256(abi.encode(GROUP_NAMESPACE, digest));
    }

    /// @notice Validates signed static terms, including those for a future or already expired quote.
    /// @dev EOA signatures only. OpenZeppelin rejects high-s, bad v, and malformed signatures.
    function validateQuote(Quote memory quote, bytes memory signature) public view returns (bytes32 digest) {
        require(quote.templateCommitment == templateCommitment, InvalidTemplate());
        require(isTenorAllowed[quote.tenor], InvalidTenor());
        require(quote.start <= quote.expiry && quote.expiry != 0, InvalidWindow());
        require(quote.tick <= MAX_TICK && TickLib.tickToPrice(quote.tick) != 0, InvalidTick());
        require(
            quote.maker != address(0) && quote.allowedTaker != quote.maker && quote.maxAssets != 0
                && quote.maxAssets < CANCELLATION
                && (quote.buy
                        ? quote.wethPerUnitWad == 0 && quote.maxWeth == 0
                        : quote.wethPerUnitWad != 0 && quote.maxWeth != 0),
            InvalidQuote()
        );
        digest = quoteDigest(quote);
        (address signer, ECDSA.RecoverError error,) = ECDSA.tryRecover(digest, signature);
        require(error == ECDSA.RecoverError.NoError && signer == quote.maker, InvalidSignature());
    }

    function quoteStatus(Quote calldata quote)
        external
        view
        returns (bytes32 digest, bytes32 group, uint128 consumed, uint128 remaining, bool cancelled, uint128 posted)
    {
        digest = quoteDigest(quote);
        group = quoteGroup(digest);
        consumed = core.consumed(quote.maker, group);
        cancelled = consumed == CANCELLATION;
        remaining = consumed >= quote.maxAssets ? 0 : quote.maxAssets - consumed;
        posted = wethPosted[digest];
    }

    /// @notice Returns the native pricing inputs at a hypothetical execution timestamp.
    function marketTerms(uint32 tenor, uint256 executionTimestamp) external view returns (MarketTerms memory terms) {
        Market memory market = marketAt(tenor, executionTimestamp);
        bytes32 id = IdLib.toId(market);
        uint8 spacing = core.tickSpacing(id);
        if (spacing != 0) {
            return
                MarketTerms(id, market.maturity, core.settlementFee(id, tenor), core.continuousFee(id), spacing, true);
        }
        uint256[7] memory breaks = [uint256(0), 1 days, 7 days, 30 days, 90 days, 180 days, 360 days];
        uint256 fee;
        if (tenor >= breaks[6]) {
            fee = uint256(core.defaultSettlementFeeCbp(loanToken, 6)) * CBP;
        } else {
            uint256 upper = 1;
            while (tenor >= breaks[upper]) ++upper;
            uint256 lower = upper - 1;
            uint256 weighted = uint256(core.defaultSettlementFeeCbp(loanToken, lower)) * (breaks[upper] - tenor)
                + uint256(core.defaultSettlementFeeCbp(loanToken, upper)) * (tenor - breaks[lower]);
            fee = weighted * CBP / (breaks[upper] - breaks[lower]);
        }
        return MarketTerms(id, market.maturity, fee, core.defaultContinuousFee(loanToken), DEFAULT_TICK_SPACING, false);
    }

    function fill(Quote calldata quote, bytes calldata signature, FillRequest calldata request)
        external
        nonReentrant
        returns (bytes32 id, uint256 buyerAssets, uint256 sellerAssets)
    {
        bytes32 digest = validateQuote(quote, signature);
        _checkExecution(quote, msg.sender);
        require(request.units != 0 && request.assetLimit != 0, InvalidFill());
        Offer memory offer = _offer(quote, digest);
        id = core.touchMarket(offer.market);

        uint8 spacing = core.tickSpacing(id);
        require(spacing != 0 && quote.tick % spacing == 0, InvalidTick());
        require(core.continuousFee(id) <= quote.continuousFeeCap, ContinuousFeeAboveCap());
        require(
            core.isAuthorized(quote.maker, address(this)) && core.isAuthorized(msg.sender, address(this)),
            UnauthorizedFill()
        );
        _checkPositions(offer, id, msg.sender);

        Settlement memory amounts = _settlement(quote, request.units, core.settlementFee(id, quote.tenor));
        require(
            quote.buy ? amounts.sellerAssets >= request.assetLimit : amounts.buyerAssets <= request.assetLimit,
            PriceBound()
        );
        uint256 used = core.consumed(quote.maker, offer.group);
        require(used != CANCELLATION, QuoteCancelled());
        require(used + (quote.buy ? amounts.buyerAssets : amounts.sellerAssets) <= quote.maxAssets, BudgetExceeded());

        address seller = quote.buy ? msg.sender : quote.maker;
        _prepareCollateral(offer.market, quote, digest, request, seller);
        (buyerAssets, sellerAssets) = _take(offer, abi.encode(quote, signature), request.units, digest, amounts);
        emit Filled(
            digest,
            offer.group,
            id,
            quote.maker,
            msg.sender,
            quote.buy,
            quote.tenor,
            offer.market.maturity,
            request.units,
            buyerAssets,
            sellerAssets
        );
    }

    function isRatified(Offer memory offer, bytes memory ratifierData, address taker) external view returns (bytes32) {
        require(
            msg.sender == address(core) && activeTaker != address(0) && activeTaker == taker, UnauthorizedRatification()
        );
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

    function _offer(Quote memory quote, bytes32 digest) private view returns (Offer memory) {
        return Offer({
            market: marketAt(quote.tenor, block.timestamp),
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
            maxAssets: quote.maxAssets,
            continuousFeeCap: quote.continuousFeeCap
        });
    }

    function _checkPositions(Offer memory offer, bytes32 id, address taker) private view {
        address buyer = offer.buy ? offer.maker : taker;
        address seller = offer.buy ? taker : offer.maker;
        require(core.debt(id, buyer) == 0 && core.credit(id, seller) == 0, OppositePosition());
    }

    function _settlement(Quote calldata quote, uint128 units, uint256 fee)
        private
        pure
        returns (Settlement memory amounts)
    {
        uint256 price = TickLib.tickToPrice(quote.tick);
        require(!quote.buy || price > fee, ZeroSettlement());
        if (quote.buy) {
            amounts = Settlement(uint256(units) * price / WAD, uint256(units) * (price - fee) / WAD);
        } else {
            amounts = Settlement(_ceilWad(uint256(units) * (price + fee)), _ceilWad(uint256(units) * price));
        }
        require(amounts.sellerAssets != 0 && amounts.buyerAssets != 0, ZeroSettlement());
    }

    function _prepareCollateral(
        Market memory market,
        Quote calldata quote,
        bytes32 digest,
        FillRequest calldata request,
        address seller
    ) private {
        uint256 index = request.collateralIndex;
        uint256 assets = request.collateralAssets;
        if (!quote.buy) {
            require(index == 0 && assets == 0, InvalidFill());
            index = 1;
            assets = _ceilWad(uint256(request.units) * quote.wethPerUnitWad);
            uint256 next = uint256(wethPosted[digest]) + assets;
            require(next <= quote.maxWeth, CollateralBudgetExceeded());
            // forge-lint: disable-next-line(unsafe-typecast)
            wethPosted[digest] = uint128(next);
        }
        require(index < market.collateralParams.length, InvalidFill());
        if (assets == 0) return;
        IERC20 token = IERC20(market.collateralParams[index].token);
        uint256 previous = _pull(token, seller, assets);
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

    function _take(Offer memory offer, bytes memory data, uint128 units, bytes32 digest, Settlement memory expected)
        private
        returns (uint256 buyerAssets, uint256 sellerAssets)
    {
        IERC20 token = IERC20(loanToken);
        address buyer = offer.buy ? offer.maker : msg.sender;
        address seller = offer.buy ? msg.sender : offer.maker;
        uint256 buyerBefore = token.balanceOf(buyer);
        uint256 sellerBefore = token.balanceOf(seller);
        uint256 coreBefore = token.balanceOf(address(core));
        uint256 productBefore = token.balanceOf(address(this));

        if (!offer.buy) {
            _pull(token, buyer, expected.buyerAssets);
            token.forceApprove(address(core), expected.buyerAssets);
        }
        activeDigest = digest;
        activeTaker = msg.sender;
        // The only callback ratifies through a view function. The fill lock protects all balance snapshots.
        // slither-disable-next-line reentrancy-balance
        (buyerAssets, sellerAssets) =
            core.take(offer, data, units, msg.sender, offer.buy ? seller : address(0), address(0), "");
        delete activeTaker;
        delete activeDigest;
        if (!offer.buy) token.forceApprove(address(core), 0);

        require(buyerAssets == expected.buyerAssets && sellerAssets == expected.sellerAssets, UnexpectedSettlement());
        require(
            token.balanceOf(address(this)) == productBefore && token.balanceOf(buyer) + buyerAssets == buyerBefore
                && token.balanceOf(seller) == sellerBefore + sellerAssets
                && token.balanceOf(address(core)) == coreBefore + (buyerAssets - sellerAssets),
            TokenDelta()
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
            TokenDelta()
        );
    }

    function _ceilWad(uint256 amount) private pure returns (uint256) {
        return amount == 0 ? 0 : (amount - 1) / WAD + 1;
    }
}

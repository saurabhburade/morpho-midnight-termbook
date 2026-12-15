// SPDX-License-Identifier: GPL-2.0-or-later
pragma solidity 0.8.34;

import {TermProduct} from "../src/TermProduct.sol";
import {IMidnight, Market, Offer} from "midnight/interfaces/IMidnight.sol";
import {IRatifier} from "midnight/interfaces/IRatifier.sol";
import {CALLBACK_SUCCESS} from "midnight/libraries/ConstantsLib.sol";
import {IdLib} from "midnight/libraries/IdLib.sol";
import {TestBase} from "./TestBase.sol";

/// @dev Fault injection only. This fake core can misreport an offer after the entry point opens its fill context.
contract RatificationFaultCore {
    enum Fault {
        None,
        Maturity,
        Group,
        Market,
        Direction,
        Maker,
        Taker,
        Tick,
        MaxAssets,
        MaxUnits,
        Callback,
        CallbackData,
        Receiver,
        Ratifier,
        FeeCap,
        ReduceOnly,
        Start,
        Expiry,
        Reentry,
        DifferentSignedQuote,
        FeeAfterPrecheck
    }

    error CorrectOfferRatified();
    error InvalidTakeArguments();
    error WrongRatifierReturn();

    Market private template;
    Fault public fault;
    bytes private replacementData;
    bool private inTake;

    constructor(Market memory market) {
        market.midnight = address(this);
        template = market;
    }

    function setFault(Fault selected) external {
        fault = selected;
    }

    function replaceRatifierData(bytes memory data) external {
        replacementData = data;
        fault = Fault.DifferentSignedQuote;
    }

    function toMarket(bytes32) external view returns (Market memory) {
        return template;
    }

    function touchMarket(Market memory market) external pure returns (bytes32) {
        return IdLib.toId(market);
    }

    function isAuthorized(address, address) external pure returns (bool) {
        return true;
    }

    function tickSpacing(bytes32) external pure returns (uint8) {
        return 4;
    }

    function continuousFee(bytes32) external view returns (uint32) {
        return inTake && fault == Fault.FeeAfterPrecheck ? 1 : 0;
    }

    function settlementFee(bytes32, uint256) external pure returns (uint256) {
        return 0;
    }

    function consumed(address, bytes32) external pure returns (uint128) {
        return 0;
    }

    function credit(bytes32, address) external pure returns (uint128) {
        return 0;
    }

    function debt(bytes32, address) external pure returns (uint128) {
        return 0;
    }

    function take(
        Offer memory offer,
        bytes memory ratifierData,
        uint256 units,
        address taker,
        address receiverIfTakerIsSeller,
        address takerCallback,
        bytes memory takerCallbackData
    ) external returns (uint256, uint256) {
        require(
            units == 40_000e6 && receiverIfTakerIsSeller == taker && takerCallback == address(0)
                && takerCallbackData.length == 0,
            InvalidTakeArguments()
        );
        IRatifier ratifier = IRatifier(offer.ratifier);
        Fault selected = fault;
        if (selected == Fault.Maturity) ++offer.market.maturity;
        if (selected == Fault.Group) offer.group = bytes32(uint256(77));
        if (selected == Fault.Market) ++offer.market.collateralParams[0].lltv;
        if (selected == Fault.Direction) offer.buy = false;
        if (selected == Fault.Maker) offer.maker = address(1);
        if (selected == Fault.Taker) taker = address(1);
        if (selected == Fault.Tick) offer.tick += 4;
        if (selected == Fault.MaxAssets) ++offer.maxAssets;
        if (selected == Fault.MaxUnits) ++offer.maxUnits;
        if (selected == Fault.Callback) offer.callback = address(1);
        if (selected == Fault.CallbackData) offer.callbackData = hex"01";
        if (selected == Fault.Receiver) offer.receiverIfMakerIsSeller = address(1);
        if (selected == Fault.Ratifier) offer.ratifier = address(1);
        if (selected == Fault.FeeCap) ++offer.continuousFeeCap;
        if (selected == Fault.ReduceOnly) offer.reduceOnly = true;
        if (selected == Fault.Start) --offer.start;
        if (selected == Fault.Expiry) ++offer.expiry;
        if (selected == Fault.Reentry) {
            (TermProduct.Quote memory quote, bytes memory signature) =
                abi.decode(ratifierData, (TermProduct.Quote, bytes));
            TermProduct(offer.ratifier).fill(quote, signature, TermProduct.FillRequest(40_000e6, 1, 1, 0));
        }
        if (selected == Fault.DifferentSignedQuote) ratifierData = replacementData;
        inTake = true;
        require(ratifier.isRatified(offer, ratifierData, taker) == CALLBACK_SUCCESS, WrongRatifierReturn());
        revert CorrectOfferRatified();
    }
}

contract RatificationTest is TestBase {
    RatificationFaultCore private core;
    bytes32 private template;

    function setUp() public {
        vm.chainId(1);
        vm.warp(TIME);
        _actors();
        core = new RatificationFaultCore(_canonical());
        template = IdLib.toId(core.toMarket(bytes32(0)));
        product = new TermProduct(IMidnight(address(core)), template, WETH, _tenors(), NO_BLUE_FACTORY);
        vm.mockCall(USDC, abi.encodeWithSignature("balanceOf(address)"), abi.encode(uint256(0)));
    }

    function testActiveRatifierRejectsMutationsAndAcceptsExactOffer() public {
        TermProduct.Quote memory q = _quote(true);
        q.templateCommitment = template;
        bytes memory signature = _signature(q);
        TermProduct.FillRequest memory request = _req(true, 40_000e6, 0);

        for (uint256 i; i <= uint256(RatificationFaultCore.Fault.Expiry); ++i) {
            RatificationFaultCore.Fault selected = RatificationFaultCore.Fault(i);
            bytes4 reason = TermProduct.OfferMismatch.selector;
            if (selected == RatificationFaultCore.Fault.None) {
                reason = RatificationFaultCore.CorrectOfferRatified.selector;
            }
            if (selected == RatificationFaultCore.Fault.Taker) reason = TermProduct.UnauthorizedRatification.selector;
            core.setFault(selected);
            vm.expectRevert(reason);
            vm.prank(borrower);
            product.fill(q, signature, request);
        }
    }

    function testNestedFillRevertsAtTheLockAndCanRetry() public {
        core.setFault(RatificationFaultCore.Fault.Reentry);
        _expectFault(TermProduct.ReentrancyGuardReentrantCall.selector);
        core.setFault(RatificationFaultCore.Fault.None);
        _expectFault(RatificationFaultCore.CorrectOfferRatified.selector);
    }

    function testActiveRatifierRejectsAnotherValidSignatureFromTheSameMaker() public {
        TermProduct.Quote memory replacement = _quote(true);
        replacement.templateCommitment = template;
        replacement.salt = bytes32(uint256(2));
        bytes memory signature = _signature(replacement);
        _eq(product.validateQuote(replacement, signature), product.quoteDigest(replacement));
        core.replaceRatifierData(abi.encode(replacement, signature));
        _expectFault(TermProduct.UnauthorizedRatification.selector);
    }

    function testActiveRatifierRechecksFeeCap() public {
        core.setFault(RatificationFaultCore.Fault.FeeAfterPrecheck);
        _expectFault(TermProduct.ContinuousFeeAboveCap.selector);
    }

    function _expectFault(bytes4 reason) private {
        TermProduct.Quote memory q = _quote(true);
        q.templateCommitment = template;
        bytes memory signature = _signature(q);
        vm.expectRevert(reason);
        vm.prank(borrower);
        product.fill(q, signature, _req(true, 40_000e6, 0));
    }
}

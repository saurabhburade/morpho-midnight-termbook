// SPDX-License-Identifier: GPL-2.0-or-later
pragma solidity 0.8.34;

import {ForkBase} from "./ForkBase.sol";
import {TermProduct} from "../src/TermProduct.sol";

contract MatchingForkTest is ForkBase {
    function testPartialMatchConsumesBothAndAllowsManualRemainder() public {
        TermProduct.Quote memory bid = _quote(true);
        TermProduct.Quote memory ask = _quote(false);
        bytes memory bs = _signature(bid);
        bytes memory asig = _signature(ask);
        vm.prank(third);
        (bytes32 id, uint256 paid, uint256 received) = product.matchQuotes(bid, bs, ask, asig, 25e6);
        _eq(MIDNIGHT.consumed(lender, _group(bid)), paid);
        _eq(MIDNIGHT.consumed(borrower, _group(ask)), received);
        _eq(MIDNIGHT.credit(id, lender), 25e6);
        _eq(MIDNIGHT.debt(id, borrower), 25e6);
        _eq(MIDNIGHT.collateral(id, borrower, 0), 25e15);
        _eq(product.collateralPosted(product.quoteDigest(ask)), 25e15);
        (,, uint256 extra) = _fill(ask, third, 10e6, 0);
        _eq(MIDNIGHT.consumed(borrower, _group(ask)), received + extra);
        _cancel(bid);
        vm.expectRevert(TermProduct.QuoteCancelled.selector);
        product.matchQuotes(bid, bs, ask, asig, 1e6);
        _eq(MIDNIGHT.consumed(borrower, _group(ask)), received + extra);
    }

    function testRejectNonCrossingAndRestrictedAsk() public {
        TermProduct.Quote memory bid = _quote(true);
        TermProduct.Quote memory ask = _quote(false);
        bytes memory bs = _signature(bid);
        ask.tick += 4;
        bytes memory asig = _signature(ask);
        vm.expectRevert(TermProduct.PriceBound.selector);
        product.matchQuotes(bid, bs, ask, asig, 25e6);
        ask.tick = bid.tick;
        ask.allowedTaker = third;
        asig = _signature(ask);
        vm.expectRevert(TermProduct.InvalidTaker.selector);
        product.matchQuotes(bid, bs, ask, asig, 25e6);
    }

    function testRejectInvalidBidSignatureAndAskOverfillAtomically() public {
        TermProduct.Quote memory bid = _quote(true);
        TermProduct.Quote memory ask = _quote(false);
        bytes memory bs = _signature(bid);
        bytes memory asig = _signature(ask);
        bytes memory wrong = _sign(bid, THIRD_KEY);
        vm.expectRevert(TermProduct.InvalidSignature.selector);
        product.matchQuotes(bid, wrong, ask, asig, 10e6);
        ask.maxAssets = 1e6;
        asig = _signature(ask);
        vm.expectRevert(TermProduct.BudgetExceeded.selector);
        product.matchQuotes(bid, bs, ask, asig, 10e6);
        _eq(MIDNIGHT.consumed(lender, _group(bid)), 0);
        _eq(MIDNIGHT.consumed(borrower, _group(ask)), 0);
        _eq(product.collateralPosted(product.quoteDigest(ask)), 0);
    }

    function testMismatchedTenorAndCancelledAskDoNotSettle() public {
        TermProduct.Quote memory bid = _quote(true);
        TermProduct.Quote memory ask = _quote(false);
        bytes memory bs = _signature(bid);
        ask.tenor = 30 days;
        bytes memory asig = _signature(ask);
        vm.expectRevert(TermProduct.InvalidFill.selector);
        product.matchQuotes(bid, bs, ask, asig, 10e6);
        ask.tenor = bid.tenor;
        asig = _signature(ask);
        _cancel(ask);
        vm.expectRevert(TermProduct.QuoteCancelled.selector);
        product.matchQuotes(bid, bs, ask, asig, 10e6);
        _eq(MIDNIGHT.consumed(lender, _group(bid)), 0);
    }
}

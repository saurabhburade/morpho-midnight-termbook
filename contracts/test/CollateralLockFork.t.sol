// SPDX-License-Identifier: GPL-2.0-or-later
pragma solidity 0.8.34;

import {ForkBase} from "./ForkBase.sol";
import {TermProduct} from "../src/TermProduct.sol";
import {TickLib} from "midnight/libraries/TickLib.sol";

contract CollateralLockForkTest is ForkBase {
    function _lockedAsk() private returns (TermProduct.Quote memory ask, bytes32 digest) {
        ask = _quote(false);
        ask.lockCollateral = true;
        vm.prank(borrower);
        product.lockQuoteCollateral(ask);
        digest = product.quoteDigest(ask);
    }

    function testLockedAskManualAndAutomaticFillsAfterWalletRevocation() public {
        (TermProduct.Quote memory ask, bytes32 digest) = _lockedAsk();
        uint256 walletBalance = WRAPPED.balanceOf(borrower);
        vm.startPrank(borrower);
        WRAPPED.approve(address(product), 0);
        WRAPPED.transfer(third, walletBalance);
        vm.stopPrank();
        (bytes32 id,,) = _fill(ask, lender, 10e6, 0);
        TermProduct.Quote memory bid = _quote(true);
        bytes memory bs = _signature(bid);
        bytes memory asig = _signature(ask);
        product.matchQuotes(bid, bs, ask, asig, 25e6);
        _eq(MIDNIGHT.debt(id, borrower), 35e6);
        _eq(MIDNIGHT.collateral(id, borrower, 0), 35e15);
        _eq(product.collateralPosted(digest), 35e15);
        _eq(product.collateralEscrow(digest), ask.maxCollateral - 35e15);
        _eq(WRAPPED.balanceOf(borrower), 0);
        vm.prank(borrower);
        product.withdrawQuoteCollateral(ask, true);
        _eq(WRAPPED.balanceOf(borrower), ask.maxCollateral - 35e15);
        _eq(MIDNIGHT.collateral(id, borrower, 0), 35e15);
        _eq(MIDNIGHT.consumed(borrower, _group(ask)), type(uint128).max);
    }

    function testNativeCancelAndRefundWorksAfterAuthorizationRevocation() public {
        (TermProduct.Quote memory ask, bytes32 digest) = _lockedAsk();
        bytes32 group = _group(ask);
        vm.startPrank(borrower);
        MIDNIGHT.setIsAuthorized(address(product), false, borrower);
        MIDNIGHT.setConsumed(group, type(uint128).max, borrower);
        product.withdrawQuoteCollateral(ask, false);
        vm.stopPrank();
        _eq(product.collateralEscrow(digest), 0);
        _eq(WRAPPED.balanceOf(borrower), 400 ether);
    }

    function testExpiredLockedQuoteRefundAndLiveWithdrawalRejection() public {
        (TermProduct.Quote memory ask, bytes32 digest) = _lockedAsk();
        vm.warp(ask.expiry);
        vm.expectRevert(TermProduct.QuoteStillOpen.selector);
        vm.prank(borrower);
        product.withdrawQuoteCollateral(ask, false);
        vm.warp(uint256(ask.expiry) + 1);
        vm.prank(borrower);
        product.withdrawQuoteCollateral(ask, false);
        _eq(product.collateralEscrow(digest), 0);
    }

    function testFullLoanBudgetRefundsRemainingCollateral() public {
        TermProduct.Quote memory ask = _quote(false);
        ask.lockCollateral = true;
        uint256 proceeds = (25e6 * TickLib.tickToPrice(ask.tick) + 1e18 - 1) / 1e18;
        // forge-lint: disable-next-line(unsafe-typecast)
        ask.maxAssets = uint128(proceeds);
        vm.prank(borrower);
        product.lockQuoteCollateral(ask);
        _fill(ask, lender, 25e6, 0);
        vm.prank(borrower);
        product.withdrawQuoteCollateral(ask, false);
        _eq(product.collateralEscrow(product.quoteDigest(ask)), 0);
        _eq(WRAPPED.balanceOf(borrower), 400 ether - 25e15);
    }

    function testLenderPaymentFailureRollsBackEscrowAndNativeCollateral() public {
        (TermProduct.Quote memory ask, bytes32 digest) = _lockedAsk();
        vm.prank(lender);
        USD.approve(address(product), 0);
        bytes memory signature = _signature(ask);
        vm.expectRevert();
        vm.prank(lender);
        product.fill(ask, signature, _req(false, 25e6, 0));
        _eq(product.collateralEscrow(digest), ask.maxCollateral);
        _eq(product.collateralPosted(digest), 0);
        _eq(WRAPPED.balanceOf(address(product)), ask.maxCollateral);
        _eq(MIDNIGHT.consumed(borrower, _group(ask)), 0);
    }
}

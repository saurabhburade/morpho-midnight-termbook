// SPDX-License-Identifier: GPL-2.0-or-later
pragma solidity 0.8.34;

import {TermProduct} from "../src/TermProduct.sol";
import {TickLib} from "midnight/libraries/TickLib.sol";
import {Market} from "midnight/interfaces/IMidnight.sol";
import {ForkBase} from "./ForkBase.sol";

contract RevolvingForkTest is ForkBase {
    function _bid() private view returns (TermProduct.Quote memory q) {
        q = _quote(true);
        q.revolving = true;
        // Tick prices are at most WAD, so this is bounded by UNITS.
        // forge-lint: disable-next-line(unsafe-typecast)
        q.maxAssets = uint128(uint256(UNITS) * TickLib.tickToPrice(q.tick) / 1e18);
    }

    function _remaining(TermProduct.Quote memory q) private view returns (uint128 remaining) {
        (,,, remaining,,) = product.quoteStatus(q);
    }

    function testRevolvingPartialThenFullRedemptionAndRefill() public {
        TermProduct.Quote memory q = _bid();
        (bytes32 id,,) = _fill(q, borrower, UNITS, COLLATERAL);
        Market memory market = MIDNIGHT.toMarket(id);
        _eq(_remaining(q), 0);
        vm.prank(borrower);
        MIDNIGHT.repay(market, UNITS, borrower, address(0), "");
        _eq(_remaining(q), 0);
        vm.prank(lender);
        product.redeemAndReplenish(q, id, UNITS / 2);
        _eq(_remaining(q), q.maxAssets / 2);
        _expectFill(TermProduct.BudgetExceeded.selector, q, third, _req(true, UNITS, COLLATERAL));
        vm.prank(lender);
        product.redeemAndReplenish(q, id, UNITS / 2);
        _eq(_remaining(q), q.maxAssets);
        vm.expectRevert(TermProduct.InvalidFill.selector);
        vm.prank(lender);
        product.redeemAndReplenish(q, id, 1);
        vm.warp(START + 1);
        (bytes32 next,,) = _fill(q, third, UNITS, COLLATERAL);
        require(next != id);
        _eq(_remaining(q), 0);
        _eq(MIDNIGHT.consumed(lender, _group(q)), 2 * uint256(q.maxAssets));
    }

    function testSameMarketQuotesKeepSeparateCapsAndRoundDown() public {
        TermProduct.Quote memory first = _bid();
        TermProduct.Quote memory second = _bid();
        second.salt = bytes32(uint256(2));
        (bytes32 id,,) = _fill(first, borrower, UNITS, COLLATERAL);
        (bytes32 other,,) = _fill(second, third, UNITS, COLLATERAL);
        _eq(id, other);
        Market memory market = MIDNIGHT.toMarket(id);
        vm.prank(borrower);
        MIDNIGHT.repay(market, UNITS, borrower, address(0), "");
        uint128 part = UNITS / 3;
        vm.prank(lender);
        product.redeemAndReplenish(first, id, part);
        _eq(_remaining(first), uint256(first.maxAssets) * part / UNITS);
        _eq(_remaining(second), 0);
        vm.prank(lender);
        product.redeemAndReplenish(first, id, UNITS - part);
        _eq(_remaining(first), first.maxAssets);
        _eq(_remaining(second), 0);
        vm.prank(third);
        MIDNIGHT.repay(market, UNITS, third, address(0), "");
        vm.prank(lender);
        MIDNIGHT.withdraw(market, UNITS, lender, lender);
        _eq(_remaining(second), 0);
    }

    function testRevolvingWithdrawalGuardsAndCancellation() public {
        TermProduct.Quote memory q = _bid();
        (bytes32 id,,) = _fill(q, borrower, UNITS, COLLATERAL);
        vm.expectRevert(TermProduct.InvalidQuote.selector);
        vm.prank(third);
        product.redeemAndReplenish(q, id, UNITS);
        vm.expectRevert(TermProduct.InvalidFill.selector);
        vm.prank(lender);
        product.redeemAndReplenish(q, TEMPLATE, UNITS);
        vm.expectRevert();
        vm.prank(lender);
        product.redeemAndReplenish(q, id, UNITS);
        _eq(_remaining(q), 0);
        Market memory market = MIDNIGHT.toMarket(id);
        vm.prank(borrower);
        MIDNIGHT.repay(market, UNITS, borrower, address(0), "");
        bytes32 group = _group(q);
        vm.prank(lender);
        MIDNIGHT.setConsumed(group, type(uint128).max, lender);
        vm.expectRevert(TermProduct.QuoteCancelled.selector);
        vm.prank(lender);
        product.redeemAndReplenish(q, id, UNITS);
        vm.prank(lender);
        MIDNIGHT.withdraw(market, UNITS, lender, lender);
        _eq(_remaining(q), 0);
    }

    function testExpiredRevolvingQuoteOnlyAllowsNativeRedemption() public {
        TermProduct.Quote memory q = _bid();
        (bytes32 id,,) = _fill(q, borrower, UNITS, COLLATERAL);
        Market memory market = MIDNIGHT.toMarket(id);
        vm.prank(borrower);
        MIDNIGHT.repay(market, UNITS, borrower, address(0), "");
        vm.prank(lender);
        product.redeemAndReplenish(q, id, UNITS / 2);
        vm.warp(uint256(q.expiry) + 1);
        _eq(_remaining(q), 0);
        vm.expectRevert(TermProduct.OutsideWindow.selector);
        vm.prank(lender);
        product.redeemAndReplenish(q, id, UNITS / 2);
        vm.prank(lender);
        MIDNIGHT.withdraw(market, UNITS / 2, lender, lender);
    }
}

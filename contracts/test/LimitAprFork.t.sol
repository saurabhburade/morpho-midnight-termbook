// SPDX-License-Identifier: GPL-2.0-or-later
pragma solidity 0.8.34;

import {ForkBase} from "./ForkBase.sol";
import {TermProduct} from "../src/TermProduct.sol";

contract LimitAprForkTest is ForkBase {
    function setUp() public override {
        super.setUp();
        vm.chainId(31337);
    }

    function _limit(bool buy, uint16 bps) private view returns (TermProduct.Quote memory q) {
        q = _quote(buy);
        q.tick = 0x8000 + bps;
        q.tenor = 30 days;
        q.maxAssets = 100e6;
    }

    function testWalletTenPercent() external {
        TermProduct.Quote memory q = _limit(true, 1000);
        (bytes32 id, uint256 paid, uint256 received) = _fill(q, borrower, 100_821_918, 1 ether);
        _eq(paid, 100e6);
        _eq(received, 100e6);
        _eq(MIDNIGHT.credit(id, lender), 100_821_918);
        _eq(MIDNIGHT.debt(id, borrower), 100_821_918);
    }

    function testBluePartialMatchAndManualRemainder() external {
        TermProduct.Quote memory q = _limit(true, 800);
        q.blueMarketId = BLUE_MARKET;
        _supplyBlue(q, 101e6);
        uint256 balance = USD.balanceOf(lender);
        vm.prank(lender);
        require(USD.approve(address(MIDNIGHT), 0));
        TermProduct.Quote memory ask = _limit(false, 900);
        (bytes32 first,, uint256 received) = product.matchQuotes(q, _signature(q), ask, _signature(ask), 40_263_014);
        _eq(received, 40e6);
        _eq(MIDNIGHT.consumed(borrower, _group(ask)), 40e6);
        _eq(MIDNIGHT.consumed(lender, _group(q)), 40e6);
        _eq(MIDNIGHT.credit(first, lender), 40_263_014);
        vm.warp(START + 60);
        (bytes32 second, uint256 paid,) = _fill(q, borrower, 60_394_521, 1 ether);
        require(first != second);
        _eq(paid, 60e6);
        _eq(USD.balanceOf(lender), balance);
        _eq(MIDNIGHT.debt(second, borrower), 60_394_521);
        _eq(MIDNIGHT.consumed(lender, _group(q)), 100e6);
        (, uint256 rest) = product.blueBidCapacity(q, block.timestamp);
        require(rest > 0 && rest < 2e6);
        _expectFill(TermProduct.BudgetExceeded.selector, q, borrower, _req(true, 100_657_535, 1 ether));
    }

    function testAskManualAndRejectNonCrossing() external {
        TermProduct.Quote memory ask = _limit(false, 800);
        TermProduct.Quote memory bid = _limit(true, 801);
        bytes memory bs = _signature(bid);
        bytes memory sig = _signature(ask);
        vm.expectRevert(TermProduct.PriceBound.selector);
        product.matchQuotes(bid, bs, ask, sig, 100_658_357);
        (bytes32 id, uint256 paid,) = _fill(ask, lender, 100_657_535, 0);
        _eq(paid, 100e6);
        _eq(MIDNIGHT.credit(id, lender), 100_657_535);
        _eq(MIDNIGHT.consumed(borrower, _group(ask)), 100e6);
    }
}

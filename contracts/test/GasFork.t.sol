// SPDX-License-Identifier: GPL-2.0-or-later
pragma solidity 0.8.34;

import {TermProduct} from "../src/TermProduct.sol";
import {Market} from "midnight/interfaces/IMidnight.sol";
import {ForkBase} from "./ForkBase.sol";

contract ForkGasTest is ForkBase {
    function testGas_Deployment() public {
        uint32[] memory tenors = _tenors();
        uint256 beforeCreation = gasleft();
        new TermProduct(MIDNIGHT, TEMPLATE, WETH, tenors, ETH_BLUE_FACTORY);
        uint256 used = beforeCreation - gasleft();
        vm.snapshotValue("fork", "deployment", used);
    }

    function testGas_FirstBidAndLaterNewMaturityPartial() public {
        TermProduct.Quote memory q = _quote(true);
        _fill(q, borrower, UNITS / 2, COLLATERAL);
        vm.snapshotGasLastCall("fork", "bid-first-partial");
        vm.warp(START + 1);
        _fill(q, third, UNITS / 2, COLLATERAL);
        vm.snapshotGasLastCall("fork", "bid-later-partial-new-maturity");
    }

    function testGas_BidFullInitializedMarket() public {
        TermProduct.Quote memory q = _quote(true);
        q.tick = 6744;
        q.maxAssets = UNITS;
        MIDNIGHT.touchMarket(product.marketAt(q.tenor, START));
        _fill(q, borrower, UNITS, COLLATERAL);
        vm.snapshotGasLastCall("fork", "bid-full-preinitialized");
    }

    function testGas_AskFirstPartialAndLaterPartial() public {
        TermProduct.Quote memory q = _quote(false);
        _fill(q, third, UNITS / 4, 0);
        vm.snapshotGasLastCall("fork", "ask-first-partial");
        vm.warp(START + 1);
        _fill(q, third, UNITS / 4, 0);
        vm.snapshotGasLastCall("fork", "ask-later-partial-new-maturity");
    }

    function testGas_AskFullInitializedMarket() public {
        TermProduct.Quote memory q = _quote(false);
        q.tick = 6744;
        q.maxAssets = UNITS / 4;
        MIDNIGHT.touchMarket(product.marketAt(q.tenor, START));
        _fill(q, third, UNITS / 4, 0);
        vm.snapshotGasLastCall("fork", "ask-full-preinitialized");
    }

    function testGas_CancelAndRevertedFill() public {
        TermProduct.Quote memory q = _quote(true);
        _cancel(q);
        vm.snapshotGasLastCall("fork", "cancel");
        bytes memory signature = _signature(q);
        TermProduct.FillRequest memory request = _req(true, UNITS, COLLATERAL);
        vm.expectRevert(TermProduct.QuoteCancelled.selector);
        vm.prank(borrower);
        uint256 beforeFill = gasleft();
        product.fill(q, signature, request);
        uint256 used = beforeFill - gasleft();
        vm.snapshotValue("fork", "reverted-fill", used);
    }

    function testGas_HealthLiquidation() public {
        (Market memory market,) = _open();
        _price(700e24);
        _payOrSeize(market, UNITS, false);
        vm.snapshotGasLastCall("fork", "health-liquidation");
    }

    function testGas_PostMaturityLiquidation() public {
        (Market memory market,) = _open();
        vm.warp(market.maturity + 1);
        _payOrSeize(market, UNITS, true);
        vm.snapshotGasLastCall("fork", "post-maturity-liquidation");
    }

    function testGas_RepayRedeemAndWithdraw() public {
        (Market memory market,) = _open();
        vm.prank(borrower);
        MIDNIGHT.repay(market, UNITS, borrower, address(0), "");
        vm.snapshotGasLastCall("fork", "repay");
        vm.prank(lender);
        MIDNIGHT.withdraw(market, UNITS, lender, lender);
        vm.snapshotGasLastCall("fork", "redeem");
        vm.prank(borrower);
        MIDNIGHT.withdrawCollateral(market, 1, COLLATERAL, borrower, borrower);
        vm.snapshotGasLastCall("fork", "collateral-withdraw");
    }
}

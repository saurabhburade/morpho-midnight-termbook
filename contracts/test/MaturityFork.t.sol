// SPDX-License-Identifier: GPL-2.0-or-later
pragma solidity 0.8.34;

import {TermProduct} from "../src/TermProduct.sol";
import {IMidnight, Market} from "midnight/interfaces/IMidnight.sol";
import {IOracle} from "midnight/interfaces/IOracle.sol";
import {maxLif} from "midnight/libraries/ConstantsLib.sol";
import {ForkBase, WrappedEther} from "./ForkBase.sol";

contract MaturityForkTest is ForkBase {
    function _repay(Market memory market, uint256 units) private {
        vm.prank(borrower);
        MIDNIGHT.repay(market, units, borrower, address(0), "");
    }

    function _liquidationMustFail(Market memory market, uint256 units, bool post, bytes4 reason) private {
        vm.expectRevert(reason);
        vm.prank(third);
        MIDNIGHT.liquidate(market, 0, 0, units, borrower, post, third, address(0), "");
    }

    function testPartialRepayThenRedeemBeforeMaturity() public {
        (Market memory market, bytes32 id) = _open();
        vm.warp(market.maturity - 1);
        uint256 repaid = UNITS / 4;
        uint256 borrowerBefore = USD.balanceOf(borrower);
        uint256 lenderBefore = USD.balanceOf(lender);
        uint256 coreBefore = USD.balanceOf(address(MIDNIGHT));
        _eq(MIDNIGHT.debt(id, borrower), UNITS);
        _eq(MIDNIGHT.credit(id, lender), UNITS);
        _eq(MIDNIGHT.withdrawable(id), 0);

        _repay(market, repaid);
        _eq(MIDNIGHT.debt(id, borrower), UNITS - repaid);
        _eq(MIDNIGHT.credit(id, lender), UNITS);
        _eq(MIDNIGHT.withdrawable(id), repaid);
        _eq(USD.balanceOf(borrower), borrowerBefore - repaid);
        _eq(USD.balanceOf(lender), lenderBefore);
        _eq(USD.balanceOf(address(MIDNIGHT)), coreBefore + repaid);

        vm.expectRevert();
        vm.prank(lender);
        MIDNIGHT.withdraw(market, repaid + 1, lender, lender);

        vm.prank(lender);
        MIDNIGHT.withdraw(market, repaid, lender, lender);
        _eq(MIDNIGHT.debt(id, borrower), UNITS - repaid);
        _eq(MIDNIGHT.credit(id, lender), UNITS - repaid);
        _eq(MIDNIGHT.withdrawable(id), 0);
        _eq(USD.balanceOf(borrower), borrowerBefore - repaid);
        _eq(USD.balanceOf(lender), lenderBefore + repaid);
        _eq(USD.balanceOf(address(MIDNIGHT)), coreBefore);
    }

    function testPartialRepayFullAtMaturityThenRedeemAndReleaseCollateral() public {
        (Market memory market, bytes32 id) = _open();
        vm.prank(lender);
        vm.expectRevert();
        MIDNIGHT.withdraw(market, UNITS, lender, lender);
        _eq(MIDNIGHT.credit(id, lender), UNITS);
        uint256 borrowerBefore = USD.balanceOf(borrower);
        _repay(market, UNITS / 4);
        _eq(MIDNIGHT.withdrawable(id), UNITS / 4);
        _eq(MIDNIGHT.debt(id, borrower), UNITS - UNITS / 4);
        vm.expectRevert(IMidnight.UnhealthyBorrower.selector);
        vm.prank(borrower);
        MIDNIGHT.withdrawCollateral(market, 0, COLLATERAL, borrower, borrower);
        _eq(MIDNIGHT.collateral(id, borrower, 0), COLLATERAL);
        vm.warp(market.maturity);
        _repay(market, UNITS - UNITS / 4);
        _eq(USD.balanceOf(borrower), borrowerBefore - UNITS);
        _eq(MIDNIGHT.debt(id, borrower), 0);
        _eq(MIDNIGHT.withdrawable(id), UNITS);
        uint256 lenderBefore = USD.balanceOf(lender);
        vm.prank(lender);
        MIDNIGHT.withdraw(market, UNITS, lender, lender);
        _eq(USD.balanceOf(lender), lenderBefore + UNITS);
        _eq(MIDNIGHT.withdrawable(id), 0);
        _eq(MIDNIGHT.credit(id, lender), 0);
        uint256 borrowerWeth = WRAPPED.balanceOf(borrower);
        vm.prank(borrower);
        MIDNIGHT.withdrawCollateral(market, 0, COLLATERAL, borrower, borrower);
        _eq(WRAPPED.balanceOf(borrower), borrowerWeth + COLLATERAL);
        _eq(MIDNIGHT.collateral(id, borrower, 0), 0);
    }

    function testRepayAndReleaseCollateralInOneTransaction() public {
        (Market memory market, bytes32 id) = _open();
        uint256 borrowerLoanBefore = USD.balanceOf(borrower);
        uint256 borrowerCollateralBefore = WRAPPED.balanceOf(borrower);
        bytes[] memory calls = new bytes[](2);
        calls[0] = abi.encodeCall(IMidnight.repay, (market, UNITS, borrower, address(0), ""));
        calls[1] = abi.encodeCall(IMidnight.withdrawCollateral, (market, 0, COLLATERAL + 1, borrower, borrower));

        vm.expectRevert();
        vm.prank(borrower);
        MIDNIGHT.multicall(calls);
        _eq(USD.balanceOf(borrower), borrowerLoanBefore);
        _eq(MIDNIGHT.debt(id, borrower), UNITS);
        _eq(MIDNIGHT.collateral(id, borrower, 0), COLLATERAL);
        _eq(MIDNIGHT.withdrawable(id), 0);

        calls[1] = abi.encodeCall(IMidnight.withdrawCollateral, (market, 0, COLLATERAL, borrower, borrower));
        vm.prank(borrower);
        MIDNIGHT.multicall(calls);
        _eq(USD.balanceOf(borrower), borrowerLoanBefore - UNITS);
        _eq(WRAPPED.balanceOf(borrower), borrowerCollateralBefore + COLLATERAL);
        _eq(MIDNIGHT.debt(id, borrower), 0);
        _eq(MIDNIGHT.collateral(id, borrower, 0), 0);
        _eq(MIDNIGHT.credit(id, lender), UNITS);
        _eq(MIDNIGHT.withdrawable(id), UNITS);
    }

    function testUnmodifiedOracleHealthyAtBoundaryAndOverdueIncentiveRamp() public {
        (Market memory market, bytes32 id) = _open();
        require(MIDNIGHT.isHealthy(market, id, borrower));
        uint256 oraclePrice = IOracle(WETH_ORACLE).price();
        vm.warp(market.maturity - 1);
        _liquidationMustFail(market, 1000e6, true, IMidnight.NotLiquidatable.selector);
        _liquidationMustFail(market, 1000e6, false, IMidnight.NotLiquidatable.selector);
        vm.warp(market.maturity);
        _liquidationMustFail(market, 1000e6, true, IMidnight.NotLiquidatable.selector);
        _liquidationMustFail(market, 1000e6, false, IMidnight.NotLiquidatable.selector);
        uint256 liquidatorStart = WRAPPED.balanceOf(third);
        uint256 usdStart = USD.balanceOf(third);
        uint256 collateralLeft = COLLATERAL;
        collateralLeft -= this.checkRampedSeizure(market, id, oraclePrice, 1, 1000e6, collateralLeft);
        collateralLeft -= this.checkRampedSeizure(market, id, oraclePrice, 30 minutes, 1000e6, collateralLeft);
        collateralLeft -= this.checkRampedSeizure(market, id, oraclePrice, 60 minutes, 1000e6, collateralLeft);
        collateralLeft -= this.checkRampedSeizure(market, id, oraclePrice, 61 minutes, UNITS - 3000e6, collateralLeft);
        _eq(MIDNIGHT.debt(id, borrower), 0);
        _eq(MIDNIGHT.withdrawable(id), UNITS);
        _eq(MIDNIGHT.credit(id, lender), UNITS);
        _eq(WRAPPED.balanceOf(third), liquidatorStart + COLLATERAL - collateralLeft);
        _eq(USD.balanceOf(third), usdStart - UNITS);
        _liquidationMustFail(market, 1, true, IMidnight.NotBorrower.selector);
    }

    function checkRampedSeizure(
        Market memory market,
        bytes32 id,
        uint256 oraclePrice,
        uint256 delay,
        uint256 units,
        uint256 collateralBefore
    ) external returns (uint256 seized) {
        uint256 max = maxLif(market.collateralParams[0].lltv, market.collateralParams[0].liquidationCursor);
        vm.warp(market.maturity + delay);
        uint256 ramp = delay < 60 minutes ? delay : 60 minutes;
        uint256 incentive = 1e18 + (max - 1e18) * ramp / (60 minutes);
        // Midnight floors the two conversions independently.
        // forge-lint: disable-next-line(divide-before-multiply)
        uint256 expected = (units * incentive / 1e18) * 1e36 / oraclePrice;
        uint256 paid;
        (seized, paid) = _payOrSeize(market, units, true);
        _eq(paid, units);
        _eq(seized, expected);
        _eq(MIDNIGHT.collateral(id, borrower, 0), collateralBefore - expected);
    }

    function testLateRepaymentWinsLiquidationRaceAndReverseOrdering() public {
        (Market memory market, bytes32 id) = _open();
        vm.warp(market.maturity + 1);
        uint256 checkpoint = vm.snapshotState();
        _repay(market, UNITS);
        _liquidationMustFail(market, UNITS, true, IMidnight.NotBorrower.selector);
        _eq(MIDNIGHT.debt(id, borrower), 0);
        require(vm.revertToStateAndDelete(checkpoint));
        _payOrSeize(market, UNITS, true);
        vm.expectRevert();
        vm.prank(borrower);
        MIDNIGHT.repay(market, UNITS, borrower, address(0), "");
        _eq(MIDNIGHT.withdrawable(id), UNITS);
    }

    function testRecoveryCloseFactorAndOverdueNoRcfOnLargeMildlyUnhealthyLoan() public {
        TermProduct.Quote memory q = _quote(true);
        q.maxAssets = 700_000e6;
        vm.deal(borrower, 500 ether);
        vm.prank(borrower);
        WrappedEther(WETH).deposit{value: 400 ether}();
        (bytes32 id,,) = _fill(q, borrower, 600_000e6, 600 ether);
        Market memory market = MIDNIGHT.toMarket(id);
        require(MIDNIGHT.isHealthy(market, id, borrower));
        _price(1150e24);
        require(!MIDNIGHT.isHealthy(market, id, borrower));
        _liquidationMustFail(market, 200_000e6, false, IMidnight.RecoveryCloseFactorConditionsViolated.selector);
        (uint256 seized, uint256 paid) = _payOrSeize(market, 10_000e6, false);
        require(seized > 0 && paid == 10_000e6);
        vm.warp(market.maturity + 1);
        _liquidationMustFail(market, 200_000e6, false, IMidnight.RecoveryCloseFactorConditionsViolated.selector);
        (seized, paid) = _payOrSeize(market, 10_000e6, false);
        require(seized > 0 && paid == 10_000e6);
        _payOrSeize(market, 190_000e6, true);
        _eq(MIDNIGHT.debt(id, borrower), 390_000e6);
    }

    function testHealthLiquidationNoDustExemptionBeforeAndExactlyAtMaturityAndPaymentRollback() public {
        (Market memory market, bytes32 id) = _open();
        _price(700e24);
        require(!MIDNIGHT.isHealthy(market, id, borrower));
        uint256 checkpoint = vm.snapshotState();
        _liquidationMustFail(market, UNITS, false, IMidnight.RecoveryCloseFactorConditionsViolated.selector);
        _payOrSeize(market, 1000e6, false);
        _eq(MIDNIGHT.debt(id, borrower), UNITS - 1000e6);
        require(vm.revertToStateAndDelete(checkpoint));
        vm.warp(market.maturity);

        vm.prank(third);
        require(USD.approve(address(MIDNIGHT), 0));
        _assertLiquidationFundingRollback(market, id);
        vm.prank(third);
        require(USD.approve(address(MIDNIGHT), UNITS));

        uint256 funds = USD.balanceOf(third);
        vm.prank(third);
        require(USD.transfer(address(this), funds));
        _assertLiquidationFundingRollback(market, id);
        require(USD.transfer(third, funds));

        _payOrSeize(market, 1000e6, false);
        _eq(MIDNIGHT.debt(id, borrower), UNITS - 1000e6);
    }

    function _assertLiquidationFundingRollback(Market memory market, bytes32 id) private {
        uint256 collateralBefore = MIDNIGHT.collateral(id, borrower, 0);
        uint256 liquidatorWeth = WRAPPED.balanceOf(third);
        uint256 liquidatorUsd = USD.balanceOf(third);
        vm.expectRevert();
        vm.prank(third);
        MIDNIGHT.liquidate(market, 0, 0, 1000e6, borrower, false, third, address(0), "");
        _eq(MIDNIGHT.debt(id, borrower), UNITS);
        _eq(MIDNIGHT.collateral(id, borrower, 0), collateralBefore);
        _eq(WRAPPED.balanceOf(third), liquidatorWeth);
        _eq(USD.balanceOf(third), liquidatorUsd);
        _eq(MIDNIGHT.credit(id, lender), UNITS);
        _eq(MIDNIGHT.withdrawable(id), 0);
    }

    function testInsolvencySocializesOnlyAffectedMaturityAndAdjustsRedeemableCredit() public {
        (Market memory market, bytes32 first) = _open();
        vm.warp(START + 10);
        (, bytes32 other) = _open();
        _price(200e24);
        vm.warp(market.maturity + 1);
        _payOrSeize(market, 0, true);
        uint256 remaining = MIDNIGHT.debt(first, borrower);
        require(remaining > 0 && remaining < UNITS);
        require(MIDNIGHT.lossFactor(first) > 0);
        (uint128 netCredit,,) = MIDNIGHT.updatePositionView(market, first, lender);
        require(netCredit <= remaining && netCredit < UNITS);
        _eq(MIDNIGHT.withdrawable(first), 0);
        _eq(MIDNIGHT.collateral(first, borrower, 0), COLLATERAL);
        _eq(MIDNIGHT.lossFactor(other), 0);
        _eq(MIDNIGHT.credit(other, lender), UNITS);
        _eq(MIDNIGHT.debt(other, borrower), UNITS);
        _eq(MIDNIGHT.collateral(other, borrower, 0), COLLATERAL);
        _repay(market, remaining);
        vm.prank(lender);
        MIDNIGHT.withdraw(market, netCredit, lender, lender);
        _eq(MIDNIGHT.credit(first, lender), 0);
        _eq(MIDNIGHT.credit(other, lender), UNITS);
    }
}

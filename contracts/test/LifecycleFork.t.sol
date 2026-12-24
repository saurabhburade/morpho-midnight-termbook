// SPDX-License-Identifier: GPL-2.0-or-later
pragma solidity 0.8.34;

import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {TermProduct} from "../src/TermProduct.sol";
import {IMidnight, Market} from "midnight/interfaces/IMidnight.sol";
import {IOracle} from "midnight/interfaces/IOracle.sol";
import {IdLib} from "midnight/libraries/IdLib.sol";
import {maxLif} from "midnight/libraries/ConstantsLib.sol";
import {ForkBase} from "./ForkBase.sol";
import {TestBase} from "./TestBase.sol";

contract LifecycleHandler is TestBase {
    uint256 private constant STRESSED_PRICE = 700e24;
    IERC20 private constant USD = IERC20(USDC);
    IERC20 private constant WRAPPED = IERC20(WETH);

    Market private market;
    bytes32 private immutable id;
    uint256 private immutable initialDebt;
    uint256 private immutable initialCollateral;
    uint256[4] private loanBalance;
    uint256[4] private collateralBalance;
    uint256 private repaid;
    uint256 private liquidated;
    uint256 private redeemed;
    uint256 private seized;
    uint256 private released;

    constructor(Market memory opened, address creditor, address debtor, address liquidator) {
        market = opened;
        id = IdLib.toId(opened);
        lender = creditor;
        borrower = debtor;
        third = liquidator;
        initialDebt = MIDNIGHT.debt(id, borrower);
        initialCollateral = MIDNIGHT.collateral(id, borrower, 0);
        require(initialDebt != 0 && initialCollateral != 0, "lifecycle fixture is empty");
        address[4] memory users = [borrower, lender, third, address(MIDNIGHT)];
        for (uint256 i; i < users.length; ++i) {
            loanBalance[i] = USD.balanceOf(users[i]);
            collateralBalance[i] = WRAPPED.balanceOf(users[i]);
        }
    }

    function progress(uint8 action, uint128 size, uint8 phase) external {
        uint256 operation = action % 6;
        uint256 debt = initialDebt - repaid - liquidated;
        if (operation == 0) {
            _advance(phase);
        } else if (operation == 1 && debt != 0) {
            uint256 units = _size(size, debt);
            vm.prank(borrower);
            MIDNIGHT.repay(market, units, borrower, address(0), "");
            repaid += units;
        } else if (operation == 2 && repaid + liquidated > redeemed) {
            uint256 units = _size(size, repaid + liquidated - redeemed);
            vm.prank(lender);
            MIDNIGHT.withdraw(market, units, lender, lender);
            redeemed += units;
        } else if (operation == 3 && debt == 0 && initialCollateral > seized + released) {
            uint256 assets = _size(size, initialCollateral - seized - released);
            vm.prank(borrower);
            MIDNIGHT.withdrawCollateral(market, 0, assets, borrower, borrower);
            released += assets;
        } else if (operation == 4 && debt != 0) {
            _postMaturityTake(_size(size, debt));
        } else if (operation == 5 && debt != 0) {
            vm.mockCall(WETH_ORACLE, abi.encodeCall(IOracle.price, ()), abi.encode(STRESSED_PRICE));
            if (!MIDNIGHT.isHealthy(market, id, borrower)) _liquidate(_size(size, debt), false, STRESSED_PRICE);
            vm.clearMockedCalls();
        }
    }

    function _advance(uint8 phase) private {
        uint256 maturity = market.maturity;
        uint256[6] memory boundaries =
            [maturity - 1, maturity, maturity + 1, maturity + 30 minutes, maturity + 60 minutes, maturity + 61 minutes];
        uint256 next = boundaries[phase % boundaries.length];
        if (next > block.timestamp) vm.warp(next);
    }

    function _postMaturityTake(uint256 units) private {
        if (block.timestamp <= market.maturity) {
            vm.expectRevert(IMidnight.NotLiquidatable.selector);
            vm.prank(third);
            MIDNIGHT.liquidate(market, 0, 0, units, borrower, true, third, address(0), "");
            return;
        }
        _liquidate(units, true, IOracle(WETH_ORACLE).price());
    }

    function _liquidate(uint256 units, bool postMaturity, uint256 oraclePrice) private {
        uint256 incentive = maxLif(market.collateralParams[0].lltv, market.collateralParams[0].liquidationCursor);
        if (postMaturity) {
            uint256 elapsed = block.timestamp - market.maturity;
            uint256 ramp = elapsed < 1 hours ? elapsed : 1 hours;
            incentive = 1e18 + (incentive - 1e18) * ramp / 1 hours;
        }
        // Midnight floors the repayment and collateral conversions independently.
        // forge-lint: disable-next-line(divide-before-multiply)
        uint256 collateralOut = (units * incentive / 1e18) * 1e36 / oraclePrice;
        vm.prank(third);
        try MIDNIGHT.liquidate(market, 0, 0, units, borrower, postMaturity, third, address(0), "") returns (
            uint256 actualSeized, uint256 paid
        ) {
            _eq(actualSeized, collateralOut);
            _eq(paid, units);
            liquidated += units;
            seized += collateralOut;
        } catch (bytes memory reason) {
            // With no dust exemption the core must reject repayments beyond health recovery.
            require(!postMaturity && bytes4(reason) == IMidnight.RecoveryCloseFactorConditionsViolated.selector);
            _eq(MIDNIGHT.debt(id, borrower), initialDebt - repaid - liquidated);
        }
    }

    function _size(uint128 proposed, uint256 cap) private pure returns (uint256) {
        return proposed % 4 == 0 ? cap : 1 + proposed % cap;
    }

    function assertLedger() external view {
        _eq(MIDNIGHT.debt(id, borrower), initialDebt - repaid - liquidated);
        _eq(MIDNIGHT.credit(id, lender), initialDebt - redeemed);
        _eq(MIDNIGHT.withdrawable(id), repaid + liquidated - redeemed);
        _eq(MIDNIGHT.collateral(id, borrower, 0), initialCollateral - seized - released);
        _eq(MIDNIGHT.lossFactor(id), 0);
        _eq(USD.balanceOf(borrower), loanBalance[0] - repaid);
        _eq(USD.balanceOf(lender), loanBalance[1] + redeemed);
        _eq(USD.balanceOf(third), loanBalance[2] - liquidated);
        _eq(USD.balanceOf(address(MIDNIGHT)), loanBalance[3] + repaid + liquidated - redeemed);
        _eq(WRAPPED.balanceOf(borrower), collateralBalance[0] + released);
        _eq(WRAPPED.balanceOf(lender), collateralBalance[1]);
        _eq(WRAPPED.balanceOf(third), collateralBalance[2] + seized);
        _eq(WRAPPED.balanceOf(address(MIDNIGHT)), collateralBalance[3] - seized - released);
    }
}

contract LifecycleForkInvariantTest is ForkBase {
    LifecycleHandler private handler;
    bytes32 private otherMarket;

    function setUp() public override {
        super.setUp();
        (Market memory active,) = _open();
        TermProduct.Quote memory quote = _quote(true);
        quote.tenor = 180 days;
        (otherMarket,,) = _fill(quote, borrower, UNITS, COLLATERAL);
        handler = new LifecycleHandler(active, lender, borrower, third);
    }

    function targetContracts() external view returns (address[] memory targets) {
        targets = new address[](1);
        targets[0] = address(handler);
    }

    function targetSenders() external view returns (address[] memory senders) {
        senders = new address[](3);
        senders[0] = lender;
        senders[1] = borrower;
        senders[2] = third;
    }

    function invariant_LoanLifecycleReconcilesBalancesAndIsolatesMaturities() public view {
        handler.assertLedger();
        _eq(MIDNIGHT.debt(otherMarket, borrower), UNITS);
        _eq(MIDNIGHT.credit(otherMarket, lender), UNITS);
        _eq(MIDNIGHT.collateral(otherMarket, borrower, 0), COLLATERAL);
        _eq(MIDNIGHT.withdrawable(otherMarket), 0);
        _eq(MIDNIGHT.lossFactor(otherMarket), 0);
        _eq(USD.balanceOf(address(product)), 0);
        _eq(WRAPPED.balanceOf(address(product)), 0);
    }
}

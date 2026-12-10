// SPDX-License-Identifier: GPL-2.0-or-later
pragma solidity 0.8.34;

import {TermProduct} from "../src/TermProduct.sol";
import {IMidnight, Market, Offer} from "midnight/interfaces/IMidnight.sol";
import {IOracle} from "midnight/interfaces/IOracle.sol";
import {IdLib} from "midnight/libraries/IdLib.sol";
import {TickLib} from "midnight/libraries/TickLib.sol";
import {ForkBase} from "./ForkBase.sol";

contract SettlementForkTest is ForkBase {
    function testRealBidRollingMarketsSharedBudgetAndSameTimestampAggregation() public {
        TermProduct.Quote memory q = _quote(true);
        uint128 units = 10_000e6;
        uint256 expected = uint256(units) * TickLib.tickToPrice(q.tick) / 1e18;
        (bytes32 first, uint256 paid, uint256 proceeds) = _fill(q, borrower, units, COLLATERAL);
        _eq(paid, expected);
        _eq(proceeds, expected);
        (bytes32 same,,) = _fill(q, borrower, units, 0);
        _eq(same, first);
        vm.warp(START + 1);
        uint256 fees = MIDNIGHT.claimableSettlementFee(USDC);
        uint256 lenderBefore = USD.balanceOf(lender);
        uint256 thirdBefore = USD.balanceOf(third);
        (bytes32 later,,) = _fill(q, third, units, COLLATERAL);
        require(later != first, "same maturity id");
        _eq(MIDNIGHT.consumed(lender, _group(q)), 3 * expected);
        _eq(MIDNIGHT.debt(first, borrower), 2 * units);
        _eq(MIDNIGHT.credit(first, lender), 2 * units);
        _eq(MIDNIGHT.collateral(first, borrower, 1), COLLATERAL);
        _eq(MIDNIGHT.debt(first, third), 0);
        _eq(MIDNIGHT.debt(later, third), units);
        _eq(MIDNIGHT.collateral(later, third, 1), COLLATERAL);
        _eq(MIDNIGHT.credit(later, lender), units);
        _eq(MIDNIGHT.debt(later, borrower), 0);
        _eq(MIDNIGHT.collateral(later, borrower, 1), 0);
        _eq(USD.balanceOf(lender), lenderBefore - expected);
        _eq(USD.balanceOf(third), thirdBefore + expected);
        _eq(MIDNIGHT.claimableSettlementFee(USDC), fees);
        Market memory canonical = _canonical();
        canonical.maturity = START + q.tenor;
        _eq(keccak256(abi.encode(MIDNIGHT.toMarket(first))), keccak256(abi.encode(canonical)));
        canonical.maturity++;
        _eq(keccak256(abi.encode(MIDNIGHT.toMarket(later))), keccak256(abi.encode(canonical)));
    }

    function testAllTenorsAndInclusiveWindowIndependentOfMaturity() public {
        uint32[] memory terms = _tenors();
        for (uint64 i; i < terms.length; ++i) {
            TermProduct.Quote memory q = _quote(true);
            q.tenor = terms[i];
            q.start = START + 1 days * (i + 1);
            q.expiry = q.start + i * 90 minutes;
            vm.warp(q.start - 1);
            _expectFill(TermProduct.OutsideWindow.selector, q, borrower, _req(true, UNITS, COLLATERAL));
            vm.warp(q.start);
            (bytes32 atStart,,) = _fill(q, borrower, UNITS / 4, COLLATERAL);
            _eq(MIDNIGHT.toMarket(atStart).maturity, uint256(q.start) + q.tenor);
            vm.warp(q.expiry);
            (bytes32 atExpiry,,) = _fill(q, third, UNITS / 4, COLLATERAL);
            _eq(MIDNIGHT.toMarket(atExpiry).maturity, uint256(q.expiry) + q.tenor);
            vm.warp(q.expiry + 1);
            _expectFill(TermProduct.OutsideWindow.selector, q, borrower, _req(true, UNITS, COLLATERAL));
        }
    }

    function testFinalBudgetRaceOverfillByOneAndFullFill() public {
        TermProduct.Quote memory q = _quote(true);
        q.tick = 6744; // native WAD price; exact raw-unit sizing
        q.maxAssets = UNITS;
        (bytes32 first,,) = _fill(q, borrower, UNITS / 2, COLLATERAL);
        vm.warp(START + 1);
        _expectFill(TermProduct.BudgetExceeded.selector, q, third, _req(true, UNITS / 2 + 1, COLLATERAL));
        (bytes32 second,,) = _fill(q, third, UNITS / 2, COLLATERAL);
        _expectFill(TermProduct.BudgetExceeded.selector, q, borrower, _req(true, 1, 0));
        _eq(MIDNIGHT.consumed(lender, _group(q)), UNITS);
        _eq(MIDNIGHT.debt(first, borrower), UNITS / 2);
        _eq(MIDNIGHT.debt(second, third), UNITS / 2);
        q.salt = bytes32(uint256(99));
        (bytes32 full,,) = _fill(q, borrower, UNITS, COLLATERAL);
        _eq(MIDNIGHT.consumed(lender, _group(q)), UNITS);
        _eq(MIDNIGHT.debt(full, borrower), UNITS);
    }

    function testAskCompetingLendersShareBudgetAcrossMaturities() public {
        TermProduct.Quote memory q = _quote(false);
        q.tick = 6744;
        q.maxAssets = UNITS;
        (bytes32 first,,) = _fill(q, lender, UNITS / 2, 0);
        vm.warp(START + 1);
        _expectFill(TermProduct.BudgetExceeded.selector, q, third, _req(false, UNITS / 2 + 1, 0));
        (bytes32 second,,) = _fill(q, third, UNITS / 2, 0);
        _expectFill(TermProduct.BudgetExceeded.selector, q, lender, _req(false, 1, 0));

        require(first != second, "same maturity id");
        (,, uint128 consumed, uint128 remaining, bool cancelled, uint128 posted) = product.quoteStatus(q);
        _eq(consumed, UNITS);
        _eq(remaining, 0);
        require(!cancelled, "ordinary exhaustion is not cancellation");
        _eq(posted, 40 ether);
        _eq(MIDNIGHT.credit(first, lender), UNITS / 2);
        _eq(MIDNIGHT.credit(second, third), UNITS / 2);
        _eq(MIDNIGHT.debt(first, borrower), UNITS / 2);
        _eq(MIDNIGHT.debt(second, borrower), UNITS / 2);
        _eq(MIDNIGHT.collateral(first, borrower, 1), 20 ether);
        _eq(MIDNIGHT.collateral(second, borrower, 1), 20 ether);
    }

    function testCancelBeforeAndAfterPartialLeavesPositionsAndOtherGroupIntact() public {
        TermProduct.Quote memory first = _quote(true);
        _cancel(first);
        _expectFill(TermProduct.QuoteCancelled.selector, first, borrower, _req(true, UNITS, COLLATERAL));
        TermProduct.Quote memory second = _quote(true);
        second.maxAssets -= 1; // same salt, independently signed terms and group
        (bytes32 id,,) = _fill(second, borrower, UNITS, COLLATERAL);
        _cancel(second);
        _expectFill(TermProduct.QuoteCancelled.selector, second, third, _req(true, UNITS, COLLATERAL));
        _eq(MIDNIGHT.consumed(lender, _group(first)), type(uint128).max);
        _eq(MIDNIGHT.consumed(lender, _group(second)), type(uint128).max);
        _eq(MIDNIGHT.credit(id, lender), UNITS);
        _eq(MIDNIGHT.debt(id, borrower), UNITS);
        _eq(MIDNIGHT.collateral(id, borrower, 1), COLLATERAL);
    }

    function testTakerRestrictionSelfFillAndBothAuthorizationRevocations() public {
        TermProduct.Quote memory q = _quote(true);
        q.allowedTaker = borrower;
        _expectFill(TermProduct.InvalidTaker.selector, q, third, _req(true, UNITS, COLLATERAL));
        _expectFill(TermProduct.InvalidTaker.selector, q, lender, _req(true, UNITS, COLLATERAL));
        vm.prank(lender);
        MIDNIGHT.setIsAuthorized(address(product), false, lender);
        _expectFill(TermProduct.UnauthorizedFill.selector, q, borrower, _req(true, UNITS, COLLATERAL));
        vm.prank(lender);
        MIDNIGHT.setIsAuthorized(address(product), true, lender);
        vm.prank(borrower);
        MIDNIGHT.setIsAuthorized(address(product), false, borrower);
        _expectFill(TermProduct.UnauthorizedFill.selector, q, borrower, _req(true, UNITS, COLLATERAL));
        vm.prank(borrower);
        MIDNIGHT.setIsAuthorized(address(product), true, borrower);
        _fill(q, borrower, UNITS, COLLATERAL);
    }

    function testRawCoreTakeCannotBypassCollateralOrBoundsEvenWithValidAndTamperedOffers() public {
        TermProduct.Quote memory q = _quote(true);
        bytes memory data = abi.encode(q, _signature(q));
        for (uint256 i; i < 6; ++i) {
            Offer memory offer = _directOffer(q, product.marketAt(q.tenor, START));
            address receiver = borrower;
            if (i == 1) ++offer.market.maturity;
            if (i == 2) offer.group = bytes32(uint256(37));
            if (i == 3) offer.market.rcfThreshold++;
            if (i == 4) receiver = third;
            if (i == 5) {
                offer.buy = false;
                offer.receiverIfMakerIsSeller = lender;
                receiver = address(0);
            }
            vm.expectRevert(TermProduct.UnauthorizedRatification.selector);
            vm.prank(borrower);
            MIDNIGHT.take(offer, data, UNITS, borrower, receiver, address(0), "");
        }
    }

    function testNoOppositePositionsBuyerDebtAndSellerCreditOnBothPaths() public {
        (bytes32 id,,) = _fill(_quote(true), borrower, UNITS, COLLATERAL);

        TermProduct.Quote memory ask = _quote(false);
        ask.maker = lender;
        _assertNoNetting(id, ask, LENDER_KEY, third, _req(false, UNITS / 4, 0));
        ask.maker = third;
        _assertNoNetting(id, ask, THIRD_KEY, borrower, _req(false, UNITS / 4, 0));

        TermProduct.Quote memory bid = _quote(true);
        bid.maker = third;
        _assertNoNetting(id, bid, THIRD_KEY, lender, _req(true, UNITS / 4, COLLATERAL));
        bid.maker = borrower;
        _assertNoNetting(id, bid, BORROWER_KEY, third, _req(true, UNITS / 4, COLLATERAL));

        _eq(MIDNIGHT.debt(id, borrower), UNITS);
        _eq(MIDNIGHT.credit(id, lender), UNITS);
    }

    function _assertNoNetting(
        bytes32 id,
        TermProduct.Quote memory q,
        uint256 signer,
        address taker,
        TermProduct.FillRequest memory request
    ) private {
        bytes memory signature = _sign(q, signer);
        bytes32 group = _group(q);
        bytes32 beforeState = _stateHash(id, group, q.maker, taker);
        vm.expectRevert(TermProduct.OppositePosition.selector);
        vm.prank(taker);
        product.fill(q, signature, request);
        _eq(_stateHash(id, group, q.maker, taker), beforeState);
    }

    function testRestrictedCollateralAllowanceAndInsufficientLoanBalanceOnBothSides() public {
        for (uint256 side; side < 2; ++side) {
            bool buy = side == 0;
            TermProduct.Quote memory q = _quote(buy);
            address taker = buy ? borrower : third;
            address collateralPayer = borrower;
            address loanPayer = buy ? lender : taker;
            (, bytes32 id) = _target(q.tenor);
            bytes32 group = _group(q);
            bytes memory signature = _signature(q);
            TermProduct.FillRequest memory request = _req(buy, UNITS / 4, buy ? COLLATERAL : 0);

            vm.prank(collateralPayer);
            require(WRAPPED.approve(address(product), 1));
            _assertFundingRevertsWithoutStateChange(id, group, q, signature, taker, request);
            vm.prank(collateralPayer);
            require(WRAPPED.approve(address(product), type(uint256).max));

            uint256 collateralBalance = WRAPPED.balanceOf(collateralPayer);
            vm.prank(collateralPayer);
            require(WRAPPED.transfer(address(this), collateralBalance));
            _assertFundingRevertsWithoutStateChange(id, group, q, signature, taker, request);
            require(WRAPPED.transfer(collateralPayer, collateralBalance));

            uint256 loanBalance = USD.balanceOf(loanPayer);
            vm.prank(loanPayer);
            require(USD.transfer(address(this), loanBalance));
            _assertFundingRevertsWithoutStateChange(id, group, q, signature, taker, request);
            require(USD.transfer(loanPayer, loanBalance));

            _fill(q, taker, request.units, request.collateralAssets);
            require(MIDNIGHT.consumed(q.maker, group) > 0, "retry did not fill");
            _eq(MIDNIGHT.debt(id, borrower), UNITS / 4 * (side + 1));
        }
    }

    function _assertFundingRevertsWithoutStateChange(
        bytes32 id,
        bytes32 group,
        TermProduct.Quote memory q,
        bytes memory signature,
        address taker,
        TermProduct.FillRequest memory request
    ) private {
        bytes32 beforeState = _stateHash(id, group, q.maker, taker);
        bytes32 digest = product.quoteDigest(q);
        uint128 wethBefore = product.wethPosted(digest);
        uint8 tickBefore = MIDNIGHT.tickSpacing(id);
        vm.expectRevert();
        vm.prank(taker);
        product.fill(q, signature, request);
        _eq(_stateHash(id, group, q.maker, taker), beforeState);
        _eq(product.wethPosted(digest), wethBefore);
        _eq(MIDNIGHT.tickSpacing(id), tickBefore);
        _eq(USD.allowance(address(product), address(MIDNIGHT)), 0);
        _eq(WRAPPED.allowance(address(product), address(MIDNIGHT)), 0);
    }

    function testBidWithPreexistingProductBalancesAndUsdcCollateral() public {
        vm.startPrank(borrower);
        require(USD.transfer(address(product), 10e6));
        require(WRAPPED.transfer(address(product), 1 ether));
        vm.stopPrank();
        TermProduct.Quote memory q = _quote(true);
        bytes memory sig = _signature(q);
        vm.prank(borrower);
        (bytes32 id,,) = product.fill(q, sig, TermProduct.FillRequest(10_000e6, 1, 0, 20_000e6));
        _eq(USD.balanceOf(address(product)), 10e6);
        _eq(WRAPPED.balanceOf(address(product)), 1 ether);
        _eq(MIDNIGHT.collateral(id, borrower, 0), 20_000e6);
    }

    function testBidFundingRollbackPriceBoundsAndRetry() public {
        TermProduct.Quote memory q = _quote(true);
        (, bytes32 id) = _target(q.tenor);
        bytes32 group = _group(q);
        bytes32 beforeState = _stateHash(id, group, lender, borrower);
        _expectFill(TermProduct.PriceBound.selector, q, borrower, TermProduct.FillRequest(UNITS, UNITS, 1, COLLATERAL));
        _eq(_stateHash(id, group, lender, borrower), beforeState);
        vm.prank(lender);
        require(USD.approve(address(MIDNIGHT), 1));
        bytes memory sig = _signature(q);
        vm.expectRevert();
        vm.prank(borrower);
        product.fill(q, sig, _req(true, UNITS, COLLATERAL));
        _eq(_stateHash(id, group, lender, borrower), beforeState);
        vm.prank(lender);
        require(USD.approve(address(MIDNIGHT), type(uint256).max));
        _fill(q, borrower, UNITS, COLLATERAL);
    }

    function testBorrowAskCollateralRoundingCumulativeCapAndExactFunding() public {
        TermProduct.Quote memory q = _quote(false);
        q.wethPerUnitWad += 1;
        uint128 units = 4_000e6;
        uint128 perFill = 4 ether + 1;
        // The signed amount deliberately exceeds required collateral at the real price.
        q.maxWeth = 2 * perFill - 1;
        uint256 oldTaker = USD.balanceOf(third);
        uint256 oldMaker = USD.balanceOf(borrower);
        uint256 oldWeth = WRAPPED.balanceOf(borrower);
        vm.prank(third);
        require(USD.transfer(address(product), 7e6));
        vm.prank(third);
        require(WRAPPED.transfer(address(product), 1 ether));
        (bytes32 id, uint256 buyerAssets, uint256 sellerAssets) = _fill(q, third, units, 0);
        uint256 expected = (uint256(units) * TickLib.tickToPrice(q.tick) + 1e18 - 1) / 1e18;
        _eq(buyerAssets, expected);
        _eq(sellerAssets, expected);
        _eq(USD.balanceOf(third), oldTaker - buyerAssets - 7e6);
        _eq(USD.balanceOf(borrower), oldMaker + sellerAssets);
        _eq(WRAPPED.balanceOf(borrower), oldWeth - perFill);
        _eq(MIDNIGHT.debt(id, borrower), units);
        _eq(MIDNIGHT.credit(id, third), units);
        _eq(MIDNIGHT.collateral(id, borrower, 1), perFill);
        _eq(product.wethPosted(product.quoteDigest(q)), perFill);
        _eq(MIDNIGHT.consumed(borrower, _group(q)), sellerAssets);
        _eq(USD.allowance(address(product), address(MIDNIGHT)), 0);
        _eq(WRAPPED.allowance(address(product), address(MIDNIGHT)), 0);
        _eq(USD.balanceOf(address(product)), 7e6);
        _eq(WRAPPED.balanceOf(address(product)), 1 ether);
        vm.warp(START + 1);
        _expectFill(TermProduct.CollateralBudgetExceeded.selector, q, third, _req(false, units, 0));
        _eq(product.wethPosted(product.quoteDigest(q)), perFill);
    }

    function testAskUnderCollateralizationBoundsAndAllowanceRollback() public {
        TermProduct.Quote memory q = _quote(false);
        uint128 units = UNITS / 4;
        (, bytes32 id) = _target(q.tenor);
        bytes32 beforeState = _stateHash(id, _group(q), borrower, third);
        _expectFill(TermProduct.PriceBound.selector, q, third, TermProduct.FillRequest(units, 1, 0, 0));
        vm.prank(third);
        require(USD.approve(address(product), 1));
        bytes memory signature = _signature(q);
        vm.expectRevert();
        vm.prank(third);
        product.fill(q, signature, _req(false, units, 0));
        _eq(_stateHash(id, _group(q), borrower, third), beforeState);
        _eq(product.wethPosted(product.quoteDigest(q)), 0);
        vm.prank(third);
        require(USD.approve(address(product), type(uint256).max));
        q.wethPerUnitWad = 1e23;
        _expectFill(IMidnight.SellerIsLiquidatable.selector, q, third, _req(false, units, 0));
        _eq(MIDNIGHT.debt(id, borrower), 0);
        _eq(product.wethPosted(product.quoteDigest(q)), 0);
        q.wethPerUnitWad = 1e27;
        _fill(q, third, units, 0);
    }

    function testInvalidGridFeeAndOracleRejection() public {
        TermProduct.Quote memory q = _quote(true);
        q.tick++;
        _expectFill(TermProduct.InvalidTick.selector, q, borrower, _req(true, UNITS, COLLATERAL));
        q.tick--;
        (, bytes32 id) = _target(q.tenor);
        vm.mockCall(address(MIDNIGHT), abi.encodeCall(IMidnight.continuousFee, (id)), abi.encode(uint32(1)));
        _expectFill(TermProduct.ContinuousFeeAboveCap.selector, q, borrower, _req(true, UNITS, COLLATERAL));
        vm.clearMockedCalls();
        bytes4 broken = bytes4(keccak256("OracleUnavailable()"));
        vm.mockCallRevert(WETH_ORACLE, abi.encodeCall(IOracle.price, ()), abi.encodeWithSelector(broken));
        _expectFill(broken, q, borrower, _req(true, UNITS, COLLATERAL));
        vm.clearMockedCalls();
        _fill(q, borrower, UNITS, COLLATERAL);
    }

    function testSettlementPreviewDriftRevertsEvenWhenNativeTakeSucceeds() public {
        for (uint256 side; side < 2; ++side) {
            bool buy = side == 0;
            TermProduct.Quote memory q = _quote(buy);
            address taker = buy ? borrower : third;
            (Market memory market, bytes32 id) = _target(q.tenor);
            MIDNIGHT.touchMarket(market);
            uint256 nativeFee = MIDNIGHT.settlementFee(id, q.tenor);
            uint256 treasuryBefore = MIDNIGHT.claimableSettlementFee(USDC);
            bytes32 group = _group(q);
            bytes32 beforeState = _stateHash(id, group, q.maker, taker);

            // Change only the product's external preview. Midnight's internal settlementFee
            // call still uses its pinned fee state and completes its underlying take.
            vm.mockCall(
                address(MIDNIGHT), abi.encodeCall(IMidnight.settlementFee, (id, q.tenor)), abi.encode(nativeFee + 1e12)
            );
            _expectFill(TermProduct.UnexpectedSettlement.selector, q, taker, _req(buy, UNITS / 4, buy ? COLLATERAL : 0));
            _eq(_stateHash(id, group, q.maker, taker), beforeState);
            _eq(MIDNIGHT.claimableSettlementFee(USDC), treasuryBefore);
            _eq(product.wethPosted(product.quoteDigest(q)), 0);
            vm.clearMockedCalls();
            _fill(q, taker, UNITS / 4, buy ? COLLATERAL : 0);
            _eq(MIDNIGHT.claimableSettlementFee(USDC), treasuryBefore);
        }
    }

    function testZeroAndDustAndCheckedMakerBudgetOnAsk() public {
        TermProduct.Quote memory q = _quote(true);
        _expectFill(TermProduct.InvalidFill.selector, q, borrower, _req(true, 0, 0));
        _expectFill(TermProduct.ZeroSettlement.selector, q, borrower, _req(true, 1, 0));
        q = _quote(false);
        q.maxAssets = 40e6;
        _expectFill(TermProduct.BudgetExceeded.selector, q, third, _req(false, 41e6, 0));
        (bytes32 id, uint256 cost, uint256 proceeds) = _fill(q, third, 40e6, 0);
        _eq(MIDNIGHT.credit(id, third), 40e6);
        _eq(MIDNIGHT.consumed(borrower, _group(q)), proceeds);
        require(cost >= proceeds);
    }
}

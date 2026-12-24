// SPDX-License-Identifier: GPL-2.0-or-later
pragma solidity 0.8.34;

import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {TermProduct} from "../src/TermProduct.sol";
import {IMidnight, Market, Offer} from "midnight/interfaces/IMidnight.sol";
import {IOracle} from "midnight/interfaces/IOracle.sol";
import {IdLib} from "midnight/libraries/IdLib.sol";
import {TickLib, MAX_TICK} from "midnight/libraries/TickLib.sol";
import {ForkBase} from "./ForkBase.sol";
import {BlueMarketParams, IBlue} from "../src/interfaces/IBlueFunding.sol";

contract SettlementForkTest is ForkBase {
    struct FuzzFill {
        TermProduct.Quote quote;
        TermProduct.FillRequest request;
        address taker;
        uint256 assets;
        uint256 collateral;
    }

    function testFuzz_NativeSettlementAtRandomPriceAndBudgetBoundaries(
        uint128 size,
        uint16 price,
        uint8 source,
        uint8 branch,
        uint8 tenor
    ) public {
        FuzzFill memory trade;
        trade.quote = _quote(source % 3 != 1);
        bool buy = trade.quote.buy;
        trade.quote.tenor = _tenors()[tenor % 3];
        uint16 lastTick = uint16(MAX_TICK);
        trade.quote.tick = 400 + 4 * (price % ((lastTick - 400) / 4 + 1));
        trade.taker = buy ? borrower : lender;
        if (source % 3 == 2) {
            trade.quote.blueMarketId = BLUE_MARKET;
            _supplyBlue(trade.quote, 20_000e6);
        }
        uint128 units = 1_000e6 + size % 4_000e6;
        trade.request = _req(buy, units, buy ? COLLATERAL : 0);
        if (buy) {
            trade.collateral = COLLATERAL;
        } else {
            trade.quote.collateralPerUnitWad += size % 1e18;
            trade.collateral = (uint256(units) * trade.quote.collateralPerUnitWad + 1e18 - 1) / 1e18;
            // Units and the randomized WETH rate above bound collateral below 6 ether.
            // forge-lint: disable-next-line(unsafe-typecast)
            trade.quote.maxCollateral = uint128(trade.collateral);
        }
        uint256 scaled = uint256(units) * TickLib.tickToPrice(trade.quote.tick);
        trade.assets = buy ? scaled / 1e18 : (scaled + 1e18 - 1) / 1e18;
        require(trade.assets > 1, "fuzz trade is dust");
        // The raw-unit product is bounded by the configured uint128 unit count.
        // forge-lint: disable-next-line(unsafe-typecast)
        trade.quote.maxAssets = uint128(trade.assets);
        trade.request.assetLimit = trade.assets;

        uint256 scenario = branch % 5;
        if (scenario == 0) {
            trade.request.assetLimit = buy ? trade.assets + 1 : trade.assets - 1;
            _assertFuzzFillReverts(trade, TermProduct.PriceBound.selector);
        } else if (scenario == 1) {
            --trade.quote.maxAssets;
            _assertFuzzFillReverts(trade, TermProduct.BudgetExceeded.selector);
        } else if (scenario == 2) {
            trade.quote.allowedTaker = third;
            _assertFuzzFillReverts(trade, TermProduct.InvalidTaker.selector);
        } else if (scenario == 3 && !buy) {
            --trade.quote.maxCollateral;
            _assertFuzzFillReverts(trade, TermProduct.CollateralBudgetExceeded.selector);
        } else {
            trade.quote.allowedTaker = trade.taker;
            _assertFuzzFillSettles(trade);
        }
    }

    function _assertFuzzFillReverts(FuzzFill memory trade, bytes4 reason) private {
        (, bytes32 id) = _target(trade.quote.tenor);
        bytes32 group = _group(trade.quote);
        bytes32 beforeState = _stateHash(id, group, trade.quote.maker, trade.taker);
        _expectFill(reason, trade.quote, trade.taker, trade.request);
        _eq(_stateHash(id, group, trade.quote.maker, trade.taker), beforeState);
        _eq(product.collateralPosted(product.quoteDigest(trade.quote)), 0);
    }

    function _assertFuzzFillSettles(FuzzFill memory trade) private {
        bytes memory signature = _signature(trade.quote);
        vm.prank(trade.taker);
        (bytes32 id, uint256 paid, uint256 proceeds) = product.fill(trade.quote, signature, trade.request);
        _eq(paid, trade.assets);
        _eq(proceeds, trade.assets);
        _eq(MIDNIGHT.consumed(trade.quote.maker, _group(trade.quote)), trade.assets);
        _eq(MIDNIGHT.credit(id, lender), trade.request.units);
        _eq(MIDNIGHT.debt(id, borrower), trade.request.units);
        _eq(MIDNIGHT.collateral(id, borrower, 0), trade.collateral);
        _eq(product.collateralPosted(product.quoteDigest(trade.quote)), trade.quote.buy ? 0 : trade.collateral);
        _eq(USD.balanceOf(address(product)), 0);
        _eq(WRAPPED.balanceOf(address(product)), 0);
    }

    function testBlueBidAccruesVariableYieldAndSettlesFromCallback() public {
        TermProduct.Quote memory q = _quote(true);
        q.blueMarketId = BLUE_MARKET;
        q.expiry = START + 3 days;
        address callback = _supplyBlue(q, 5_000e6);
        (address funding, uint256 atSupply) = product.blueBidCapacity(q, START);
        require(funding == callback && atSupply > 0 && atSupply <= 5_000e6);
        vm.prank(lender);
        require(USD.approve(address(MIDNIGHT), 0));

        vm.warp(START + 1 days);
        (, uint256 accrued) = product.blueBidCapacity(q, block.timestamp);
        require(accrued > atSupply, "Blue interest did not accrue");
        uint256 makerBefore = USD.balanceOf(lender);
        uint256 borrowerBefore = USD.balanceOf(borrower);
        uint256 blueBefore = USD.balanceOf(address(product.blue()));
        (bytes32 id, uint256 paid, uint256 proceeds) = _fill(q, borrower, 2_000e6, COLLATERAL);
        _eq(USD.balanceOf(lender), makerBefore);
        _eq(USD.balanceOf(borrower), borrowerBefore + proceeds);
        _eq(USD.balanceOf(address(product.blue())), blueBefore - paid);
        _eq(USD.balanceOf(callback), 0);
        _eq(USD.balanceOf(address(product)), 0);
        _eq(MIDNIGHT.credit(id, lender), 2_000e6);
        _eq(MIDNIGHT.debt(id, borrower), 2_000e6);
        _eq(MIDNIGHT.consumed(lender, _group(q)), paid);

        (, uint256 rest) = product.blueBidCapacity(q, block.timestamp);
        require(rest > 0 && rest < accrued);
        bytes32 beforeState = _stateHash(id, _group(q), lender, borrower);
        bytes memory signature = _signature(q);
        vm.expectRevert();
        vm.prank(borrower);
        product.fill(q, signature, _req(true, 10_000e6, 0));
        _eq(_stateHash(id, _group(q), lender, borrower), beforeState);
        (, uint256 afterFailure) = product.blueBidCapacity(q, block.timestamp);
        _eq(afterFailure, rest);

        _cancel(q);
        _expectFill(TermProduct.QuoteCancelled.selector, q, borrower, _req(true, 1_000e6, 0));
        IBlue blue = product.blue();
        (uint256 shares,,) = blue.position(BLUE_MARKET, callback);
        BlueMarketParams memory params = blue.idToMarketParams(BLUE_MARKET);
        vm.prank(lender);
        (uint256 withdrawn,) = blue.withdraw(params, 0, shares, callback, lender);
        require(withdrawn > 0);
        _eq(USD.balanceOf(lender), makerBefore + withdrawn);
        _eq(MIDNIGHT.credit(id, lender), 2_000e6);
    }

    function testBlueBidRejectsUnregisteredCallbackUnknownMarketAndSignatureMutation() public {
        TermProduct.Quote memory q = _quote(true);
        q.blueMarketId = BLUE_MARKET;
        _expectFill(TermProduct.InvalidBlueFunding.selector, q, borrower, _req(true, 1_000e6, COLLATERAL));
        _supplyBlue(q, 2_000e6);
        bytes memory signature = _signature(q);
        q.blueMarketId = bytes32(uint256(1));
        _expectFill(TermProduct.InvalidBlueFunding.selector, q, borrower, _req(true, 1_000e6, COLLATERAL));
        vm.expectRevert(TermProduct.InvalidSignature.selector);
        product.validateQuote(q, signature);

        q = _quote(false);
        q.blueMarketId = BLUE_MARKET;
        _expectFill(TermProduct.InvalidBlueFunding.selector, q, third, _req(false, 1_000e6, 0));
    }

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
        _eq(MIDNIGHT.collateral(first, borrower, 0), COLLATERAL);
        _eq(MIDNIGHT.debt(first, third), 0);
        _eq(MIDNIGHT.debt(later, third), units);
        _eq(MIDNIGHT.collateral(later, third, 0), COLLATERAL);
        _eq(MIDNIGHT.credit(later, lender), units);
        _eq(MIDNIGHT.debt(later, borrower), 0);
        _eq(MIDNIGHT.collateral(later, borrower, 0), 0);
        _eq(USD.balanceOf(lender), lenderBefore - expected);
        _eq(USD.balanceOf(third), thirdBefore + expected);
        _eq(MIDNIGHT.claimableSettlementFee(USDC), fees);
        Market memory canonical = _rolling();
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
        _eq(MIDNIGHT.collateral(first, borrower, 0), 20 ether);
        _eq(MIDNIGHT.collateral(second, borrower, 0), 20 ether);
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
        _eq(MIDNIGHT.collateral(id, borrower, 0), COLLATERAL);
    }

    function testExpiryAfterPartialFillPreservesBudgetAndPositionsOnBothSides() public {
        _assertExpiryAfterPartialFill(_quote(true), borrower, COLLATERAL);
        _assertExpiryAfterPartialFill(_quote(false), third, 0);
    }

    function _assertExpiryAfterPartialFill(TermProduct.Quote memory q, address taker, uint128 collateral) private {
        vm.warp(q.expiry);
        (bytes32 id,,) = _fill(q, taker, UNITS / 4, collateral);
        bytes32 digest = product.quoteDigest(q);
        bytes32 group = product.quoteGroup(digest);
        uint128 consumed = MIDNIGHT.consumed(q.maker, group);
        require(consumed != 0 && consumed < q.maxAssets, "expected partial fill");
        bytes32 beforeState = _stateHash(id, group, q.maker, taker);
        uint128 posted = product.collateralPosted(digest);

        vm.warp(q.expiry + 1);
        _expectFill(TermProduct.OutsideWindow.selector, q, taker, _req(q.buy, UNITS / 4, 0));
        _eq(_stateHash(id, group, q.maker, taker), beforeState);
        _eq(product.collateralPosted(digest), posted);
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
            Offer memory offer = _directOffer(q, product.marketAt(TRADE, q.tenor, START));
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
        uint128 wethBefore = product.collateralPosted(digest);
        uint8 tickBefore = MIDNIGHT.tickSpacing(id);
        vm.expectRevert();
        vm.prank(taker);
        product.fill(q, signature, request);
        _eq(_stateHash(id, group, q.maker, taker), beforeState);
        _eq(product.collateralPosted(digest), wethBefore);
        _eq(MIDNIGHT.tickSpacing(id), tickBefore);
        _eq(USD.allowance(address(product), address(MIDNIGHT)), 0);
        _eq(WRAPPED.allowance(address(product), address(MIDNIGHT)), 0);
    }

    function testBidWithPreexistingProductBalancesRejectsOtherCollateral() public {
        vm.startPrank(borrower);
        require(USD.transfer(address(product), 10e6));
        require(WRAPPED.transfer(address(product), 1 ether));
        vm.stopPrank();
        TermProduct.Quote memory q = _quote(true);
        bytes memory sig = _signature(q);
        vm.prank(borrower);
        vm.expectRevert(TermProduct.InvalidFill.selector);
        product.fill(q, sig, TermProduct.FillRequest(10_000e6, 1, 1, 20_000e6));
        _eq(USD.balanceOf(address(product)), 10e6);
        _eq(WRAPPED.balanceOf(address(product)), 1 ether);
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
        q.collateralPerUnitWad += 1;
        uint128 units = 4_000e6;
        uint128 perFill = 4 ether + 1;
        // The signed amount deliberately exceeds required collateral at the real price.
        q.maxCollateral = 2 * perFill - 1;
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
        _eq(MIDNIGHT.collateral(id, borrower, 0), perFill);
        _eq(product.collateralPosted(product.quoteDigest(q)), perFill);
        _eq(MIDNIGHT.consumed(borrower, _group(q)), sellerAssets);
        _eq(USD.allowance(address(product), address(MIDNIGHT)), 0);
        _eq(WRAPPED.allowance(address(product), address(MIDNIGHT)), 0);
        _eq(USD.balanceOf(address(product)), 7e6);
        _eq(WRAPPED.balanceOf(address(product)), 1 ether);
        vm.warp(START + 1);
        _expectFill(TermProduct.CollateralBudgetExceeded.selector, q, third, _req(false, units, 0));
        _eq(product.collateralPosted(product.quoteDigest(q)), perFill);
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
        _eq(product.collateralPosted(product.quoteDigest(q)), 0);
        vm.prank(third);
        require(USD.approve(address(product), type(uint256).max));
        q.collateralPerUnitWad = 1e23;
        _expectFill(IMidnight.SellerIsLiquidatable.selector, q, third, _req(false, units, 0));
        _eq(MIDNIGHT.debt(id, borrower), 0);
        _eq(product.collateralPosted(product.quoteDigest(q)), 0);
        q.collateralPerUnitWad = 1e27;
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
            _eq(product.collateralPosted(product.quoteDigest(q)), 0);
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

    function testInvalidFillRequestsRejectBeforeSettlement() public {
        TermProduct.Quote memory bid = _quote(true);
        TermProduct.FillRequest memory request = _req(true, UNITS, COLLATERAL);
        request.assetLimit = 0;
        _expectFill(TermProduct.InvalidFill.selector, bid, borrower, request);
        request.assetLimit = 1;
        request.collateralIndex = 2;
        _expectFill(TermProduct.InvalidFill.selector, bid, borrower, request);

        TermProduct.Quote memory ask = _quote(false);
        request = _req(false, UNITS, 0);
        request.assetLimit = 0;
        _expectFill(TermProduct.InvalidFill.selector, ask, third, request);
        request.assetLimit = type(uint256).max;
        request.collateralIndex = 1;
        _expectFill(TermProduct.InvalidFill.selector, ask, third, request);
        request.collateralIndex = 0;
        request.collateralAssets = 1;
        _expectFill(TermProduct.InvalidFill.selector, ask, third, request);
    }

    function testBidRejectsSettlementFeeThatConsumesAllProceeds() public {
        TermProduct.Quote memory q = _quote(true);
        (, bytes32 id) = _target(q.tenor);
        vm.mockCall(
            address(MIDNIGHT),
            abi.encodeCall(IMidnight.settlementFee, (id, q.tenor)),
            abi.encode(TickLib.tickToPrice(q.tick))
        );
        _expectFill(TermProduct.ZeroSettlement.selector, q, borrower, _req(true, UNITS, COLLATERAL));
        _eq(MIDNIGHT.consumed(q.maker, _group(q)), 0);
        _eq(MIDNIGHT.tickSpacing(id), 0);
    }

    function testExactPriceBoundsFillEventAndRatificationContextOnBothSides() public {
        _assertExactPriceBound(_quote(true), borrower, COLLATERAL);
        vm.warp(START + 1);
        _assertExactPriceBound(_quote(false), third, 0);
    }

    function _assertExactPriceBound(TermProduct.Quote memory q, address taker, uint128 collateral) private {
        TermProduct.FillRequest memory request = _req(q.buy, UNITS / 4, collateral);
        uint256 scaled = uint256(request.units) * TickLib.tickToPrice(q.tick);
        uint256 exact = q.buy ? scaled / 1e18 : (scaled + 1e18 - 1) / 1e18;
        request.assetLimit = q.buy ? exact + 1 : exact - 1;
        _expectFill(TermProduct.PriceBound.selector, q, taker, request);

        request.assetLimit = exact;
        (, bytes32 marketId) = _target(q.tenor);
        bytes memory signature = _signature(q);
        _expectExactFillEvent(q, taker, marketId, request.units, exact);
        vm.prank(taker);
        (bytes32 id, uint256 paid, uint256 received) = product.fill(q, signature, request);
        _eq(id, marketId);
        _eq(paid, exact);
        _eq(received, exact);
        _eq(MIDNIGHT.consumed(q.maker, _group(q)), exact);
        _eq(MIDNIGHT.credit(id, q.buy ? lender : third), request.units);
        _eq(MIDNIGHT.debt(id, borrower), request.units);

        Offer memory offer = _directOffer(q, MIDNIGHT.toMarket(id));
        bytes memory data = abi.encode(q, signature);
        vm.expectRevert(TermProduct.UnauthorizedRatification.selector);
        vm.prank(address(MIDNIGHT));
        product.isRatified(offer, data, taker);
    }

    function _expectExactFillEvent(TermProduct.Quote memory q, address taker, bytes32 id, uint128 units, uint256 assets)
        private
    {
        bytes32 digest = product.quoteDigest(q);
        bytes32 group = product.quoteGroup(digest);
        vm.expectEmit(true, true, true, true, address(product));
        emit TermProduct.Filled(
            digest,
            group,
            id,
            q.tradingMarketId,
            q.policyHash,
            q.maker,
            taker,
            q.buy,
            q.tenor,
            block.timestamp + q.tenor,
            units,
            assets,
            assets
        );
    }

    function testCollateralPullWithoutTransferRollsBackAndRetries() public {
        vm.mockCall(
            WETH, abi.encodeCall(IERC20.transferFrom, (borrower, address(product), COLLATERAL)), abi.encode(true)
        );
        _assertTokenDeltaRollbackAndRetry(_quote(true), borrower, _req(true, UNITS / 4, COLLATERAL));
    }

    function testCollateralSupplyWithoutTransferRollsBackAndRetries() public {
        TermProduct.Quote memory q = _quote(false);
        (Market memory market,) = _target(q.tenor);
        uint128 units = UNITS / 4;
        uint256 posted = uint256(units) * q.collateralPerUnitWad / 1e18;
        vm.mockCall(address(MIDNIGHT), abi.encodeCall(IMidnight.supplyCollateral, (market, 0, posted, borrower)), "");
        _assertTokenDeltaRollbackAndRetry(q, third, _req(false, units, 0));
    }

    function testNativeSettlementWithoutLoanTransferRollsBackAndRetries() public {
        TermProduct.Quote memory q = _quote(true);
        uint128 units = UNITS / 4;
        uint256 paid = uint256(units) * TickLib.tickToPrice(q.tick) / 1e18;
        vm.mockCall(USDC, abi.encodeCall(IERC20.transferFrom, (lender, borrower, paid)), abi.encode(true));
        _assertTokenDeltaRollbackAndRetry(q, borrower, _req(true, units, COLLATERAL));
    }

    function _assertTokenDeltaRollbackAndRetry(
        TermProduct.Quote memory q,
        address taker,
        TermProduct.FillRequest memory request
    ) private {
        (, bytes32 id) = _target(q.tenor);
        bytes32 group = _group(q);
        bytes32 digest = product.quoteDigest(q);
        bytes32 beforeState = _stateHash(id, group, q.maker, taker);
        uint256 feeBefore = MIDNIGHT.claimableSettlementFee(USDC);
        uint8 spacingBefore = MIDNIGHT.tickSpacing(id);

        _expectFill(TermProduct.TokenDelta.selector, q, taker, request);
        _eq(_stateHash(id, group, q.maker, taker), beforeState);
        _eq(MIDNIGHT.claimableSettlementFee(USDC), feeBefore);
        _eq(MIDNIGHT.tickSpacing(id), spacingBefore);
        _eq(product.collateralPosted(digest), 0);
        _eq(USD.allowance(address(product), address(MIDNIGHT)), 0);
        _eq(WRAPPED.allowance(address(product), address(MIDNIGHT)), 0);

        vm.clearMockedCalls();
        (bytes32 filled, uint256 paid, uint256 received) = _fill(q, taker, request.units, request.collateralAssets);
        _eq(filled, id);
        _eq(MIDNIGHT.consumed(q.maker, group), q.buy ? paid : received);
        _eq(MIDNIGHT.credit(id, q.buy ? q.maker : taker), request.units);
        _eq(MIDNIGHT.debt(id, q.buy ? taker : q.maker), request.units);
    }
}

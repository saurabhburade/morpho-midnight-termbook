// SPDX-License-Identifier: GPL-2.0-or-later
pragma solidity 0.8.34;

import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {IMidnight, Market, CollateralParams} from "midnight/interfaces/IMidnight.sol";
import {IdLib} from "midnight/libraries/IdLib.sol";
import {ExactAprSettlement} from "../src/ExactAprSettlement.sol";
import {TermProduct} from "../src/TermProduct.sol";
import {IBlueBuyCallbackFactory} from "../src/interfaces/IBlueFunding.sol";
import {WrappedEther} from "./ForkBase.sol";
import {TestBase} from "./TestBase.sol";

contract BaseForkTest is TestBase {
    IMidnight private constant BASE_CORE = IMidnight(0xAdedD8ab6dE832766Fedf0FaC4992E5C4D3EA18A);
    IBlueBuyCallbackFactory private constant BASE_BLUE_FACTORY =
        IBlueBuyCallbackFactory(0x7337f119Eca028bD39E0e543cEf71631D2333425);
    IERC20 private constant BASE_USDC = IERC20(0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913);
    address private constant BASE_WETH = 0x4200000000000000000000000000000000000006;
    address private constant USDC_HOLDER = 0x4e65fE4DbA92790696d040ac24Aa414708F5c0AB;
    bytes32 private constant BASE_TRADE = 0x8793cf302b8ffd655ab97bd1c695dbd967807e8367a65cb2f4edaf1380ba1bda;
    bytes32 private constant BTC_TRADE = 0x9103c3b4e834476c9a62ea009ba2c884ee42e94e6e314a26f04d312434191836;
    IERC20 private constant BASE_BTC = IERC20(0xcbB7C0000aB88B473b1f5aFd9ef808440eed33Bf);
    bytes32 private constant BASE_TEMPLATE = 0x9489f29b589b92d28733ab15135ce6d9c4b5e64413db4326956447a3de1fc098;
    uint64 private constant BASE_TIME = 1796890495;

    function setUp() public {
        vm.createSelectFork(vm.envString("FORK_RPC_URL"), 68500600);
        _eq(block.chainid, 8453);
        _eq(block.timestamp, BASE_TIME);
        _eq(address(BASE_CORE).codehash, 0x94dfc372cddf727c3cb9649ffab79f400260e1f50c380324e4ad0cf5ab29d9a7);
        _actors();
        product = new TermProduct(BASE_CORE, _tenors(), BASE_BLUE_FACTORY);

        vm.prank(USDC_HOLDER);
        require(BASE_USDC.transfer(lender, 20_000e6));
        vm.deal(borrower, 20 ether);
        vm.startPrank(borrower);
        WrappedEther(BASE_WETH).deposit{value: 10 ether}();
        require(IERC20(BASE_WETH).approve(address(product), 10 ether));
        BASE_CORE.setIsAuthorized(address(product), true, borrower);
        vm.stopPrank();
        vm.startPrank(lender);
        require(BASE_USDC.approve(address(BASE_CORE), 20_000e6));
        require(BASE_USDC.approve(address(product), 20_000e6));
        BASE_CORE.setIsAuthorized(address(product), true, lender);
        vm.stopPrank();
    }

    function testBaseBidAndAskUseNativeTemplateAndWrappedIndexZero() public {
        TermProduct.Quote memory bid = _baseQuote(true);
        TermProduct.Quote memory ask = _baseQuote(false);
        uint128 units = 1000e6;
        bytes memory signature = _signature(bid);
        vm.prank(borrower);
        (bytes32 first, uint256 paid, uint256 received) =
            product.fill(bid, signature, TermProduct.FillRequest(units, 1, 0, 2 ether));
        require(paid >= received && received > 0);
        _eq(BASE_CORE.consumed(lender, _group(bid)), paid);
        _eq(BASE_CORE.collateral(first, borrower, 0), 2 ether);
        _eq(BASE_CORE.collateral(first, borrower, 1), 0);

        vm.warp(BASE_TIME + 1);
        (bytes32 second,, uint256 proceeds) = _fill(ask, lender, units, 0);
        _eq(BASE_CORE.consumed(borrower, _group(ask)), proceeds);
        _eq(BASE_CORE.credit(second, lender), units);
        _eq(BASE_CORE.debt(second, borrower), units);
        _eq(BASE_CORE.collateral(second, borrower, 0), 1 ether);
        _eq(BASE_CORE.collateral(second, borrower, 1), 0);
        require(first != second);
        _eq(BASE_CORE.debt(first, borrower), units);
        _eq(BASE_USDC.balanceOf(address(product)), 0);
        _eq(IERC20(BASE_WETH).balanceOf(address(product)), 0);

        Market memory expected = BASE_CORE.toMarket(BASE_TEMPLATE);
        _eq(IdLib.toId(expected), BASE_TEMPLATE);
        CollateralParams[] memory onlyWeth = new CollateralParams[](1);
        onlyWeth[0] = expected.collateralParams[0];
        expected.collateralParams = onlyWeth;
        expected.rcfThreshold = 0;
        expected.maturity = BASE_TIME + 1 + ask.tenor;
        _eq(keccak256(abi.encode(BASE_CORE.toMarket(second))), keccak256(abi.encode(expected)));
    }

    function _fundBtc() private {
        // Pinned fork only. The test borrower receives 0.1 cbBTC in eight-decimal units.
        address holder = address(product.blue());
        vm.prank(holder);
        require(BASE_BTC.transfer(borrower, 1e7));
        vm.prank(borrower);
        require(BASE_BTC.approve(address(product), 1e7));
    }

    function testBaseTwoMarketsSameProductAndOracleBound() public {
        Market memory alternate =
            product.marketAt(0xec8f703608706128baf101d3c3358550a42f6c3f886136e1792ade4ad2eaf6f4, 90 days, BASE_TIME);
        require(
            alternate.collateralParams[0].oracle
                != product.marketAt(BTC_TRADE, 90 days, BASE_TIME).collateralParams[0].oracle
        );
        TermProduct.Quote memory bid = _baseQuote(true);
        bytes memory signature = _signature(bid);
        vm.prank(borrower);
        (bytes32 ethId,,) = product.fill(bid, signature, TermProduct.FillRequest(100e6, 1, 0, 1 ether));
        _fundBtc();
        TermProduct.Quote memory ask = _baseQuote(false);
        ask.tradingMarketId = BTC_TRADE;
        ask.collateralPerUnitWad = 1e17;
        ask.maxCollateral = 1e7;
        (bytes32 btcId,,) = _fill(ask, lender, 100e6, 0);
        require(ethId != btcId);
        _eq(BASE_CORE.collateral(btcId, borrower, 0), 1e7);
        _eq(BASE_CORE.collateral(ethId, borrower, 0), 1 ether);
        _eq(BASE_CORE.credit(ethId, lender), 100e6);
        _eq(BASE_CORE.credit(btcId, lender), 100e6);
    }

    function testCustomTenorsPreviewUsesNativeFees() public {
        uint32[] memory terms = new uint32[](3);
        terms[0] = 14 days;
        terms[1] = 45 days;
        terms[2] = 120 days;
        TermProduct custom = new TermProduct(BASE_CORE, terms, BASE_BLUE_FACTORY);
        _eq(keccak256(abi.encode(custom.tenors())), keccak256(abi.encode(terms)));
        require(!custom.isTenorAllowed(90 days));

        for (uint256 i; i < terms.length; ++i) {
            bytes32 id = IdLib.toId(custom.marketAt(BASE_TRADE, terms[i], BASE_TIME));
            _eq(BASE_CORE.tickSpacing(id), 0);
            TermProduct.MarketTerms memory preview = custom.marketTerms(BASE_TRADE, terms[i], BASE_TIME);
            require(!preview.initialized);
            _eq(preview.marketId, id);
            _eq(preview.maturity, BASE_TIME + terms[i]);
            _eq(preview.settlementFee, BASE_CORE.settlementFee(id, terms[i]));
            _eq(preview.continuousFee, BASE_CORE.continuousFee(id));
            _eq(preview.tickSpacing, BASE_CORE.tickSpacing(id));
            require(custom.marketTerms(BASE_TRADE, terms[i], BASE_TIME).initialized);
        }
    }

    function testBaseBlueBidUsesOfficialCallbackAndWrappedIndexZero() public {
        TermProduct.Quote memory q = _baseQuote(true);
        q.blueMarketId = 0x8793cf302b8ffd655ab97bd1c695dbd967807e8367a65cb2f4edaf1380ba1bda;
        address callback = _supplyBlue(q, 2_000e6);
        (address funding, uint256 beforeSupply) = product.blueBidCapacity(q, BASE_TIME);
        require(funding == callback && beforeSupply > 1_000e6);
        uint256 lenderBefore = BASE_USDC.balanceOf(lender);
        uint128 units = 1_000e6;
        bytes memory signature = _signature(q);
        vm.prank(borrower);
        (bytes32 id, uint256 paid,) = product.fill(q, signature, TermProduct.FillRequest(units, 1, 0, 2 ether));
        _eq(BASE_USDC.balanceOf(lender), lenderBefore);
        _eq(BASE_CORE.credit(id, lender), units);
        _eq(BASE_CORE.debt(id, borrower), units);
        _eq(BASE_CORE.collateral(id, borrower, 0), 2 ether);
        _eq(BASE_CORE.consumed(lender, _group(q)), paid);
        (, uint256 remaining) = product.blueBidCapacity(q, BASE_TIME);
        require(remaining > 0 && remaining < beforeSupply);
    }

    function _apr(bool buy, uint16 bps) private view returns (TermProduct.Quote memory q) {
        q = _baseQuote(buy);
        q.tenor = 30 days;
        q.tick = 0x8000 + bps;
        q.maxAssets = 100e6;
    }

    function testBaseAprWalletBidAndAskAcrossTenors() public {
        require(product.supportsExactApr());
        uint32[] memory tenors = product.tenors();
        for (uint256 i; i < tenors.length; ++i) {
            bool buy = i != 1;
            TermProduct.Quote memory q = _apr(buy, 800);
            q.tenor = tenors[i];
            // 8% simple interest, rounded up once in raw USDC.
            uint128 units = 100e6 + (uint128(8e6) * q.tenor + 365 days - 1) / 365 days;
            (bytes32 id, uint256 paid, uint256 received) = _fill(q, buy ? borrower : lender, units, buy ? 1 ether : 0);
            _eq(paid, 100e6);
            _eq(received, paid);
            _eq(BASE_CORE.credit(id, lender), units);
            _eq(BASE_CORE.debt(id, borrower), units);
            _eq(BASE_CORE.consumed(q.maker, _group(q)), paid);
            _eq(BASE_CORE.toMarket(id).maturity, BASE_TIME + q.tenor);
        }
        _eq(BASE_USDC.balanceOf(borrower), 300e6);
    }

    function testBaseAprBtcEscrowRoundsEachPartialFillAndRefundsRemainder() public {
        _fundBtc();
        TermProduct.Quote memory ask = _apr(false, 800);
        ask.tradingMarketId = BTC_TRADE;
        ask.collateralPerUnitWad = 1e16;
        ask.maxCollateral = 1e7;
        ask.lockCollateral = true;
        vm.prank(borrower);
        product.lockQuoteCollateral(ask);
        // Each 50 USDC partial fill rounds interest up to 0.328768 USDC.
        (bytes32 first,, uint256 received) = _fill(ask, lender, 50_328_768, 0);
        _eq(received, 50e6);
        vm.warp(BASE_TIME + 1);
        (bytes32 second,, uint256 remainder) = _fill(ask, lender, 50_328_768, 0);
        _eq(remainder, 50e6);
        _eq(BASE_CORE.debt(first, borrower) + BASE_CORE.debt(second, borrower), 100_657_536);
        _eq(BASE_CORE.collateral(first, borrower, 0), 503_288);
        _eq(BASE_CORE.collateral(second, borrower, 0), 503_288);
        _eq(BASE_CORE.consumed(borrower, _group(ask)), 100e6);
        vm.prank(borrower);
        product.withdrawQuoteCollateral(ask, false);
        _eq(BASE_BTC.balanceOf(borrower), 1e7 - 2 * 503_288);
        _eq(BASE_BTC.balanceOf(address(product)), 0);
    }

    function testBaseAprBluePartialMatchAndManualRemainder() public {
        TermProduct.Quote memory bid = _apr(true, 800);
        bid.blueMarketId = BASE_TRADE;
        _supplyBlue(bid, 101e6);
        uint256 beforeBalance = BASE_USDC.balanceOf(lender);
        vm.prank(lender);
        require(BASE_USDC.approve(address(BASE_CORE), 0));
        TermProduct.Quote memory ask = _apr(false, 900);
        (bytes32 first,, uint256 received) = product.matchQuotes(bid, _signature(bid), ask, _signature(ask), 40_263_014);
        _eq(received, 40e6);
        _eq(BASE_CORE.consumed(lender, _group(bid)), 40e6);
        _eq(BASE_CORE.consumed(borrower, _group(ask)), 40e6);
        _eq(BASE_CORE.credit(first, lender), 40_263_014);
        vm.warp(BASE_TIME + 60);
        (bytes32 second, uint256 paid,) = _fill(bid, borrower, 60_394_521, 1 ether);
        _eq(paid, 60e6);
        _eq(BASE_CORE.toMarket(second).maturity, BASE_CORE.toMarket(first).maturity + 60);
        _eq(BASE_CORE.debt(second, borrower), 60_394_521);
        _eq(BASE_CORE.consumed(lender, _group(bid)), 100e6);
        _eq(BASE_USDC.balanceOf(lender), beforeBalance);
        _eq(BASE_USDC.balanceOf(borrower), 100e6);
        (, uint256 remaining) = product.blueBidCapacity(bid, block.timestamp);
        require(remaining > 0 && remaining < 2e6);
    }

    function testBaseAprRejectsNonCrossingAndNoncanonicalUnits() public {
        TermProduct.Quote memory bid = _apr(true, 800);
        TermProduct.Quote memory ask = _apr(false, 799);
        bytes memory sig = _signature(bid);
        bytes memory askSig = _signature(ask);
        vm.expectRevert(TermProduct.PriceBound.selector);
        product.matchQuotes(bid, sig, ask, askSig, 100_657_535);
        // No whole principal corresponds to exactly one raw unit of debt at a positive APR.
        vm.expectRevert(TermProduct.PriceBound.selector);
        vm.prank(borrower);
        product.fill(bid, sig, _req(true, 1, 1 ether));
        _eq(BASE_CORE.consumed(lender, _group(bid)), 0);
        _eq(BASE_CORE.consumed(borrower, _group(ask)), 0);
    }

    function _exact() private view returns (ExactAprSettlement.ExactAprQuote memory) {
        return ExactAprSettlement.ExactAprQuote(
            lender, BASE_TRADE, 100e6, 0.08e18, 30 days, BASE_TIME + 1 days, bytes32(uint256(1))
        );
    }

    function _exactSignature(bytes32 digest) private returns (bytes memory) {
        (uint8 v, bytes32 r, bytes32 s) = vm.sign(LENDER_KEY, digest);
        return abi.encodePacked(r, s, v);
    }

    function testBaseAprSecondLegFailureRestoresBudgetAndCollateral() public {
        TermProduct.Quote memory bid = _apr(true, 800);
        bytes memory sig = _signature(bid);
        ExactAprSettlement.ExactAprPlan memory plan =
            ExactAprSettlement(address(product)).previewExactQuote(_exact(), BASE_TIME);
        require(plan.first.assets > 0 && plan.second.assets > 0);
        vm.prank(lender);
        require(BASE_USDC.approve(address(BASE_CORE), plan.first.assets));
        vm.expectRevert();
        vm.prank(borrower);
        product.fill(bid, sig, _req(true, plan.maturityAmount, 1 ether));
        bytes32 id = IdLib.toId(product.marketAt(BASE_TRADE, bid.tenor, BASE_TIME));
        _eq(BASE_CORE.consumed(lender, _group(bid)), 0);
        _eq(BASE_CORE.debt(id, borrower), 0);
        _eq(BASE_CORE.credit(id, lender), 0);
        _eq(BASE_CORE.collateral(id, borrower, 0), 0);
        _eq(IERC20(BASE_WETH).balanceOf(borrower), 10 ether);
        _eq(BASE_USDC.balanceOf(lender), 20_000e6);
        _eq(BASE_USDC.allowance(lender, address(BASE_CORE)), plan.first.assets);
        vm.prank(lender);
        require(BASE_USDC.approve(address(BASE_CORE), bid.maxAssets));
        _fill(bid, borrower, plan.maturityAmount, 1 ether);
        _eq(BASE_CORE.consumed(lender, _group(bid)), bid.maxAssets);
    }

    function testBaseExactAprPreviewGridChangeFillAndCancellation() public {
        ExactAprSettlement exact = ExactAprSettlement(address(product));
        ExactAprSettlement.ExactAprQuote memory q = _exact();
        bytes32 digest = exact.exactQuoteDigest(q);
        bytes memory sig = _exactSignature(digest);
        ExactAprSettlement.ExactAprPlan memory plan = exact.previewExactQuote(q, BASE_TIME);
        _eq(plan.maturityAmount, 100_657_535);
        require(plan.second.units > 0);
        _eq(plan.first.assets + plan.second.assets, q.principal);
        bytes32 id = IdLib.toId(product.marketAt(BASE_TRADE, q.tenor, BASE_TIME));
        vm.prank(BASE_CORE.tickSpacingSetter());
        BASE_CORE.setMarketTickSpacing(id, 1);
        vm.prank(borrower);
        (bytes32 filled, uint128 units) = exact.fillExactQuote(q, sig, 1 ether);
        _eq(filled, id);
        _eq(units, plan.maturityAmount);
        _eq(BASE_CORE.debt(id, borrower), units);
        _eq(BASE_CORE.credit(id, lender), units);
        _eq(BASE_USDC.balanceOf(borrower), q.principal);
        require(exact.exactQuoteClosed(digest));
        vm.expectRevert(ExactAprSettlement.ExactAprQuoteClosed.selector);
        vm.prank(borrower);
        exact.fillExactQuote(q, sig, 0);
        q.salt = bytes32(uint256(2));
        sig = _exactSignature(exact.exactQuoteDigest(q));
        vm.prank(lender);
        exact.cancelExactQuote(q);
        vm.expectRevert(ExactAprSettlement.ExactAprQuoteClosed.selector);
        vm.prank(borrower);
        exact.fillExactQuote(q, sig, 0);
    }

    function testBaseAprRejectsLiveFeeChangesBeforeTakingFunds() public {
        TermProduct.Quote memory bid = _apr(true, 800);
        bytes memory sig = _signature(bid);
        ExactAprSettlement exact = ExactAprSettlement(address(product));
        ExactAprSettlement.ExactAprQuote memory q = _exact();
        bytes32 digest = exact.exactQuoteDigest(q);
        bytes memory fullSig = _exactSignature(digest);
        bytes32 id = product.marketTerms(BASE_TRADE, bid.tenor, BASE_TIME).marketId;
        address setter = BASE_CORE.feeSetter();
        vm.prank(setter);
        BASE_CORE.setMarketSettlementFee(id, 3, 1e12);
        require(BASE_CORE.settlementFee(id, bid.tenor) > 0);
        for (uint256 i; i < 2; ++i) {
            if (i == 1) {
                vm.startPrank(setter);
                BASE_CORE.setMarketSettlementFee(id, 3, 0);
                BASE_CORE.setMarketContinuousFee(id, 1);
                vm.stopPrank();
                _eq(BASE_CORE.settlementFee(id, bid.tenor), 0);
                require(BASE_CORE.continuousFee(id) > 0);
            }
            vm.expectRevert(ExactAprSettlement.UnsupportedExactAprPricing.selector);
            vm.prank(borrower);
            product.fill(bid, sig, _req(true, 100_657_535, 1 ether));
            vm.expectRevert(ExactAprSettlement.UnsupportedExactAprPricing.selector);
            vm.prank(borrower);
            exact.fillExactQuote(q, fullSig, 1 ether);
            require(!exact.exactQuoteClosed(digest));
            _eq(BASE_CORE.consumed(lender, _group(bid)), 0);
            _eq(BASE_CORE.collateral(id, borrower, 0), 0);
            _eq(BASE_USDC.balanceOf(lender), 20_000e6);
        }
    }

    function _baseQuote(bool buy) private view returns (TermProduct.Quote memory quote) {
        quote = _quote(buy);
        quote.tradingMarketId = BASE_TRADE;
        quote.start = BASE_TIME;
        quote.expiry = BASE_TIME + 6 hours;
        quote.continuousFeeCap = type(uint32).max;
    }
}

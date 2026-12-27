// SPDX-License-Identifier: GPL-2.0-or-later
pragma solidity 0.8.34;

import {ExactAprSettlement} from "../src/ExactAprSettlement.sol";
import {TermProduct} from "../src/TermProduct.sol";
import {IMidnight, Market} from "midnight/interfaces/IMidnight.sol";
import {IdLib} from "midnight/libraries/IdLib.sol";
import {TickLib, MAX_TICK} from "midnight/libraries/TickLib.sol";
import {IBlueBuyCallbackFactory} from "../src/interfaces/IBlueFunding.sol";
import {TestBase} from "./TestBase.sol";

abstract contract QuoteSetup is TestBase {
    uint256 internal constant SECP_N = 0xFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFEBAAEDCE6AF48A03BBFD25E8CD0364141;

    function setUp() public virtual {
        vm.chainId(1);
        vm.warp(TIME);
        _actors();
        _mockBlue(address(MIDNIGHT), USDC, WETH);
        _eq(tradingId, TRADE);
        vm.mockCall(address(MIDNIGHT), abi.encodeWithSignature("toMarket(bytes32)"), abi.encode(_rolling()));
        product = new TermProduct(MIDNIGHT, _tenors(), _factory());
    }

    function _factory() internal pure virtual returns (IBlueBuyCallbackFactory) {
        return ETH_BLUE_FACTORY;
    }
}

contract QuoteTest is QuoteSetup {
    function testExactMarketMaturityAndAllImmutableFieldsForEachTenor() public view {
        uint32[] memory enabled = product.tenors();
        for (uint256 i; i < enabled.length; ++i) {
            Market memory expected = _rolling();
            expected.maturity = TIME + enabled[i];
            _eq(keccak256(abi.encode(product.marketAt(TRADE, enabled[i], TIME))), keccak256(abi.encode(expected)));
        }
        Market memory source = product.resolver().resolve(TRADE);
        _eq(IdLib.toId(source), IdLib.toId(_rolling()));
    }

    function testIsolatedChainRebindPreservesConfiguration() public {
        vm.chainId(31337);
        Market memory expected = _rolling();
        expected.chainId = 31337;
        expected.maturity = TIME + 90 days;
        _eq(keccak256(abi.encode(product.marketAt(TRADE, 90 days, TIME))), keccak256(abi.encode(expected)));
        Market memory source = product.resolver().resolve(TRADE);
        _eq(source.chainId, 31337);
    }

    function testAprOnlyOnBaseAndLocalSigningChains() public {
        TermProduct.Quote memory q = _quote(true);
        q.tick = 0x8000 + 800;
        require(!product.supportsExactApr());
        bytes memory sig = _signature(q);
        vm.expectRevert(TermProduct.InvalidTick.selector);
        product.validateQuote(q, sig);
        vm.expectRevert();
        ExactAprSettlement(address(product)).exactQuoteClosed(bytes32(0));

        vm.chainId(31338);
        require(product.supportsExactApr());
        bytes memory local = _signature(q);
        product.validateQuote(q, local);
        vm.chainId(8453);
        require(product.supportsExactApr());
        vm.expectRevert();
        product.validateQuote(q, local);
        product.validateQuote(q, _signature(q));
    }

    function testBadWindowAndUnsupportedTenor() public {
        TermProduct.Quote memory q = _quote(true);
        q.expiry = q.start - 1;
        bytes memory sig = _signature(q);
        vm.expectRevert(TermProduct.InvalidWindow.selector);
        product.validateQuote(q, sig);
        q.expiry = q.start + 1;
        q.tenor = 31 days;
        sig = _signature(q);
        vm.expectRevert(TermProduct.InvalidTenor.selector);
        product.validateQuote(q, sig);
    }

    function testMarketPreviewRejectsDisabledTenor() public {
        vm.expectRevert(TermProduct.InvalidTenor.selector);
        product.marketAt(TRADE, 31 days, TIME);
        vm.expectRevert(TermProduct.InvalidTenor.selector);
        product.marketTerms(TRADE, 31 days, TIME);
    }

    function testDeploymentRejectsEmptyAndInvalidTenorLists() public {
        vm.expectRevert(TermProduct.InvalidTenor.selector);
        new TermProduct(MIDNIGHT, new uint32[](0), ETH_BLUE_FACTORY);

        uint32[] memory terms = new uint32[](2);
        terms[0] = 14 days;
        uint32[4] memory invalid = [uint32(0), 14 days + 1, 36_501 days, 14 days];
        for (uint256 i; i < invalid.length; ++i) {
            terms[1] = invalid[i];
            vm.expectRevert(TermProduct.InvalidTenor.selector);
            new TermProduct(MIDNIGHT, terms, ETH_BLUE_FACTORY);
        }

        terms[1] = 36_500 days;
        TermProduct custom = new TermProduct(MIDNIGHT, terms, ETH_BLUE_FACTORY);
        _eq(keccak256(abi.encode(custom.tenors())), keccak256(abi.encode(terms)));
        _eq(custom.marketAt(TRADE, 36_500 days, TIME).maturity, uint256(TIME) + 36_500 days);
    }

    function testRejectsUnknownOrMismatchedMarket() public {
        vm.expectRevert(TermProduct.InvalidMarket.selector);
        product.marketAt(bytes32(0), 30 days, TIME);
        vm.expectRevert(TermProduct.InvalidMarket.selector);
        product.marketAt(bytes32(uint256(7)), 30 days, TIME);
        vm.mockCall(address(MIDNIGHT), abi.encodeCall(IMidnight.isLltvEnabled, (0.86e18)), abi.encode(false));
        vm.expectRevert(TermProduct.InvalidMarket.selector);
        product.marketAt(TRADE, 30 days, TIME);
    }

    function testStaticQuoteRejectsZeroAndSideInconsistentTerms() public {
        for (uint256 i; i < 8; ++i) {
            bool buy = i < 6;
            TermProduct.Quote memory q = _quote(buy);
            bytes4 reason = TermProduct.InvalidQuote.selector;
            if (i == 0) q.maker = address(0);
            if (i == 1) q.allowedTaker = q.maker;
            if (i == 2) q.maxAssets = 0;
            if (i == 3) {
                q.start = 0;
                q.expiry = 0;
                reason = TermProduct.InvalidWindow.selector;
            }
            if (i == 4) q.collateralPerUnitWad = 1;
            if (i == 5) q.maxCollateral = 1;
            if (i == 6) q.collateralPerUnitWad = 0;
            if (i == 7) q.maxCollateral = 0;
            bytes memory sig = _signature(q);
            vm.expectRevert(reason);
            product.validateQuote(q, sig);
        }
    }

    function testSignatureMalformedWrongSignerAndHighS() public {
        TermProduct.Quote memory q = _quote(true);
        vm.expectRevert(TermProduct.InvalidSignature.selector);
        product.validateQuote(q, hex"dead");
        bytes memory wrong = _sign(q, THIRD_KEY);
        vm.expectRevert(TermProduct.InvalidSignature.selector);
        product.validateQuote(q, wrong);
        (uint8 v, bytes32 r, bytes32 s) = vm.sign(LENDER_KEY, product.quoteDigest(q));
        bytes memory malleable = abi.encodePacked(r, bytes32(SECP_N - uint256(s)), v == 27 ? uint8(28) : uint8(27));
        vm.expectRevert(TermProduct.InvalidSignature.selector);
        product.validateQuote(q, malleable);
    }

    function testSignatureCannotReplayAcrossProductsOrChainIds() public {
        TermProduct.Quote memory q = _quote(true);
        bytes memory sig = _signature(q);
        TermProduct other = new TermProduct(MIDNIGHT, _tenors(), ETH_BLUE_FACTORY);
        vm.expectRevert(TermProduct.InvalidSignature.selector);
        other.validateQuote(q, sig);
        vm.chainId(31337);
        vm.expectRevert(TermProduct.InvalidSignature.selector);
        product.validateQuote(q, sig);
    }

    function testAllSignedFieldsAffectDigestAndSameSaltCanCreateNewGroup() public {
        TermProduct.Quote memory baseline = _quote(false);
        bytes memory signature = _signature(baseline);
        _eq(product.validateQuote(baseline, signature), product.quoteDigest(baseline));
        for (uint256 i; i < 13; ++i) {
            TermProduct.Quote memory q = _quote(false);
            bytes4 reason = TermProduct.InvalidSignature.selector;
            if (i == 0) q.maker = third;
            if (i == 1) {
                q.buy = true;
                reason = TermProduct.InvalidQuote.selector;
            }
            if (i == 2) q.tenor = 30 days;
            if (i == 3) ++q.start;
            if (i == 4) ++q.expiry;
            if (i == 5) q.tick += 4;
            if (i == 6) --q.maxAssets;
            if (i == 7) ++q.continuousFeeCap;
            if (i == 8) q.allowedTaker = third;
            if (i == 9) {
                q.policyHash = bytes32(uint256(7));
                reason = TermProduct.InvalidMarket.selector;
            }
            if (i == 10) q.salt = bytes32(uint256(7));
            if (i == 11) --q.collateralPerUnitWad;
            if (i == 12) --q.maxCollateral;
            require(_group(q) != _group(baseline), "unsigned field");
            vm.expectRevert(reason);
            product.validateQuote(q, signature);
        }
    }

    function testQuoteCapSentinelAndTickBoundaries() public {
        TermProduct.Quote memory q = _quote(true);
        q.maxAssets = type(uint128).max - 1;
        _eq(product.validateQuote(q, _signature(q)), product.quoteDigest(q));
        q.maxAssets++;
        bytes memory sig = _signature(q);
        vm.expectRevert(TermProduct.InvalidQuote.selector);
        product.validateQuote(q, sig);
        q.maxAssets = 1;
        q.tick = 6745;
        sig = _signature(q);
        vm.expectRevert(TermProduct.InvalidTick.selector);
        product.validateQuote(q, sig);
    }

    function testFuzz_ExactMaturityAndNativeMarketId(uint40 timestamp, uint8 i) public view {
        uint32 tenor = _tenors()[i % 3];
        Market memory market = product.marketAt(TRADE, tenor, timestamp);
        _eq(market.maturity, uint256(timestamp) + tenor);
        Market memory same = _rolling();
        same.maturity = market.maturity;
        _eq(IdLib.toId(market), IdLib.toId(same));
        ++same.maturity;
        require(IdLib.toId(market) != IdLib.toId(same), "maturity did not bind");
    }

    function testFuzz_MonotonicTickGrid(uint16 tick) public pure {
        uint256 previous = tick % 6744;
        require(TickLib.tickToPrice(previous) <= TickLib.tickToPrice(previous + 1), "tick is not monotone");
    }
}

contract QuoteFuzzTest is QuoteSetup {
    function setUp() public override {
        vm.mockCall(
            address(ETH_BLUE_FACTORY), abi.encodeCall(IBlueBuyCallbackFactory.MIDNIGHT, ()), abi.encode(MIDNIGHT)
        );
        vm.mockCall(address(ETH_BLUE_FACTORY), abi.encodeCall(IBlueBuyCallbackFactory.BLUE, ()), abi.encode(this));
        super.setUp();
    }

    function _factory() internal pure override returns (IBlueBuyCallbackFactory) {
        return ETH_BLUE_FACTORY;
    }

    function testFuzz_CompleteQuotesValidateAndBindEveryField(TermProduct.Quote memory raw, uint256 seed, uint8 mode)
        public
    {
        (TermProduct.Quote memory quote, uint256 key) = _validQuote(raw, seed, mode);
        bytes memory signature = _sign(quote, key);
        bytes32 digest = product.validateQuote(quote, signature);
        _eq(digest, product.quoteDigest(quote));
        bytes32 group = product.quoteGroup(digest);

        // A fresh copy prevents one mutation from affecting the next field check.
        bytes memory encoded = abi.encode(quote);
        for (uint256 field; field < 17; ++field) {
            TermProduct.Quote memory changed = abi.decode(encoded, (TermProduct.Quote));
            bytes4 reason = _changeSignedField(changed, field);
            require(_group(changed) != group, "field did not change the group");
            vm.expectRevert(reason);
            product.validateQuote(changed, signature);
        }
    }

    function testFuzz_RejectsInvalidQuotesEvenWithFreshSignatures(
        TermProduct.Quote memory raw,
        uint256 seed,
        uint8 mode,
        uint8 invalid
    ) public {
        (TermProduct.Quote memory quote, uint256 key) = _validQuote(raw, seed, mode);
        uint256 fault = invalid % 8;
        bytes4 reason = TermProduct.InvalidQuote.selector;
        if (fault == 0) quote.maxAssets = 0;
        if (fault == 1) quote.maxAssets = type(uint128).max;
        if (fault == 2) quote.allowedTaker = quote.maker;
        if (fault == 3) quote.maker = address(0);
        if (fault == 4) {
            quote.expiry = 0;
            reason = TermProduct.InvalidWindow.selector;
        }
        if (fault == 5) {
            quote.tenor = _tenors()[0] + 1;
            reason = TermProduct.InvalidTenor.selector;
        }
        if (fault == 6) {
            quote.tick = uint16(MAX_TICK + 1);
            reason = TermProduct.InvalidTick.selector;
        }
        if (fault == 7) quote.collateralPerUnitWad = quote.buy ? 1 : 0;
        bytes memory signature = _sign(quote, key);
        vm.expectRevert(reason);
        product.validateQuote(quote, signature);
    }

    function _validQuote(TermProduct.Quote memory quote, uint256 seed, uint8 mode)
        private
        returns (TermProduct.Quote memory, uint256 key)
    {
        key = 1 + seed % (SECP_N - 1);
        quote.maker = vm.addr(key);
        quote.buy = mode % 3 != 1;
        quote.tenor = _tenors()[quote.tenor % 3];
        if (quote.start > quote.expiry) (quote.start, quote.expiry) = (quote.expiry, quote.start);
        if (quote.expiry == 0) quote.expiry = 1;
        quote.tick %= uint16(MAX_TICK + 1);
        if (TickLib.tickToPrice(quote.tick) == 0) quote.tick = TICK;
        quote.maxAssets = 1 + quote.maxAssets % (type(uint128).max - 1);
        if (quote.allowedTaker == quote.maker) quote.allowedTaker = address(0);
        quote.tradingMarketId = TRADE;
        quote.policyHash = POLICY;
        quote.collateralPerUnitWad = quote.buy ? 0 : (quote.collateralPerUnitWad == 0 ? 1 : quote.collateralPerUnitWad);
        quote.maxCollateral = quote.buy ? 0 : (quote.maxCollateral == 0 ? 1 : quote.maxCollateral);
        if (mode % 3 != 2) quote.blueMarketId = bytes32(0);
        else if (quote.blueMarketId == bytes32(0)) quote.blueMarketId = bytes32(uint256(1));
        quote.revolving = false;
        quote.lockCollateral = false;
        return (quote, key);
    }

    function _changeSignedField(TermProduct.Quote memory quote, uint256 field) private view returns (bytes4 reason) {
        reason = TermProduct.InvalidSignature.selector;
        if (field == 16) {
            quote.tradingMarketId = bytes32(0);
            return TermProduct.InvalidMarket.selector;
        }
        if (field == 0) {
            address replacement = lender;
            if (replacement == quote.maker || replacement == quote.allowedTaker) replacement = borrower;
            if (replacement == quote.maker || replacement == quote.allowedTaker) replacement = third;
            quote.maker = replacement;
        }
        if (field == 1) {
            quote.buy = !quote.buy;
            return quote.blueMarketId == bytes32(0)
                ? TermProduct.InvalidQuote.selector
                : TermProduct.InvalidBlueFunding.selector;
        }
        if (field == 2) quote.tenor = quote.tenor == 30 days ? uint32(90 days) : uint32(30 days);
        if (field == 3) quote.start = quote.start == 0 ? 1 : quote.start - 1;
        if (field == 4) {
            quote.expiry = quote.expiry == type(uint64).max ? quote.expiry - 1 : quote.expiry + 1;
            if (quote.expiry < quote.start) return TermProduct.InvalidWindow.selector;
        }
        if (field == 5) quote.tick = quote.tick == TICK ? TICK + 4 : TICK;
        if (field == 6) quote.maxAssets = quote.maxAssets == 1 ? 2 : 1;
        if (field == 7) quote.continuousFeeCap ^= 1;
        if (field == 8) {
            quote.allowedTaker = quote.allowedTaker != address(0) ? address(0) : (quote.maker == third ? lender : third);
        }
        if (field == 9) {
            quote.policyHash ^= bytes32(uint256(1));
            return TermProduct.InvalidMarket.selector;
        }
        if (field == 10) quote.salt ^= bytes32(uint256(1));
        if (field == 11) {
            quote.collateralPerUnitWad = quote.collateralPerUnitWad == 1 ? 2 : 1;
            if (quote.buy) return TermProduct.InvalidQuote.selector;
        }
        if (field == 12) {
            quote.maxCollateral = quote.maxCollateral == 1 ? 2 : 1;
            if (quote.buy) return TermProduct.InvalidQuote.selector;
        }
        if (field == 15) {
            quote.lockCollateral = !quote.lockCollateral;
            if (quote.buy) return TermProduct.InvalidCollateralLock.selector;
        }
        if (field == 14) {
            quote.revolving = true;
            if (!quote.buy || quote.blueMarketId != bytes32(0)) return TermProduct.InvalidQuote.selector;
        }
        if (field == 13) {
            quote.blueMarketId = quote.blueMarketId == bytes32(0) ? bytes32(uint256(1)) : bytes32(0);
            if (!quote.buy) return TermProduct.InvalidBlueFunding.selector;
        }
    }
}

contract UnitGasTest is QuoteSetup {
    function testGas_VerifyBidSignature() public {
        TermProduct.Quote memory q = _quote(true);
        bytes memory sig = _signature(q);
        _eq(product.validateQuote(q, sig), product.quoteDigest(q));
    }

    function testGas_VerifyAskSignature() public {
        TermProduct.Quote memory q = _quote(false);
        bytes memory sig = _signature(q);
        _eq(product.validateQuote(q, sig), product.quoteDigest(q));
    }
}

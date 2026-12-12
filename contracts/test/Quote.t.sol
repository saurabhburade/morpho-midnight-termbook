// SPDX-License-Identifier: GPL-2.0-or-later
pragma solidity 0.8.34;

import {TermProduct} from "../src/TermProduct.sol";
import {IMidnight, Market} from "midnight/interfaces/IMidnight.sol";
import {IdLib} from "midnight/libraries/IdLib.sol";
import {TickLib} from "midnight/libraries/TickLib.sol";
import {TestBase} from "./TestBase.sol";

abstract contract QuoteSetup is TestBase {
    function setUp() public virtual {
        vm.chainId(1);
        vm.warp(TIME);
        _actors();
        vm.mockCall(address(MIDNIGHT), abi.encodeCall(IMidnight.toMarket, (TEMPLATE)), abi.encode(_canonical()));
        product = new TermProduct(MIDNIGHT, TEMPLATE, WETH, _tenors(), NO_BLUE_FACTORY);
    }
}

contract QuoteTest is QuoteSetup {
    uint256 private constant SECP_N = 0xFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFEBAAEDCE6AF48A03BBFD25E8CD0364141;

    function testExactMarketMaturityAndAllImmutableFieldsForEachTenor() public view {
        uint32[] memory enabled = product.tenors();
        for (uint256 i; i < enabled.length; ++i) {
            Market memory expected = _canonical();
            expected.maturity = TIME + enabled[i];
            _eq(keccak256(abi.encode(product.marketAt(enabled[i], TIME))), keccak256(abi.encode(expected)));
        }
        _eq(IdLib.toId(product.canonicalMarket()), TEMPLATE);
    }

    function testIsolatedChainRebindPreservesConfiguration() public {
        vm.chainId(31337);
        Market memory expected = _canonical();
        expected.chainId = 31337;
        expected.maturity = TIME + 90 days;
        _eq(keccak256(abi.encode(product.marketAt(90 days, TIME))), keccak256(abi.encode(expected)));
        _eq(product.canonicalMarket().chainId, 1);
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
        TermProduct other = new TermProduct(MIDNIGHT, TEMPLATE, WETH, _tenors(), NO_BLUE_FACTORY);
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
                q.templateCommitment = bytes32(uint256(7));
                reason = TermProduct.InvalidTemplate.selector;
            }
            if (i == 10) q.salt = bytes32(uint256(7));
            if (i == 11) --q.wethPerUnitWad;
            if (i == 12) --q.maxWeth;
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
        Market memory market = product.marketAt(tenor, timestamp);
        _eq(market.maturity, uint256(timestamp) + tenor);
        Market memory same = _canonical();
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

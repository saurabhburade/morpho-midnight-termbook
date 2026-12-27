// SPDX-License-Identifier: GPL-2.0-or-later
pragma solidity 0.8.34;

import {ExactAprSettlement} from "../src/ExactAprSettlement.sol";
import {TermProduct} from "../src/TermProduct.sol";
import {ForkBase} from "./ForkBase.sol";
import {IdLib} from "midnight/libraries/IdLib.sol";

contract ExactAprProductForkTest is ForkBase {
    ExactAprSettlement private exact;

    function setUp() public override {
        vm.createSelectFork(vm.envString("FORK_RPC_URL"), PIN);
        _eq(address(MIDNIGHT).codehash, 0x94dfc372cddf727c3cb9649ffab79f400260e1f50c380324e4ad0cf5ab29d9a7);
        vm.chainId(31337);
        _actors();
        product = new TermProduct(MIDNIGHT, _tenors(), ETH_BLUE_FACTORY);
        exact = ExactAprSettlement(address(product));
        _fund(lender);
        _fund(borrower);
        vm.startPrank(borrower);
        require(WRAPPED.approve(address(exact), type(uint256).max));
        vm.stopPrank();
        vm.warp(START);
    }

    function testExactAprBlendSettlesOneMaturity() public {
        ExactAprSettlement.ExactAprQuote memory quote = _exactQuote();
        bytes32 digest = exact.exactQuoteDigest(quote);
        bytes memory signature = _signExact(digest);
        ExactAprSettlement.ExactAprPlan memory preview = exact.previewExactQuote(quote, block.timestamp);
        _eq(preview.maturityAmount, 100_657_535);
        _eq(preview.first.tick, 4376);
        _eq(preview.second.tick, 4380);
        uint256 lenderBalance = USD.balanceOf(lender);
        uint256 borrowerBalance = USD.balanceOf(borrower);

        vm.prank(borrower);
        (bytes32 id, uint128 amount) = exact.fillExactQuote(quote, signature, 0.1 ether);
        _eq(amount, 100_657_535);
        _eq(MIDNIGHT.credit(id, lender), amount);
        _eq(MIDNIGHT.debt(id, borrower), amount);
        _eq(MIDNIGHT.toMarket(id).maturity, block.timestamp + 30 days);
        _eq(USD.balanceOf(lender) + 100e6, lenderBalance);
        _eq(USD.balanceOf(borrower), borrowerBalance + 100e6);

        vm.expectRevert(ExactAprSettlement.ExactAprQuoteClosed.selector);
        vm.prank(borrower);
        exact.fillExactQuote(quote, signature, 0);
    }

    function testSameExactAprSignatureSettlesWhenTickGridChangesBeforeFill() public {
        ExactAprSettlement.ExactAprQuote memory quote = _exactQuote();
        bytes memory signature = _signExact(exact.exactQuoteDigest(quote));
        ExactAprSettlement.ExactAprPlan memory before = exact.previewExactQuote(quote, block.timestamp);
        bytes32 id = IdLib.toId(product.marketAt(BLUE_MARKET, 30 days, block.timestamp));
        vm.prank(MIDNIGHT.tickSpacingSetter());
        MIDNIGHT.setMarketTickSpacing(id, 1);
        ExactAprSettlement.ExactAprPlan memory afterChange = exact.previewExactQuote(quote, block.timestamp);
        _eq(before.maturityAmount, afterChange.maturityAmount);
        require(before.first.tick != afterChange.first.tick);
        vm.prank(borrower);
        (, uint128 amount) = exact.fillExactQuote(quote, signature, 0.1 ether);
        _eq(amount, 100_657_535);
        _eq(MIDNIGHT.credit(id, lender), amount);
        _eq(MIDNIGHT.debt(id, borrower), amount);
    }

    function testExactAprSecondLegFailureRollsBackFirstLegAndCollateral() public {
        ExactAprSettlement.ExactAprQuote memory quote = _exactQuote();
        bytes32 digest = exact.exactQuoteDigest(quote);
        bytes memory signature = _signExact(digest);
        bytes32 id = IdLib.toId(product.marketAt(BLUE_MARKET, 30 days, block.timestamp));
        uint256 collateralBefore = WRAPPED.balanceOf(borrower);
        uint256 lenderBefore = USD.balanceOf(lender);
        uint256 allowance = exact.previewExactQuote(quote, block.timestamp).first.assets;
        vm.prank(lender);
        require(USD.approve(address(MIDNIGHT), allowance));

        vm.expectRevert();
        vm.prank(borrower);
        exact.fillExactQuote(quote, signature, 0.1 ether);

        require(!exact.exactQuoteClosed(digest));
        _eq(MIDNIGHT.credit(id, lender), 0);
        _eq(MIDNIGHT.debt(id, borrower), 0);
        _eq(MIDNIGHT.collateral(id, borrower, 0), 0);
        _eq(WRAPPED.balanceOf(borrower), collateralBefore);
        _eq(USD.balanceOf(lender), lenderBefore);
        _eq(USD.allowance(lender, address(MIDNIGHT)), allowance);
    }

    function testExactAprCancelledQuoteCannotFill() public {
        ExactAprSettlement.ExactAprQuote memory quote = _exactQuote();
        bytes memory signature = _signExact(exact.exactQuoteDigest(quote));
        vm.prank(lender);
        exact.cancelExactQuote(quote);
        vm.expectRevert(ExactAprSettlement.ExactAprQuoteClosed.selector);
        vm.prank(borrower);
        exact.fillExactQuote(quote, signature, 0.1 ether);
    }

    function _exactQuote() private view returns (ExactAprSettlement.ExactAprQuote memory) {
        return ExactAprSettlement.ExactAprQuote({
            lender: lender,
            tradingMarketId: BLUE_MARKET,
            principal: 100e6,
            aprWad: 0.08e18,
            tenor: 30 days,
            expiry: START + 1 days,
            salt: bytes32(uint256(1))
        });
    }

    function _signExact(bytes32 digest) private returns (bytes memory) {
        (uint8 v, bytes32 r, bytes32 s) = vm.sign(LENDER_KEY, digest);
        return abi.encodePacked(r, s, v);
    }
}

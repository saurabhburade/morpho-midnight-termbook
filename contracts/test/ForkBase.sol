// SPDX-License-Identifier: GPL-2.0-or-later
pragma solidity 0.8.34;

import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {TermProduct} from "../src/TermProduct.sol";
import {IMidnight, Market, Offer} from "midnight/interfaces/IMidnight.sol";
import {IdLib} from "midnight/libraries/IdLib.sol";
import {IOracle} from "midnight/interfaces/IOracle.sol";
import {TestBase} from "./TestBase.sol";

interface WrappedEther {
    function deposit() external payable;
}

abstract contract ForkBase is TestBase {
    address internal constant WHALE = 0x55FE002aefF02F77364de339a1292923A15844B8;
    uint64 internal constant START = TIME + 60;
    uint128 internal constant UNITS = 40_000e6;
    uint128 internal constant COLLATERAL = 65 ether;
    bytes32 internal constant BLUE_MARKET = 0x94b823e6bd8ea533b4e33fbc307faea0b307301bc48763acc4d4aa4def7636cd;
    IERC20 internal constant USD = IERC20(USDC);
    IERC20 internal constant WRAPPED = IERC20(WETH);

    function setUp() public virtual {
        vm.createSelectFork(vm.envString("FORK_RPC_URL"), PIN);
        _eq(block.chainid, 1);
        _eq(block.timestamp, TIME);
        _eq(address(MIDNIGHT).codehash, 0x94dfc372cddf727c3cb9649ffab79f400260e1f50c380324e4ad0cf5ab29d9a7);
        _eq(keccak256(abi.encode(MIDNIGHT.toMarket(TEMPLATE))), keccak256(abi.encode(_canonical())));
        _actors();
        product = new TermProduct(MIDNIGHT, TEMPLATE, WETH, _tenors(), ETH_BLUE_FACTORY);
        _fund(lender);
        _fund(borrower);
        _fund(third);
        vm.warp(START);
    }

    function _fund(address actor) internal {
        vm.prank(WHALE);
        require(USD.transfer(actor, 1_000_000e6), "fork faucet transfer");
        vm.deal(actor, 500 ether);
        vm.startPrank(actor);
        WrappedEther(WETH).deposit{value: 400 ether}();
        MIDNIGHT.setIsAuthorized(address(product), true, actor);
        require(USD.approve(address(MIDNIGHT), type(uint256).max));
        require(USD.approve(address(product), type(uint256).max));
        require(WRAPPED.approve(address(product), type(uint256).max));
        require(WRAPPED.approve(address(MIDNIGHT), type(uint256).max));
        vm.stopPrank();
    }

    function _target(uint32 tenor) internal view returns (Market memory market, bytes32 id) {
        market = product.marketAt(tenor, block.timestamp);
        id = IdLib.toId(market);
    }

    function _open() internal returns (Market memory market, bytes32 id) {
        (id,,) = _fill(_quote(true), borrower, UNITS, COLLATERAL);
        market = MIDNIGHT.toMarket(id);
    }

    function _expectFill(bytes4 reason, TermProduct.Quote memory q, address taker, TermProduct.FillRequest memory req)
        internal
    {
        bytes memory sig = _signature(q);
        vm.expectRevert(reason);
        vm.prank(taker);
        product.fill(q, sig, req);
    }

    function _directOffer(TermProduct.Quote memory q, Market memory market) internal view returns (Offer memory) {
        return Offer(
            market,
            q.buy,
            q.maker,
            q.start,
            q.expiry,
            q.tick,
            _group(q),
            address(0),
            "",
            q.buy ? address(0) : q.maker,
            address(product),
            false,
            0,
            q.maxAssets,
            q.continuousFeeCap
        );
    }

    function _stateHash(bytes32 id, bytes32 group, address maker, address taker) internal view returns (bytes32) {
        return keccak256(
            abi.encode(
                MIDNIGHT.consumed(maker, group),
                MIDNIGHT.credit(id, maker),
                MIDNIGHT.debt(id, maker),
                MIDNIGHT.credit(id, taker),
                MIDNIGHT.debt(id, taker),
                MIDNIGHT.collateral(id, maker, 1),
                MIDNIGHT.collateral(id, taker, 1),
                USD.balanceOf(maker),
                USD.balanceOf(taker),
                WRAPPED.balanceOf(maker),
                WRAPPED.balanceOf(taker),
                USD.balanceOf(address(product)),
                WRAPPED.balanceOf(address(product)),
                USD.balanceOf(address(MIDNIGHT)),
                WRAPPED.balanceOf(address(MIDNIGHT))
            )
        );
    }

    function _cancel(TermProduct.Quote memory q) internal {
        bytes32 group = _group(q);
        vm.prank(q.maker);
        MIDNIGHT.setConsumed(group, type(uint128).max, q.maker);
    }

    function _price(uint256 newPrice) internal {
        vm.mockCall(WETH_ORACLE, abi.encodeCall(IOracle.price, ()), abi.encode(newPrice));
    }

    function _payOrSeize(Market memory market, uint256 units, bool post) internal returns (uint256, uint256) {
        vm.prank(third);
        return MIDNIGHT.liquidate(market, 1, 0, units, borrower, post, third, address(0), "");
    }
}

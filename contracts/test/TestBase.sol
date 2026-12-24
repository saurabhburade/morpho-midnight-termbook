// SPDX-License-Identifier: GPL-2.0-or-later
pragma solidity 0.8.34;

import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {TermProduct} from "../src/TermProduct.sol";
import {IBlueBuyCallbackFactory, BlueMarketParams} from "../src/interfaces/IBlueFunding.sol";
import {CollateralParams, IMidnight, Market} from "midnight/interfaces/IMidnight.sol";

interface Vm {
    function etch(address, bytes calldata) external;
    function addr(uint256) external returns (address);
    function sign(uint256, bytes32) external returns (uint8, bytes32, bytes32);
    function prank(address) external;
    function startPrank(address) external;
    function stopPrank() external;
    function warp(uint256) external;
    function chainId(uint256) external;
    function deal(address, uint256) external;
    function expectRevert(bytes4) external;
    function expectPartialRevert(bytes4) external;
    function expectRevert() external;
    function expectEmit(bool, bool, bool, bool, address) external;
    function envString(string memory) external returns (string memory);
    function createSelectFork(string memory, uint256) external returns (uint256);
    function mockCall(address, bytes calldata, bytes calldata) external;
    function mockCallRevert(address, bytes calldata, bytes calldata) external;
    function clearMockedCalls() external;
    function snapshotState() external returns (uint256);
    function revertToStateAndDelete(uint256) external returns (bool);
    function snapshotGasLastCall(string memory, string memory) external returns (uint256);
    function snapshotValue(string memory, string memory, uint256) external;
}

abstract contract TestBase {
    Vm internal constant vm = Vm(address(uint160(uint256(keccak256("hevm cheat code")))));
    IMidnight internal constant MIDNIGHT = IMidnight(0x471686c42792F93528B000beF54bC10E3aa2045f);
    IBlueBuyCallbackFactory internal constant NO_BLUE_FACTORY = IBlueBuyCallbackFactory(address(0));
    IBlueBuyCallbackFactory internal constant ETH_BLUE_FACTORY =
        IBlueBuyCallbackFactory(0x172d1FdC5f79bFe1ED46448f18541E591E5c93a7);
    bytes32 internal constant TEMPLATE = 0x7697dbcf69e272e6ee7a2f5d9d6e3984b3c6ad13c71a3bed9ac51dfd06bb20ba;
    address internal constant USDC = 0xA0b86991c6218b36c1d19D4a2e9Eb0cE3606eB48;
    address internal constant WETH = 0xC02aaA39b223FE8D0A0e5C4F27eAD9083C756Cc2;
    address internal constant WETH_ORACLE = 0x0F948CBa8231Db7898ef36A4212581Ad7b1B4580;
    uint256 internal constant PIN = 26598293;
    uint64 internal constant TIME = 1796887607;
    uint128 internal constant USDC_UNIT = 1e6;
    uint256 internal constant LENDER_KEY = 0xA11CE;
    uint256 internal constant BORROWER_KEY = 0xB0B;
    uint256 internal constant THIRD_KEY = 0xC4A01;
    uint16 internal constant TICK = 4300;

    TermProduct internal product;
    address internal lender;
    address internal borrower;
    address internal third;

    bytes32 internal constant POLICY = keccak256("Blue.singleCollateral.cursor=300000000000000000.rcf=0.gates=0.v1");
    bytes32 internal constant TRADE = 0x94b823e6bd8ea533b4e33fbc307faea0b307301bc48763acc4d4aa4def7636cd;
    bytes32 internal tradingId = TRADE;

    function _mockBlue(address core, address loan, address collateral) internal {
        vm.mockCall(address(ETH_BLUE_FACTORY), abi.encodeCall(IBlueBuyCallbackFactory.MIDNIGHT, ()), abi.encode(core));
        vm.mockCall(address(ETH_BLUE_FACTORY), abi.encodeCall(IBlueBuyCallbackFactory.BLUE, ()), abi.encode(this));
        if (loan.code.length == 0) vm.etch(loan, hex"00");
        if (collateral.code.length == 0) vm.etch(collateral, hex"00");
        vm.etch(WETH_ORACLE, hex"00");
        vm.mockCall(core, abi.encodeCall(IMidnight.isLltvEnabled, (0.86e18)), abi.encode(true));
        vm.mockCall(core, abi.encodeCall(IMidnight.isLiquidationCursorEnabled, (0.3e18)), abi.encode(true));
        BlueMarketParams memory params =
            BlueMarketParams(loan, collateral, WETH_ORACLE, 0x870aC11D48B15DB9a138Cf899d20F13F79Ba00BC, 0.86e18);
        tradingId = keccak256(abi.encode(params));
        vm.mockCall(address(this), abi.encodeWithSignature("idToMarketParams(bytes32)"), abi.encode(params));
        vm.mockCall(address(this), abi.encodeWithSignature("idToMarketParams(bytes32)", tradingId), abi.encode(params));
    }

    function _tenors() internal pure returns (uint32[] memory terms) {
        terms = new uint32[](3);
        terms[0] = 30 days;
        terms[1] = 90 days;
        terms[2] = 180 days;
    }

    function _actors() internal {
        lender = vm.addr(LENDER_KEY);
        borrower = vm.addr(BORROWER_KEY);
        third = vm.addr(THIRD_KEY);
    }

    function _canonical() internal pure returns (Market memory) {
        CollateralParams[] memory params = new CollateralParams[](2);
        params[0] = CollateralParams(USDC, 0.98e18, 0.3e18, 0x8d1A84515B54C58bAc3b18315B6b1f17dA5cf6ca);
        params[1] = CollateralParams(WETH, 0.86e18, 0.3e18, WETH_ORACLE);
        return Market(1, address(MIDNIGHT), USDC, params, 1798210800, 300000e6, address(0), address(0));
    }

    function _rolling() internal pure returns (Market memory) {
        CollateralParams[] memory params = new CollateralParams[](1);
        params[0] = CollateralParams(WETH, 0.86e18, 0.3e18, WETH_ORACLE);
        return Market(1, address(MIDNIGHT), USDC, params, 0, 0, address(0), address(0));
    }

    function _quote(bool buy) internal view returns (TermProduct.Quote memory q) {
        q = TermProduct.Quote({
            tradingMarketId: tradingId,
            maker: buy ? lender : borrower,
            buy: buy,
            tenor: 90 days,
            start: TIME,
            expiry: TIME + 6 hours,
            tick: TICK,
            maxAssets: 100000e6,
            continuousFeeCap: 0,
            allowedTaker: address(0),
            policyHash: POLICY,
            salt: bytes32(uint256(1)),
            collateralPerUnitWad: buy ? 0 : 1e27,
            maxCollateral: buy ? 0 : 100 ether,
            blueMarketId: bytes32(0),
            revolving: false,
            lockCollateral: false
        });
    }

    function _sign(TermProduct.Quote memory q, uint256 key) internal returns (bytes memory) {
        (uint8 v, bytes32 r, bytes32 s) = vm.sign(key, product.quoteDigest(q));
        return abi.encodePacked(r, s, v);
    }

    function _signature(TermProduct.Quote memory q) internal returns (bytes memory) {
        return _sign(q, q.buy ? LENDER_KEY : BORROWER_KEY);
    }

    function _group(TermProduct.Quote memory q) internal view returns (bytes32) {
        return product.quoteGroup(product.quoteDigest(q));
    }

    function _req(bool buy, uint128 units, uint128 collateralAssets)
        internal
        pure
        returns (TermProduct.FillRequest memory)
    {
        return TermProduct.FillRequest(units, buy ? 1 : type(uint256).max, 0, collateralAssets);
    }

    function _fill(TermProduct.Quote memory q, address taker, uint128 units, uint128 collateralAssets)
        internal
        returns (bytes32, uint256, uint256)
    {
        bytes memory signature = _signature(q);
        vm.prank(taker);
        return product.fill(q, signature, _req(q.buy, units, collateralAssets));
    }

    function _supplyBlue(TermProduct.Quote memory q, uint256 amount) internal returns (address callback) {
        callback = product.blueFactory().createBlueBuyCallback(q.maker, q.salt);
        BlueMarketParams memory params = product.blue().idToMarketParams(q.blueMarketId);
        vm.startPrank(q.maker);
        require(IERC20(params.loanToken).approve(address(product.blue()), amount));
        product.blue().supply(params, amount, 0, callback, "");
        vm.stopPrank();
    }

    function _eq(uint256 x, uint256 y) internal pure {
        require(x == y, "numeric mismatch");
    }

    function _eq(bytes32 x, bytes32 y) internal pure {
        require(x == y, "bytes mismatch");
    }
}

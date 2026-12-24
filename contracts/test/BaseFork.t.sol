// SPDX-License-Identifier: GPL-2.0-or-later
pragma solidity 0.8.34;

import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {IMidnight, Market, CollateralParams} from "midnight/interfaces/IMidnight.sol";
import {IdLib} from "midnight/libraries/IdLib.sol";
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

    function testBaseTwoMarketsSameProductAndOracleBound() public {
        bytes32 btcTrade = 0x9103c3b4e834476c9a62ea009ba2c884ee42e94e6e314a26f04d312434191836;
        IERC20 btc = IERC20(0xcbB7C0000aB88B473b1f5aFd9ef808440eed33Bf);
        Market memory alternate =
            product.marketAt(0xec8f703608706128baf101d3c3358550a42f6c3f886136e1792ade4ad2eaf6f4, 90 days, BASE_TIME);
        require(
            alternate.collateralParams[0].oracle
                != product.marketAt(btcTrade, 90 days, BASE_TIME).collateralParams[0].oracle
        );
        TermProduct.Quote memory bid = _baseQuote(true);
        bytes memory signature = _signature(bid);
        vm.prank(borrower);
        (bytes32 ethId,,) = product.fill(bid, signature, TermProduct.FillRequest(100e6, 1, 0, 1 ether));
        // Pinned fork only. The test borrower receives 0.1 cbBTC in eight-decimal units.
        address holder = address(product.blue());
        vm.prank(holder);
        require(btc.transfer(borrower, 1e7));
        vm.prank(borrower);
        require(btc.approve(address(product), 1e7));
        TermProduct.Quote memory ask = _baseQuote(false);
        ask.tradingMarketId = btcTrade;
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

    function _baseQuote(bool buy) private view returns (TermProduct.Quote memory quote) {
        quote = _quote(buy);
        quote.tradingMarketId = BASE_TRADE;
        quote.start = BASE_TIME;
        quote.expiry = BASE_TIME + 6 hours;
        quote.continuousFeeCap = type(uint32).max;
    }
}

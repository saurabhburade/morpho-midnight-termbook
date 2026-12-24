// SPDX-License-Identifier: GPL-2.0-or-later
pragma solidity 0.8.34;

import {TermProduct} from "../src/TermProduct.sol";
import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {Market} from "midnight/interfaces/IMidnight.sol";
import {TickLib} from "midnight/libraries/TickLib.sol";
import {ForkBase} from "./ForkBase.sol";
import {TestBase} from "./TestBase.sol";

contract RollingHandler is TestBase {
    struct Order {
        TermProduct.Quote quote;
        bytes signature;
        bytes32 digest;
        bytes32 group;
        uint256 consumed;
        uint256 posted;
        bool cancelled;
    }

    uint128 private constant BID_POST = 7 ether;
    uint256 public constant ORDER_COUNT = 3;
    Order[ORDER_COUNT] private orders;
    uint256 private clock;
    bytes32[] private markets;
    mapping(bytes32 => uint256) public executed;
    mapping(bytes32 => uint32) public tenor;
    mapping(bytes32 => mapping(address => uint256)) public debt;
    mapping(bytes32 => mapping(address => uint256)) public credit;
    mapping(bytes32 => mapping(address => uint256)) public collateral;
    mapping(address => uint256) public loanBalance;
    mapping(address => uint256) public wrappedBalance;
    uint256 public bluePaid;
    uint256 public collateralPosted;

    constructor(TermProduct term, address a, address b, address c, uint64 now_, bytes32 blueMarket) {
        product = term;
        lender = a;
        borrower = b;
        third = c;
        clock = now_;
        for (uint256 i; i < ORDER_COUNT; ++i) {
            TermProduct.Quote memory quote = _quote(i != 1);
            quote.expiry = now_ + 225;
            quote.maxAssets = 40_000e6;
            if (!quote.buy) {
                quote.tenor = 30 days;
                quote.expiry = now_ + 300;
                quote.collateralPerUnitWad += 1;
                quote.maxCollateral = 15 ether;
            }
            if (i == 2) {
                quote.start = now_ + 75;
                quote.expiry = now_ + 375;
                quote.blueMarketId = blueMarket;
                quote.tick = 4400;
                _supplyBlue(quote, 55_000e6);
            }
            bytes32 digest = product.quoteDigest(quote);
            orders[i] = Order(quote, _signature(quote), digest, product.quoteGroup(digest), 0, 0, false);
        }
        address[3] memory users = [a, b, c];
        for (uint256 i; i < users.length; ++i) {
            loanBalance[users[i]] = IERC20(USDC).balanceOf(users[i]);
            wrappedBalance[users[i]] = IERC20(WETH).balanceOf(users[i]);
        }
    }

    function order(uint256 index) external view returns (Order memory) {
        return orders[index];
    }

    function ids() external view returns (bytes32[] memory) {
        return markets;
    }

    function progress(uint8 action, uint8 elapsed, uint128 proposedUnits, bool useThird, uint8 source) external {
        Order storage state = orders[source % ORDER_COUNT];
        TermProduct.Quote memory quote = state.quote;
        bool sell = !quote.buy;
        // The fixed timestamps allow archive state reads to be reused across randomized executions.
        if (clock <= orders[ORDER_COUNT - 1].quote.expiry && elapsed % 4 == 0) clock += 75;
        vm.warp(clock);
        if (action % 13 == 0) {
            vm.prank(quote.maker);
            MIDNIGHT.setConsumed(state.group, type(uint128).max, quote.maker);
            state.cancelled = true;
            return;
        }
        uint128 units = 1_000e6 + (proposedUnits % 4_000e6);
        uint256 productPrice = uint256(units) * TickLib.tickToPrice(quote.tick);
        uint256 assets = sell ? (productPrice + 1e18 - 1) / 1e18 : productPrice / 1e18;
        uint256 posted = sell ? (uint256(units) * quote.collateralPerUnitWad + 1e18 - 1) / 1e18 : BID_POST;
        address taker = useThird ? third : (sell ? lender : borrower);
        TermProduct.FillRequest memory request = _req(!sell, units, sell ? 0 : BID_POST);
        bytes4 reason;
        if (clock < quote.start || clock > quote.expiry) {
            reason = TermProduct.OutsideWindow.selector;
        } else if (action % 7 == 0) {
            request.assetLimit = sell ? 1 : units;
            reason = TermProduct.PriceBound.selector;
        } else if (state.cancelled) {
            reason = TermProduct.QuoteCancelled.selector;
        } else if (state.consumed + assets > quote.maxAssets) {
            reason = TermProduct.BudgetExceeded.selector;
        } else if (sell && state.posted + posted > quote.maxCollateral) {
            reason = TermProduct.CollateralBudgetExceeded.selector;
        }

        if (reason != bytes4(0)) {
            vm.expectRevert(reason);
            vm.prank(taker);
            product.fill(quote, state.signature, request);
            return;
        }

        vm.prank(taker);
        (bytes32 id, uint256 paid, uint256 received) = product.fill(quote, state.signature, request);
        require(paid == assets && received == assets, "native settlement drift");
        state.consumed += assets;
        if (sell) state.posted += posted;
        if (executed[id] == 0) {
            executed[id] = clock;
            tenor[id] = quote.tenor;
            markets.push(id);
        }
        address seller = sell ? quote.maker : taker;
        address buyer = sell ? taker : quote.maker;
        debt[id][seller] += units;
        credit[id][buyer] += units;
        collateral[id][seller] += posted;
        collateralPosted += posted;
        if (quote.blueMarketId == bytes32(0)) loanBalance[buyer] -= paid;
        else bluePaid += paid;
        loanBalance[seller] += received;
        wrappedBalance[seller] -= posted;
    }
}

contract SequenceForkInvariantTest is ForkBase {
    RollingHandler private handler;
    address private blueCallback;
    uint256 private blueBalanceBefore;
    uint256 private coreLoanBefore;
    uint256 private coreWrappedBefore;

    function setUp() public override {
        super.setUp();
        handler = new RollingHandler(product, lender, borrower, third, START, BLUE_MARKET);
        TermProduct.Quote memory blueBid = handler.order(2).quote;
        blueCallback = product.blueFactory().callbackOf(lender, blueBid.salt);
        blueBalanceBefore = USD.balanceOf(address(product.blue()));
        coreLoanBefore = USD.balanceOf(address(MIDNIGHT));
        coreWrappedBefore = WRAPPED.balanceOf(address(MIDNIGHT));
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

    function invariant_SharedBudgetNoCustodyExactMaturityAndMarketIsolation() public view {
        for (uint256 i; i < handler.ORDER_COUNT(); ++i) {
            RollingHandler.Order memory state = handler.order(i);
            _eq(MIDNIGHT.consumed(state.quote.maker, state.group), state.cancelled ? type(uint128).max : state.consumed);
            _eq(product.collateralPosted(state.digest), state.posted);
            require(state.consumed <= state.quote.maxAssets && state.posted <= state.quote.maxCollateral);
        }
        _eq(USD.balanceOf(address(product)), 0);
        _eq(WRAPPED.balanceOf(address(product)), 0);
        _eq(WRAPPED.allowance(address(product), address(MIDNIGHT)), 0);
        _eq(USD.allowance(address(product), address(MIDNIGHT)), 0);
        _eq(USD.balanceOf(address(product.blue())), blueBalanceBefore - handler.bluePaid());
        _eq(USD.balanceOf(blueCallback), 0);
        _eq(USD.balanceOf(address(MIDNIGHT)), coreLoanBefore);
        _eq(WRAPPED.balanceOf(address(MIDNIGHT)), coreWrappedBefore + handler.collateralPosted());
        bytes32[] memory markets = handler.ids();
        address[3] memory users = [lender, borrower, third];
        for (uint256 i; i < users.length; ++i) {
            _eq(USD.balanceOf(users[i]), handler.loanBalance(users[i]));
            _eq(WRAPPED.balanceOf(users[i]), handler.wrappedBalance(users[i]));
        }
        for (uint256 i; i < markets.length; ++i) {
            bytes32 id = markets[i];
            Market memory expected = _rolling();
            expected.maturity = handler.executed(id) + handler.tenor(id);
            _eq(keccak256(abi.encode(MIDNIGHT.toMarket(id))), keccak256(abi.encode(expected)));
            for (uint256 j; j < users.length; ++j) {
                address user = users[j];
                _eq(MIDNIGHT.debt(id, user), handler.debt(id, user));
                _eq(MIDNIGHT.collateral(id, user, 0), handler.collateral(id, user));
                _eq(MIDNIGHT.credit(id, user), handler.credit(id, user));
            }
        }
    }
}

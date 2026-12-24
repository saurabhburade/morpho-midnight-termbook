// SPDX-License-Identifier: GPL-2.0-or-later
pragma solidity 0.8.34;

import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {TermProduct} from "../src/TermProduct.sol";
import {IMidnight, Market, Offer} from "midnight/interfaces/IMidnight.sol";
import {IRatifier} from "midnight/interfaces/IRatifier.sol";
import {IdLib} from "midnight/libraries/IdLib.sol";
import {TickLib} from "midnight/libraries/TickLib.sol";
import {CALLBACK_SUCCESS} from "midnight/libraries/ConstantsLib.sol";
import {TestBase} from "./TestBase.sol";

contract EscrowToken {
    mapping(address => uint256) public balanceOf;
    mapping(address => mapping(address => uint256)) public allowance;
    bool public failTransfer;
    address public reentry;
    bytes public reentryData;

    function mint(address to, uint256 assets) external {
        balanceOf[to] += assets;
    }

    function setFailTransfer(bool fail) external {
        failTransfer = fail;
    }

    function setReentry(address target, bytes memory data) external {
        reentry = target;
        reentryData = data;
    }

    function approve(address spender, uint256 assets) external returns (bool) {
        allowance[msg.sender][spender] = assets;
        return true;
    }

    function transfer(address to, uint256 assets) external returns (bool) {
        require(!failTransfer, "transfer failed");
        _transfer(msg.sender, to, assets);
        return true;
    }

    function transferFrom(address from, address to, uint256 assets) external returns (bool) {
        allowance[from][msg.sender] -= assets;
        _transfer(from, to, assets);
        return true;
    }

    function _transfer(address from, address to, uint256 assets) private {
        if (reentry != address(0)) {
            (bool success, bytes memory result) = reentry.call(reentryData);
            if (!success) assembly ("memory-safe") { revert(add(result, 32), mload(result)) }
        }
        balanceOf[from] -= assets;
        balanceOf[to] += assets;
    }
}

// Small settlement core for deterministic custody/rollback tests. Fork tests
// separately exercise the same paths against the actual Midnight deployment.
contract EscrowCore {
    Market private template;
    mapping(address => mapping(bytes32 => uint128)) public consumed;
    mapping(bytes32 => mapping(address => uint128)) public credit;
    mapping(bytes32 => mapping(address => uint128)) public debt;
    mapping(bytes32 => mapping(address => mapping(uint256 => uint128))) public collateral;
    bool public authorized = true;
    bool public failTake;

    constructor(Market memory market) {
        market.midnight = address(this);
        template = market;
    }

    function toMarket(bytes32) external view returns (Market memory) {
        return template;
    }

    function touchMarket(Market memory market) external pure returns (bytes32) {
        return IdLib.toId(market);
    }

    function isAuthorized(address, address) external view returns (bool) {
        return authorized;
    }

    function setAuthorized(bool value) external {
        authorized = value;
    }

    function setFailTake(bool value) external {
        failTake = value;
    }

    function tickSpacing(bytes32) external pure returns (uint8) {
        return 4;
    }

    function continuousFee(bytes32) external pure returns (uint32) {
        return 0;
    }

    function settlementFee(bytes32, uint256) external pure returns (uint256) {
        return 0;
    }

    function setConsumed(bytes32 group, uint128 value, address maker) external {
        require(msg.sender == maker || authorized, "unauthorized");
        require(value >= consumed[maker][group], "decreased");
        consumed[maker][group] = value;
    }

    function supplyCollateral(Market memory market, uint256 index, uint256 assets, address maker) external {
        require(IERC20(market.collateralParams[index].token).transferFrom(msg.sender, address(this), assets));
        // forge-lint: disable-next-line(unsafe-typecast)
        collateral[IdLib.toId(market)][maker][index] += uint128(assets);
    }

    function take(Offer memory offer, bytes memory data, uint256 units, address taker, address, address, bytes memory)
        external
        returns (uint256 buyerAssets, uint256 sellerAssets)
    {
        require(!failTake, "settlement failed");
        require(IRatifier(offer.ratifier).isRatified(offer, data, taker) == CALLBACK_SUCCESS);
        uint256 scaled = units * TickLib.tickToPrice(offer.tick);
        buyerAssets = offer.buy ? scaled / 1e18 : (scaled + 1e18 - 1) / 1e18;
        sellerAssets = buyerAssets;
        address buyer = offer.buy ? offer.maker : taker;
        address seller = offer.buy ? taker : offer.maker;
        require(IERC20(offer.market.loanToken).transferFrom(offer.buy ? buyer : msg.sender, seller, sellerAssets));
        // Test quantities are bounded below uint128; mirror core position accounting.
        // forge-lint: disable-next-line(unsafe-typecast)
        consumed[offer.maker][offer.group] += uint128(buyerAssets);
        bytes32 id = IdLib.toId(offer.market);
        // forge-lint: disable-next-line(unsafe-typecast)
        credit[id][buyer] += uint128(units);
        // forge-lint: disable-next-line(unsafe-typecast)
        debt[id][seller] += uint128(units);
    }
}

contract CollateralLockTest is TestBase {
    EscrowToken private token;
    EscrowToken private loan;
    EscrowCore private core;

    function setUp() public {
        vm.chainId(1);
        vm.warp(TIME);
        _actors();
        token = new EscrowToken();
        loan = new EscrowToken();
        Market memory market = _canonical();
        market.loanToken = address(loan);
        market.collateralParams[0].token = address(loan);
        market.collateralParams[1].token = address(token);
        core = new EscrowCore(market);
        _mockBlue(address(core), address(loan), address(token));
        product = new TermProduct(IMidnight(address(core)), _tenors(), ETH_BLUE_FACTORY);
        token.mint(borrower, 400 ether);
        loan.mint(lender, 1_000_000e6);
        loan.mint(third, 1_000_000e6);
        vm.prank(borrower);
        token.approve(address(product), type(uint256).max);
        vm.startPrank(lender);
        loan.approve(address(product), type(uint256).max);
        loan.approve(address(core), type(uint256).max);
        vm.stopPrank();
        vm.prank(third);
        loan.approve(address(product), type(uint256).max);
    }

    function testTwoPairsSameProductEscrowBidAskAndIsolation() public {
        TermProduct.Quote memory first = _ask();
        vm.prank(borrower);
        product.lockQuoteCollateral(first);
        _fill(first, lender, 1000e6, 0);
        EscrowToken altLoan = new EscrowToken();
        EscrowToken altCollateral = new EscrowToken();
        _mockBlue(address(core), address(altLoan), address(altCollateral));
        TermProduct.Quote memory ask = _quote(false);
        ask.lockCollateral = true;
        altCollateral.mint(borrower, 200 ether);
        altLoan.mint(lender, 10000e6);
        vm.startPrank(lender);
        altLoan.approve(address(product), type(uint256).max);
        altLoan.approve(address(core), type(uint256).max);
        vm.stopPrank();
        vm.startPrank(borrower);
        altCollateral.approve(address(product), type(uint256).max);
        product.lockQuoteCollateral(ask);
        vm.stopPrank();
        (bytes32 nativeId,,) = _fill(ask, lender, 1000e6, 0);
        TermProduct.Quote memory bid = _quote(true);
        _fill(bid, borrower, 1000e6, 1 ether);
        _eq(core.debt(nativeId, borrower), 2000e6);
        _eq(altCollateral.balanceOf(address(product)), 100 ether - 1 ether);
        _eq(token.balanceOf(address(product)), 100 ether - 1 ether);
        bytes memory bs = _signature(bid);
        bytes memory sig = _signature(first);
        vm.expectRevert(TermProduct.InvalidFill.selector);
        product.matchQuotes(bid, bs, first, sig, 100e6);
        vm.prank(borrower);
        product.withdrawQuoteCollateral(ask, true);
        _eq(altCollateral.balanceOf(address(product)), 0);
        _eq(token.balanceOf(address(product)), 99 ether);
    }

    function testUnseenThirdPairNeedsNoNativeTemplateOrRegistration() public {
        address xyz = address(new EscrowToken());
        _mockBlue(address(core), address(loan), xyz);
        bytes32 xyzId = tradingId;
        vm.mockCallRevert(address(core), abi.encodeWithSignature("toMarket(bytes32)"), hex"dead");
        Market memory m = product.marketAt(xyzId, 30 days, TIME);
        require(m.loanToken == address(loan) && m.collateralParams.length == 1 && m.collateralParams[0].token == xyz);
        _eq(m.maturity, TIME + 30 days);
        _eq(m.rcfThreshold, 0);
        _eq(m.collateralParams[0].liquidationCursor, 0.3e18);
        vm.mockCall(address(core), abi.encodeCall(IMidnight.isLiquidationCursorEnabled, (0.3e18)), abi.encode(false));
        vm.expectRevert(TermProduct.InvalidMarket.selector);
        product.marketAt(xyzId, 30 days, TIME);
    }

    function _ask() private view returns (TermProduct.Quote memory q) {
        q = _quote(false);
        q.lockCollateral = true;
    }

    function _lock(TermProduct.Quote memory q) private returns (bytes32 digest) {
        vm.prank(q.maker);
        product.lockQuoteCollateral(q);
        digest = product.quoteDigest(q);
    }

    function _detachWallet() private {
        uint256 balance = token.balanceOf(borrower);
        vm.startPrank(borrower);
        token.approve(address(product), 0);
        token.transfer(third, balance);
        vm.stopPrank();
    }

    function testDepositIsQuoteSpecificAndIdempotent() public {
        TermProduct.Quote memory q = _ask();
        bytes32 digest = _lock(q);
        _eq(product.collateralEscrow(digest), 100 ether);
        _eq(token.balanceOf(address(product)), 100 ether);
        _eq(token.balanceOf(borrower), 300 ether);
        _lock(q);
        _eq(token.balanceOf(borrower), 300 ether);
        vm.expectRevert(TermProduct.QuoteStillOpen.selector);
        vm.prank(borrower);
        product.withdrawQuoteCollateral(q, false);
    }

    function testLockedQuoteCannotUseWalletCollateralBeforeDeposit() public {
        TermProduct.Quote memory q = _ask();
        bytes memory signature = _signature(q);
        vm.expectRevert(TermProduct.InsufficientEscrow.selector);
        vm.prank(lender);
        product.fill(q, signature, _req(false, 10e6, 0));
        _eq(product.collateralPosted(product.quoteDigest(q)), 0);
    }

    function testPartialManualFillUsesEscrowAfterWalletApprovalRevocation() public {
        TermProduct.Quote memory q = _ask();
        bytes32 digest = _lock(q);
        _detachWallet();
        (bytes32 id,,) = _fill(q, lender, 10e6, 0);
        _eq(product.collateralEscrow(digest), 100 ether - 1e16);
        _eq(product.collateralPosted(digest), 1e16);
        _eq(core.collateral(id, borrower, 0), 1e16);
        _eq(token.balanceOf(borrower), 0);
        _eq(token.balanceOf(address(product)), product.collateralEscrow(digest));
        _fill(q, third, 5e6, 0);
        _eq(product.collateralPosted(digest), 15e15);
        _eq(product.collateralEscrow(digest), 100 ether - 15e15);
    }

    function testAutomaticMatchingUsesTheSameEscrow() public {
        TermProduct.Quote memory ask = _ask();
        bytes32 digest = _lock(ask);
        _detachWallet();
        TermProduct.Quote memory bid = _quote(true);
        bytes memory bs = _signature(bid);
        bytes memory asig = _signature(ask);
        product.matchQuotes(bid, bs, ask, asig, 25e6);
        _eq(product.collateralPosted(digest), 25e15);
        _eq(product.collateralEscrow(digest), 100 ether - 25e15);
    }

    function testCancellationRefundsOnlyUnusedEscrowAndPreventsFurtherFills() public {
        TermProduct.Quote memory q = _ask();
        bytes32 digest = _lock(q);
        _fill(q, lender, 10e6, 0);
        vm.prank(borrower);
        product.withdrawQuoteCollateral(q, true);
        _eq(core.consumed(borrower, _group(q)), type(uint128).max);
        _eq(product.collateralEscrow(digest), 0);
        _eq(token.balanceOf(borrower), 400 ether - 1e16);
        bytes memory signature = _signature(q);
        vm.expectRevert(TermProduct.QuoteCancelled.selector);
        vm.prank(lender);
        product.fill(q, signature, _req(false, 1e6, 0));
        vm.prank(borrower);
        _eq(product.withdrawQuoteCollateral(q, false), 0);
    }

    function testNativeCancellationAllowsRefundWithoutProductAuthorization() public {
        TermProduct.Quote memory q = _ask();
        bytes32 digest = _lock(q);
        core.setAuthorized(false);
        vm.expectRevert();
        vm.prank(borrower);
        product.withdrawQuoteCollateral(q, true);
        _eq(product.collateralEscrow(digest), 100 ether);
        bytes32 group = _group(q);
        vm.prank(borrower);
        core.setConsumed(group, type(uint128).max, borrower);
        vm.prank(borrower);
        product.withdrawQuoteCollateral(q, false);
        _eq(product.collateralEscrow(digest), 0);
        _eq(token.balanceOf(borrower), 400 ether);
    }

    function testExpiryRefundHasAnExclusiveBoundaryAndCannotRefill() public {
        TermProduct.Quote memory q = _ask();
        bytes32 digest = _lock(q);
        vm.warp(q.expiry);
        vm.expectRevert(TermProduct.QuoteStillOpen.selector);
        vm.prank(borrower);
        product.withdrawQuoteCollateral(q, false);
        vm.warp(uint256(q.expiry) + 1);
        vm.prank(borrower);
        product.withdrawQuoteCollateral(q, false);
        _eq(product.collateralEscrow(digest), 0);
        vm.expectRevert(TermProduct.OutsideWindow.selector);
        vm.prank(borrower);
        product.lockQuoteCollateral(q);
    }

    function testExhaustedLoanBudgetReleasesExcessCollateral() public {
        TermProduct.Quote memory q = _ask();
        q.maxAssets = 1;
        bytes32 digest = _lock(q);
        _fill(q, lender, 1, 0);
        vm.prank(borrower);
        product.withdrawQuoteCollateral(q, false);
        _eq(product.collateralEscrow(digest), 0);
        _eq(token.balanceOf(borrower), 400 ether - 1e9);
    }

    function testOtherQuotesCannotSpendOrRefundAnEscrow() public {
        TermProduct.Quote memory first = _ask();
        bytes32 digest = _lock(first);
        TermProduct.Quote memory second = abi.decode(abi.encode(first), (TermProduct.Quote));
        second.salt = bytes32(uint256(2));
        bytes32 next = _lock(second);
        vm.prank(borrower);
        product.withdrawQuoteCollateral(first, true);
        _eq(product.collateralEscrow(digest), 0);
        _eq(product.collateralEscrow(next), 100 ether);
        _eq(token.balanceOf(address(product)), 100 ether);
        _detachWallet();
        _fill(second, lender, 1e6, 0);
        _eq(product.collateralEscrow(next), 100 ether - 1e15);
    }

    function testSettlementFailureRestoresEscrowAndPostedAccounting() public {
        TermProduct.Quote memory q = _ask();
        bytes32 digest = _lock(q);
        core.setFailTake(true);
        bytes memory signature = _signature(q);
        vm.expectRevert();
        vm.prank(lender);
        product.fill(q, signature, _req(false, 10e6, 0));
        _eq(product.collateralEscrow(digest), 100 ether);
        _eq(product.collateralPosted(digest), 0);
        _eq(token.balanceOf(address(product)), 100 ether);
        _eq(token.balanceOf(address(core)), 0);
    }

    function testRefundFailureRollsBackNativeCancellationAndEscrow() public {
        TermProduct.Quote memory q = _ask();
        bytes32 digest = _lock(q);
        token.setFailTransfer(true);
        vm.expectRevert();
        vm.prank(borrower);
        product.withdrawQuoteCollateral(q, true);
        _eq(product.collateralEscrow(digest), 100 ether);
        _eq(core.consumed(borrower, _group(q)), 0);
    }

    function testOnlyMakerCanDepositOrWithdrawAndSignatureBindsLockMode() public {
        TermProduct.Quote memory q = _ask();
        bytes memory signature = _signature(q);
        vm.expectRevert(TermProduct.InvalidCollateralLock.selector);
        vm.prank(third);
        product.lockQuoteCollateral(q);
        q.lockCollateral = false;
        vm.expectRevert(TermProduct.InvalidSignature.selector);
        product.validateQuote(q, signature);
        q.lockCollateral = true;
        _lock(q);
        vm.expectRevert(TermProduct.InvalidCollateralLock.selector);
        vm.prank(third);
        product.withdrawQuoteCollateral(q, true);
        vm.expectRevert(TermProduct.InvalidCollateralLock.selector);
        vm.prank(third);
        product.withdrawQuoteCollateral(q, false);
    }

    function testFundingCannotReenterEscrow() public {
        TermProduct.Quote memory q = _ask();
        token.setReentry(address(product), abi.encodeCall(product.lockQuoteCollateral, (q)));
        vm.expectRevert(TermProduct.ReentrancyGuardReentrantCall.selector);
        vm.prank(borrower);
        product.lockQuoteCollateral(q);
        _eq(product.collateralEscrow(product.quoteDigest(q)), 0);
    }

    function testFutureQuotesCanLockButBidsAndWalletQuotesCannot() public {
        TermProduct.Quote memory q = _ask();
        q.start += 1 hours;
        _lock(q);
        q.buy = true;
        q.maker = lender;
        q.collateralPerUnitWad = 0;
        q.maxCollateral = 0;
        bytes memory signature = _signature(q);
        vm.expectRevert(TermProduct.InvalidCollateralLock.selector);
        product.validateQuote(q, signature);
        q = _ask();
        q.lockCollateral = false;
        signature = _signature(q);
        vm.expectRevert(TermProduct.InvalidCollateralLock.selector);
        vm.prank(borrower);
        product.lockQuoteCollateral(q);
    }

    function testFuzz_PartialFillAccountingConservesEscrow(uint64 seed) public {
        TermProduct.Quote memory q = _ask();
        q.collateralPerUnitWad += seed;
        bytes32 digest = _lock(q);
        _detachWallet();
        uint256 posted;
        for (uint256 i; i < 5; ++i) {
            uint128 units = uint128(1 + (uint256(seed) >> (i * 8)) % 1_000_000);
            uint256 amount = (uint256(units) * q.collateralPerUnitWad + 1e18 - 1) / 1e18;
            posted += amount;
            _fill(q, lender, units, 0);
            _eq(product.collateralPosted(digest), posted);
            _eq(product.collateralEscrow(digest) + posted, q.maxCollateral);
            _eq(token.balanceOf(address(product)), product.collateralEscrow(digest));
        }
        vm.prank(borrower);
        product.withdrawQuoteCollateral(q, true);
        _eq(token.balanceOf(borrower) + posted, q.maxCollateral);
        _eq(product.collateralEscrow(digest), 0);
    }

    function testDepositFailureDoesNotRecordEscrow() public {
        TermProduct.Quote memory q = _ask();
        vm.prank(borrower);
        token.approve(address(product), 0);
        vm.expectRevert();
        vm.prank(borrower);
        product.lockQuoteCollateral(q);
        _eq(product.collateralEscrow(product.quoteDigest(q)), 0);
        _eq(token.balanceOf(address(product)), 0);
    }

    function testRefundReentryRevertsCancellationAndKeepsEscrow() public {
        TermProduct.Quote memory q = _ask();
        bytes32 digest = _lock(q);
        token.setReentry(address(product), abi.encodeCall(product.withdrawQuoteCollateral, (q, false)));
        vm.expectRevert(TermProduct.ReentrancyGuardReentrantCall.selector);
        vm.prank(borrower);
        product.withdrawQuoteCollateral(q, true);
        _eq(product.collateralEscrow(digest), q.maxCollateral);
        _eq(core.consumed(borrower, _group(q)), 0);
    }
}

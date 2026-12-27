// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import "./TestBase.sol";

contract PositionsTest is TestBase {
    // --- Opening ---

    function test_OpensAtTheSignedPriceAndSetsAsideTheLargestWin() public {
        uint256 id = open(ALICE_KEY, true, 100 * USD, 1000);
        IAlvionVault.Position memory p = position(id);
        assertEq(p.entryPrice, BTC_PRICE, "no spread");
        assertEq(p.sizeUsd, 100_000 * USD, "100 at 1000x");
        assertEq(p.marginUsdc, 100 * USD, "no fee to open");
        assertEq(p.leverage, 1000, "leverage");
        assertEq(usdc.balanceOf(alice), WALLET - 100 * USD, "the stake left the wallet");
        assertEq(vault.totalReservedUsdc(), 900 * USD, "ten times the stake, less the 10% fee");
        assertFullyAccounted();
    }

    // --- Closing ---

    function test_AWinPaysTheStakeAndNinetyPercentOfTheProfit() public {
        uint256 id = open(ALICE_KEY, true, 100 * USD, 1000);
        setPrice("BTC", 45_022_500_000); // +0.05%: 50 of profit at 1000x
        assertEq(close(ALICE_KEY, id), int256(45 * USD), "50 less the 10% fee");
        assertEq(usdc.balanceOf(alice), WALLET + 45 * USD, "the stake back, plus the win");
        assertEq(vault.totalVaultLiquidityUsdc(), VAULT_SEED - 45 * USD, "the vault paid the win");
        assertEq(vault.totalReservedUsdc(), 0, "nothing set aside any more");
        assertEq(netPayout("BTC"), int256(45 * USD), "the market counts the win");
        assertFullyAccounted();
    }

    function test_ALossCostsWhatThePriceMovedAndNoFee() public {
        uint256 id = open(ALICE_KEY, true, 100 * USD, 1000);
        setPrice("BTC", 44_977_500_000); // -0.05%
        assertEq(close(ALICE_KEY, id), -int256(50 * USD), "loss");
        assertEq(usdc.balanceOf(alice), WALLET - 50 * USD, "half the stake came back");
        assertEq(vault.totalVaultLiquidityUsdc(), VAULT_SEED + 50 * USD, "the vault keeps the loss");
        assertFullyAccounted();
    }

    function test_ShortsWinWhenThePriceFalls() public {
        uint256 id = open(BOB_KEY, false, 10 * USD, 500);
        setPrice("BTC", 44_910 * USD); // -0.2%: 10 of profit on 5,000
        assertEq(close(BOB_KEY, id), int256(9 * USD), "10 less the fee");
    }

    function test_AWinIsCappedAtTenTimesTheStake() public {
        uint256 id = open(ALICE_KEY, true, 100 * USD, 1000);
        setPrice("BTC", 45_900 * USD); // +2%: 2,000 of profit before the cap
        assertEq(close(ALICE_KEY, id), int256(900 * USD), "1,000 less the fee");
        assertEq(usdc.balanceOf(alice), WALLET + 900 * USD, "ten times the stake came back");
        assertFullyAccounted();
    }

    function test_TraderNeverLosesMoreThanTheStake() public {
        uint256 id = open(ALICE_KEY, true, 100 * USD, 1000);
        setPrice("BTC", 30_000 * USD); // -33% at 1000x
        assertEq(close(ALICE_KEY, id), -int256(100 * USD), "the stake and not more");
        assertEq(usdc.balanceOf(alice), WALLET - 100 * USD, "nothing else taken");
        assertFullyAccounted();
    }

    // --- Trades that end on their own ---

    function test_AnyoneCanPayOutATradeThatWonTheMost() public {
        uint256 id = open(ALICE_KEY, true, 100 * USD, 1000);
        setPrice("BTC", 45_449_900_000); // Just below +1%
        bytes memory signedReport = report("BTC");
        vm.expectRevert(IAlvionVault.MaxProfitNotReached.selector);
        vault.takeMaxProfit(id, signedReport);

        setPrice("BTC", 45_450 * USD); // +1%: 1,000 of profit
        signedReport = report("BTC");
        vm.prank(bob);
        assertEq(vault.takeMaxProfit(id, signedReport), int256(900 * USD), "the largest win");
        assertEq(usdc.balanceOf(alice), WALLET + 900 * USD, "paid to the trader");
        assertEq(usdc.balanceOf(bob), WALLET, "the caller gets nothing");
        assertFullyAccounted();
    }

    function test_ATradeEndsOnceItHasLostNinetyPercent() public {
        uint256 id = open(ALICE_KEY, true, 100 * USD, 1000);
        setPrice("BTC", 44_959_600_000); // -0.0898%: 89.78 lost, 10.22 left
        bytes memory signedReport = report("BTC");
        vm.expectRevert(IAlvionVault.PositionHealthy.selector);
        vault.liquidatePosition(id, signedReport);

        setPrice("BTC", 44_959_500_000); // -0.09%: 90 lost, 10 left
        signedReport = report("BTC");
        vm.prank(bob);
        vault.liquidatePosition(id, signedReport);
        assertEq(usdc.balanceOf(bob), WALLET + 10 * USD, "the caller keeps what was left");
        assertEq(usdc.balanceOf(alice), WALLET - 100 * USD, "the trader loses the stake");
        assertEq(vault.totalVaultLiquidityUsdc(), VAULT_SEED + 90 * USD, "the vault keeps the loss");
        assertEq(netPayout("BTC"), -int256(100 * USD), "the market counts the whole stake as lost");
        assertFullyAccounted();
    }

    function test_AJumpPastTheStakeLeavesNothingForTheCaller() public {
        uint256 id = open(ALICE_KEY, false, 100 * USD, 1000);
        setPrice("BTC", 46_000 * USD); // +2.2% against a short
        bytes memory signedReport = report("BTC");
        vm.prank(bob);
        vault.liquidatePosition(id, signedReport);
        assertEq(usdc.balanceOf(bob), WALLET, "nothing was left");
        assertEq(vault.totalVaultLiquidityUsdc(), VAULT_SEED + 100 * USD, "the vault keeps the whole stake");
        assertFullyAccounted();
    }

    // --- Limits ---

    function test_RejectsLeverageAndStakesOutsideTheLimits() public {
        expectOpenToFail("BTC", 1 * USD, 0, IAlvionVault.InvalidLeverage.selector);
        expectOpenToFail("BTC", 1 * USD, 1001, IAlvionVault.InvalidLeverage.selector);
        expectOpenToFail("BTC", 999_999, 10, IAlvionVault.InvalidMargin.selector); // Less than 1 USDC
        expectOpenToFail("BTC", MAX_BET + 1, 10, IAlvionVault.InvalidMargin.selector);
        open(ALICE_KEY, true, MAX_BET, 1000); // Both at their limits
        open(ALICE_KEY, true, 1 * USD, 1);
    }

    function test_RejectsUnknownAndPausedMarkets() public {
        expectOpenToFail("DOGE", 10 * USD, 10, IAlvionVault.UnknownMarket.selector);
        vault.configureMarket("BTC", BTC_FEED, 1000, MAX_BET, MAX_NET_PAYOUT, false);
        expectOpenToFail("BTC", 10 * USD, 10, IAlvionVault.MarketInactive.selector);
    }

    function test_AFailedStakePaymentOpensNothing() public {
        vm.prank(alice);
        usdc.approve(address(vault), 0);
        AlvionPerpVault.Order memory order = makeOrder(alice, true, 10 * USD, 10);
        bytes memory signature = signOrder(ALICE_KEY, order);
        vm.prank(engine);
        vm.expectRevert();
        vault.openPosition(order, signature);
        assertEq(vault.nextPositionId(), 1, "no position");
        assertEq(vault.totalReservedUsdc(), 0, "nothing set aside");
        assertTrue(!vault.usedOrders(vault.hashOrder(order)), "the order can still be used");
    }

    function expectOpenToFail(string memory market, uint256 marginUsdc, uint256 leverage, bytes4 error_) internal {
        AlvionPerpVault.Order memory order = makeOrder(alice, true, marginUsdc, leverage);
        order.market = market;
        bytes memory signature = signOrder(ALICE_KEY, order);
        vm.prank(engine);
        vm.expectRevert(error_);
        vault.openPosition(order, signature);
    }
}

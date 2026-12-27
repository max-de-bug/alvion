// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import "./TestBase.sol";

contract MarketsTest is TestBase {
    function test_AMarketNeedsAStreamWhoseReportsItCanRead() public {
        bytes32 otherSchema = 0x000b9d9e45394f473ab1f050a1b963e6b05351e52d71e507509ada0c95ed75b8;
        vm.expectRevert(IAlvionVault.UnsupportedFeed.selector);
        vault.configureMarket("SOL", otherSchema, 10, MAX_BET, MAX_NET_PAYOUT, true);
        vm.expectRevert(IAlvionVault.UnsupportedFeed.selector);
        vault.configureMarket("SOL", 0, 10, MAX_BET, MAX_NET_PAYOUT, true);
    }

    function test_AMarketKeepsItsStreamButItsLimitsCanChange() public {
        vm.expectRevert(IAlvionVault.PriceFeedFixed.selector);
        vault.configureMarket("BTC", ETH_FEED, 1000, MAX_BET, MAX_NET_PAYOUT, true);

        vault.configureMarket("BTC", BTC_FEED, 50, 10 * USD, 1_000 * USD, false);
        (bool isActive, bytes32 feedId, uint256 maxLeverage, uint256 maxMargin, uint256 maxNet,,,) =
            vault.markets("BTC");
        assertTrue(!isActive, "paused");
        assertTrue(feedId == BTC_FEED, "stream");
        assertEq(maxLeverage, 50, "leverage");
        assertEq(maxMargin, 10 * USD, "largest stake");
        assertEq(maxNet, 1_000 * USD, "payout limit");
    }

    function test_LimitsMustMakeSense() public {
        vm.expectRevert(IAlvionVault.InvalidLeverage.selector);
        vault.configureMarket("BTC", BTC_FEED, 0, MAX_BET, MAX_NET_PAYOUT, true);
        vm.expectRevert(IAlvionVault.InvalidLeverage.selector);
        vault.configureMarket("BTC", BTC_FEED, 1001, MAX_BET, MAX_NET_PAYOUT, true);
        vm.expectRevert(IAlvionVault.InvalidLimit.selector);
        vault.configureMarket("BTC", BTC_FEED, 1000, 999_999, MAX_NET_PAYOUT, true);
        vm.expectRevert(IAlvionVault.InvalidLimit.selector);
        vault.configureMarket("BTC", BTC_FEED, 1000, uint256(type(uint128).max) + 1, MAX_NET_PAYOUT, true);
        vm.expectRevert(IAlvionVault.InvalidLimit.selector);
        vault.configureMarket("BTC", BTC_FEED, 1000, MAX_BET, uint256(type(uint128).max) + 1, true);
    }

    function test_TradesCanCloseAfterTheirMarketIsPaused() public {
        uint256 id = open(ALICE_KEY, true, 10 * USD, 10);
        vault.configureMarket("BTC", BTC_FEED, 1000, MAX_BET, MAX_NET_PAYOUT, false);
        close(ALICE_KEY, id);
    }

    function test_AMarketStopsOnceTradersHaveWonTooMuch() public {
        vault.configureMarket("BTC", BTC_FEED, 1000, MAX_BET, 1_000 * USD, true);
        uint256 first = open(ALICE_KEY, true, 100 * USD, 1000);
        uint256 second = open(BOB_KEY, true, 100 * USD, 1000);
        setPrice("BTC", 45_450 * USD); // +1%: both won the most they can
        vault.takeMaxProfit(first, report("BTC"));
        vault.takeMaxProfit(second, report("BTC"));
        assertEq(netPayout("BTC"), int256(1_800 * USD), "traders won 1,800 here");

        AlvionPerpVault.Order memory order = makeOrder(alice, true, 10 * USD, 10);
        bytes memory signature = signOrder(ALICE_KEY, order);
        vm.prank(engine);
        vm.expectRevert(IAlvionVault.PayoutLimitReached.selector);
        vault.openPosition(order, signature);

        order = makeOrder(alice, true, 10 * USD, 10); // Other markets go on
        order.market = "ETH";
        signature = signOrder(ALICE_KEY, order);
        vm.prank(engine);
        vault.openPosition(order, signature);

        vault.configureMarket("BTC", BTC_FEED, 1000, MAX_BET, 10_000 * USD, true); // The owner looked into it
        open(ALICE_KEY, true, 10 * USD, 10);
    }

    function test_OnlyTheOwnerCanChangeSettings() public {
        vm.prank(alice);
        vm.expectRevert(IAlvionVault.OnlyOwner.selector);
        vault.configureMarket("BTC", BTC_FEED, 1000, MAX_BET, MAX_NET_PAYOUT, true);
        vm.prank(alice);
        vm.expectRevert(IAlvionVault.OnlyOwner.selector);
        vault.setSequencer(alice);
        vm.prank(alice);
        vm.expectRevert(IAlvionVault.OnlyOwner.selector);
        vault.transferOwnership(alice);

        vm.expectRevert(IAlvionVault.ZeroAddress.selector);
        vault.setSequencer(address(0));
        vm.expectRevert(IAlvionVault.ZeroAddress.selector);
        vault.transferOwnership(address(0));
    }
}

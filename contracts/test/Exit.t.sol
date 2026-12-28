// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import "./TestBase.sol";

/// @dev Getting out when the engine is gone, or doesn't do what a trader signed.
contract ExitTest is TestBase {
    function test_WithoutTheEngineATraderClosesFiveMinutesAfterAsking() public {
        uint256 id = open(ALICE_KEY, true, 100 * USD, 1000);
        vm.prank(alice);
        vm.expectRevert(IAlvionVault.CloseNotRequested.selector);
        vault.forceClose(id);

        setPrice("BTC", 45_022_500_000); // +0.05%
        showPrice();
        vm.prank(alice);
        vault.requestClose(id);
        assertEq(position(id).fallbackPrice, 45_022_500_000, "she can see the price she gets");
        wait(303); // 4 seconds to the exit time and 5 minutes: one second is missing
        vm.prank(alice);
        vm.expectRevert(IAlvionVault.TooEarly.selector);
        vault.forceClose(id);

        wait(1);
        vm.prank(alice);
        assertEq(vault.forceClose(id), int256(45 * USD), "closed at the price from when she asked");
        assertEq(usdc.balanceOf(alice), WALLET + 45 * USD, "paid");
        assertFullyAccounted();
    }

    /// @dev Neither the trader nor the engine can wait for a better price once a trade is closing.
    function test_PricesAfterAskingDoNotChangeWhatForceClosePays() public {
        uint256 id = open(ALICE_KEY, true, 100 * USD, 1000);
        vm.prank(alice);
        vault.requestClose(id);
        setPrice("BTC", 45_400 * USD);
        showPrice();
        wait(303);
        vm.prank(alice);
        assertEq(vault.forceClose(id), int256(0), "the price from when she asked, not the newer one");
    }

    /// @dev With a report of her choice she could have the best price of the last minutes.
    function test_OnlyTheEngineShowsPricesAndOnlyRecentOnes() public {
        bytes memory signedReport = report("BTC");
        vm.prank(alice);
        vm.expectRevert(IAlvionVault.OnlySequencer.selector);
        vault.updatePrice("BTC", signedReport);

        wait(61);
        vm.prank(engine);
        vm.expectRevert(IAlvionVault.WrongReport.selector);
        vault.updatePrice("BTC", signedReport);
    }

    function test_ATradeThatNeverGotItsPriceGivesTheWholeStakeBack() public {
        uint256 other = open(BOB_KEY, true, 10 * USD, 10); // So that the vault knows some price
        uint256 id = place(ALICE_KEY, true, 100 * USD, 1000);
        vm.prank(alice);
        vault.requestClose(id);
        setPrice("BTC", 40_000 * USD);
        showPrice();
        wait(303);
        vm.prank(alice);
        assertEq(vault.forceClose(id), int256(0), "no win and no loss");
        assertEq(usdc.balanceOf(alice), WALLET, "the whole stake");
        close(BOB_KEY, other);
        assertFullyAccounted();
    }

    /// @dev She asked before the trade had its opening price, so the vault's newest price was from before it opened.
    function test_APriceFromBeforeTheTradeOpenedIsNeverUsed() public {
        uint256 other = open(BOB_KEY, true, 10 * USD, 10);
        uint256 id = place(ALICE_KEY, true, 100 * USD, 1000);
        vm.prank(alice);
        vault.requestClose(id);
        wait(4);
        prices["BTC"] = 44_000 * USD;
        vault.setEntryPrice(id, report("BTC")); // Then nobody settles it
        wait(300);
        vm.prank(alice);
        assertEq(vault.forceClose(id), int256(0), "not a win from 44,000 to the old 45,000");
        prices["BTC"] = BTC_PRICE;
        close(BOB_KEY, other);
        assertFullyAccounted();
    }

    function test_OnlyTheTraderCanAskOrCloseThemselves() public {
        uint256 id = open(ALICE_KEY, true, 100 * USD, 1000);
        vm.prank(bob);
        vm.expectRevert(IAlvionVault.Unauthorized.selector);
        vault.requestClose(id);

        vm.prank(alice);
        vault.requestClose(id);
        wait(304);
        vm.prank(bob);
        vm.expectRevert(IAlvionVault.Unauthorized.selector);
        vault.forceClose(id);
    }

    function test_AskingAgainDoesNotChangeTheExitTime() public {
        uint256 id = open(ALICE_KEY, true, 100 * USD, 1000);
        uint256 exitTime = now_ + 4;
        vm.prank(alice);
        vault.requestClose(id);
        wait(2);
        vm.prank(alice);
        vault.requestClose(id);
        askToClose(ALICE_KEY, id);
        assertEq(position(id).exitTime, exitTime, "the first request counts");
    }

    function testFuzz_EveryoneCanAlwaysExit(uint256 marginUsdc, uint256 leverage, uint256 exitPrice, bool isLong) public {
        leverage = 1 + leverage % 1000;
        marginUsdc = 1 * USD + marginUsdc % (MAX_BET - 1 * USD + 1);
        exitPrice = 1_000 * USD + exitPrice % (200_000 * USD);

        uint256 id = open(ALICE_KEY, isLong, marginUsdc, leverage);
        setPrice("BTC", exitPrice);
        int256 pnl = close(ALICE_KEY, id);

        assertTrue(pnl >= -int256(marginUsdc) && pnl <= int256(vault.maxPayout(marginUsdc, 10)), "result out of its limits");
        assertFullyAccounted();
        assertEq(vault.totalLockedMarginUsdc(), 0, "stake left behind");
        assertEq(vault.totalReservedUsdc(), 0, "money still set aside");
        assertEq(usdc.balanceOf(alice) + usdc.balanceOf(address(vault)), WALLET + VAULT_SEED, "money appeared or vanished");
    }
}

// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import "./TestBase.sol";

/// @dev Which report may price what. At 1000x, whoever can choose between two prices wins every trade.
contract PricesTest is TestBase {
    function test_OnlyTheReportForItsSecondOpensATrade() public {
        uint256 placedAt = now_;
        uint256 id = place(ALICE_KEY, true, 10 * USD, 10);
        assertEq(position(id).entryTime, placedAt + 4, "four seconds after it was locked in");
        assertEq(position(id).entryPrice, 0, "nobody knows the price yet");

        wait(10);
        rejectEntry(id, reportFor("BTC", BTC_PRICE, placedAt + 3, placedAt + 3), IAlvionVault.WrongReport.selector);
        rejectEntry(id, reportFor("BTC", BTC_PRICE, placedAt + 5, placedAt + 5), IAlvionVault.WrongReport.selector);
        rejectEntry(id, reportFor("ETH", ETH_PRICE, placedAt + 4, placedAt + 4), IAlvionVault.WrongReport.selector);

        vm.prank(bob); // Anyone may bring the right one
        vault.setEntryPrice(id, reportFor("BTC", 45_001 * USD, placedAt + 4, placedAt + 4));
        assertEq(position(id).entryPrice, 45_001 * USD, "the price of that second");
        rejectEntry(id, reportFor("BTC", BTC_PRICE, placedAt + 4, placedAt + 4), IAlvionVault.AlreadyPriced.selector);
    }

    /// @dev When the price service misses some seconds, its next report covers them.
    function test_AReportCanCoverMoreThanOneSecond() public {
        uint256 id = place(ALICE_KEY, true, 10 * USD, 10);
        wait(20);
        vault.setEntryPrice(id, reportFor("BTC", BTC_PRICE, now_ - 18, now_));
        assertEq(position(id).entryPrice, BTC_PRICE, "covered");
    }

    function test_OnlyTheReportForItsSecondClosesATrade() public {
        uint256 id = open(ALICE_KEY, true, 10 * USD, 10);
        bytes memory early = report("BTC");
        vm.expectRevert(IAlvionVault.CloseNotRequested.selector);
        vault.settleClose(id, early);

        askToClose(ALICE_KEY, id);
        uint256 exitTime = now_ + 4;
        assertEq(position(id).exitTime, exitTime, "four seconds after asking");
        wait(100);
        rejectExit(id, reportFor("BTC", BTC_PRICE, exitTime - 1, exitTime - 1));
        rejectExit(id, reportFor("BTC", BTC_PRICE, exitTime + 1, exitTime + 1));
        vm.prank(bob);
        assertEq(vault.settleClose(id, reportFor("BTC", 45_450 * USD, exitTime, exitTime)), int256(900_000), "1% at 10x, less 10%");
    }

    function test_ATradeNeedsItsEntryPriceFirst() public {
        uint256 id = place(ALICE_KEY, true, 10 * USD, 10);
        askToClose(ALICE_KEY, id); // Even before it has a price
        wait(4);
        bytes memory signedReport = report("BTC");
        vm.expectRevert(IAlvionVault.NotPricedYet.selector);
        vault.settleClose(id, signedReport);
        vm.expectRevert(IAlvionVault.NotPricedYet.selector);
        vault.liquidatePosition(id, signedReport);
        vm.expectRevert(IAlvionVault.NotPricedYet.selector);
        vault.takeMaxProfit(id, signedReport);
        vault.setEntryPrice(id, signedReport);
        assertEq(vault.settleClose(id, signedReport), int256(0), "opened and closed at the same second");
    }

    /// @dev Neither an old price nor one from outside a trade's life can end it.
    function test_OnlyPricesFromATradesLifeCanEndIt() public {
        uint256 id = open(ALICE_KEY, true, 10 * USD, 1000);
        uint256 entryTime = now_;
        uint256 crash = 40_000 * USD;
        rejectLiquidation(id, reportFor("BTC", crash, entryTime, entryTime));
        wait(62);
        rejectLiquidation(id, reportFor("BTC", crash, entryTime + 1, entryTime + 1)); // 61 seconds old

        askToClose(ALICE_KEY, id);
        uint256 exitTime = now_ + 4;
        wait(6);
        rejectLiquidation(id, reportFor("BTC", crash, exitTime, exitTime)); // That one settles the close
        rejectLiquidation(id, reportFor("BTC", crash, exitTime + 1, exitTime + 1));
        vault.liquidatePosition(id, reportFor("BTC", crash, exitTime - 1, exitTime - 1));
    }

    /// @dev If Ink's clock falls behind, "in four seconds" could be a moment whose price is known already.
    function test_ALateClockDoesNotGiveAKnownPrice() public {
        vault.updatePrice("BTC", reportFor("BTC", BTC_PRICE, now_ + 30, now_ + 30));
        uint256 id = place(ALICE_KEY, true, 10 * USD, 10);
        assertEq(position(id).entryTime, now_ + 34, "after the newest price anyone has shown");
        wait(34);
        vault.setEntryPrice(id, report("BTC"));
        vault.updatePrice("BTC", reportFor("BTC", BTC_PRICE, now_ + 30, now_ + 30));
        askToClose(ALICE_KEY, id);
        assertEq(position(id).exitTime, now_ + 34, "closing too");
    }

    function test_AnOlderReportDoesNotReplaceANewerPrice() public {
        vault.updatePrice("BTC", reportFor("BTC", 45_100 * USD, now_, now_));
        vault.updatePrice("BTC", reportFor("BTC", 44_000 * USD, now_ - 1, now_ - 1));
        (,,,,,, uint256 price, uint256 at) = vault.markets("BTC");
        assertEq(price, 45_100 * USD, "price");
        assertEq(at, now_, "time");
    }

    function test_RefusesForgedReportsAndMissingPrices() public {
        rejectUpdate("BTC", signReport(BTC_FEED, 45_000e18, now_, now_, BOB_KEY), AlvionPriceVerifier.BadSignature.selector);
        rejectUpdate("BTC", signReport(BTC_FEED, 0, now_, now_, ORACLE_KEY), IAlvionVault.OraclePriceUnavailable.selector);
        rejectUpdate("BTC", signReport(BTC_FEED, -45_000e18, now_, now_, ORACLE_KEY), IAlvionVault.OraclePriceUnavailable.selector);
        rejectUpdate("BTC", signReport(BTC_FEED, type(int192).max, now_, now_, ORACLE_KEY), IAlvionVault.OraclePriceUnavailable.selector);
        rejectUpdate("DOGE", report("BTC"), IAlvionVault.UnknownMarket.selector);
    }

    function rejectEntry(uint256 id, bytes memory signedReport, bytes4 error_) internal {
        vm.expectRevert(error_);
        vault.setEntryPrice(id, signedReport);
    }

    function rejectExit(uint256 id, bytes memory signedReport) internal {
        vm.expectRevert(IAlvionVault.WrongReport.selector);
        vault.settleClose(id, signedReport);
    }

    function rejectLiquidation(uint256 id, bytes memory signedReport) internal {
        vm.expectRevert(IAlvionVault.WrongReport.selector);
        vault.liquidatePosition(id, signedReport);
    }

    function rejectUpdate(bytes32 market, bytes memory signedReport, bytes4 error_) internal {
        vm.expectRevert(error_);
        vault.updatePrice(market, signedReport);
    }
}

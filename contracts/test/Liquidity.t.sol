// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import "./TestBase.sol";

contract LiquidityTest is TestBase {
    function test_OnlyTheOwnerCanDeposit() public {
        usdc.mint(alice, 10 * USD);
        vm.prank(alice);
        vm.expectRevert(IAlvionVault.OnlyOwner.selector);
        vault.depositLiquidity(10 * USD);
    }

    function test_MoneySetAsideForOpenTradesStaysInTheVault() public {
        uint256 id = open(ALICE_KEY, true, 100 * USD, 1000); // Sets aside 900
        uint256 shares = vault.lpShares(lp);
        vm.expectRevert(IAlvionVault.LiquidityInUse.selector);
        vault.withdrawLiquidity(shares);

        vault.withdrawLiquidity(shares - 900 * USD); // Everything else
        assertEq(vault.totalVaultLiquidityUsdc(), 900 * USD, "exactly what is set aside is left");
        vm.expectRevert(IAlvionVault.LiquidityInUse.selector);
        vault.withdrawLiquidity(1);

        setPrice("BTC", 46_000 * USD);
        assertEq(close(ALICE_KEY, id), int256(900 * USD), "the largest win is still paid in full");
        assertFullyAccounted();
    }

    function test_AFullVaultRefusesNewTrades() public {
        vault.withdrawLiquidity(vault.lpShares(lp) - 1_000 * USD); // Leave 1,000
        open(ALICE_KEY, true, 100 * USD, 10); // Sets aside 900

        AlvionPerpVault.Order memory order = makeOrder(bob, false, 100 * USD, 10); // Would need 900 more
        bytes memory signature = signOrder(BOB_KEY, order);
        vm.prank(engine);
        vm.expectRevert(IAlvionVault.VaultFull.selector);
        vault.openPosition(order, signature);

        open(BOB_KEY, false, 10 * USD, 10); // 90 more still fits
    }

    /// @dev The last safety net. If USDC ever went missing, no more of it could leave the vault.
    function test_NothingMovesWhileUsdcIsMissing() public {
        uint256 id = open(ALICE_KEY, true, 10 * USD, 10);
        askToClose(ALICE_KEY, id);
        wait(vault.PRICE_DELAY());
        bytes memory signedReport = report("BTC");
        vm.mockCall(address(usdc), abi.encodeCall(usdc.balanceOf, (address(vault))), abi.encode(VAULT_SEED - 1));
        vm.expectRevert(IAlvionVault.SolvencyInvariantViolated.selector);
        vault.settleClose(id, signedReport);
        vm.expectRevert(IAlvionVault.SolvencyInvariantViolated.selector);
        vault.withdrawLiquidity(1);

        vm.clearMockedCalls();
        vault.settleClose(id, signedReport);
    }

    function test_AFormerOwnerKeepsTheirShares() public {
        vault.transferOwnership(bob);
        vault.withdrawLiquidity(vault.lpShares(lp));
        assertEq(usdc.balanceOf(lp), VAULT_SEED, "all of it came back");
        vm.expectRevert(IAlvionVault.OnlyOwner.selector);
        vault.depositLiquidity(1 * USD);
    }

    function test_ADepositThatWouldGetNoSharesIsRejected() public {
        vault.withdrawLiquidity(vault.lpShares(lp) - 1_000 * USD); // 1,000 USDC for as many shares
        uint256 id = open(ALICE_KEY, true, 100 * USD, 10);
        setPrice("BTC", 30_000 * USD);
        close(ALICE_KEY, id); // The vault keeps the stake: a share is worth 1.1 units now
        vm.expectRevert(IAlvionVault.DepositTooSmall.selector);
        vault.depositLiquidity(1);
    }

    function test_ProvidersCannotWithdrawMoreThanTheirShares() public {
        uint256 shares = vault.lpShares(lp);
        vm.expectRevert(IAlvionVault.InvalidShares.selector);
        vault.withdrawLiquidity(shares + 1);
        vm.expectRevert(IAlvionVault.InvalidShares.selector);
        vault.withdrawLiquidity(0);
        vm.prank(alice);
        vm.expectRevert(IAlvionVault.InvalidShares.selector);
        vault.withdrawLiquidity(1);
    }
}

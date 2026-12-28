// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import "./TestBase.sol";

/// @dev What the engine may and may not do with what traders sign.
contract SettlementTest is TestBase {
    function test_ASignedTradeIsValidForSixtySeconds() public {
        AlvionPerpVault.Order memory order = makeOrder(alice, true, 10 * USD, 10);
        bytes memory signature = signOrder(ALICE_KEY, order);
        wait(61);
        vm.prank(engine);
        vm.expectRevert(IAlvionVault.RequestExpired.selector);
        vault.openPosition(order, signature);

        order = makeOrder(alice, true, 10 * USD, 10);
        order.signedAt = now_ + 61; // Would stay valid for longer than its trader expects
        signature = signOrder(ALICE_KEY, order);
        vm.prank(engine);
        vm.expectRevert(IAlvionVault.TooEarly.selector);
        vault.openPosition(order, signature);

        order = makeOrder(alice, true, 10 * USD, 10);
        signature = signOrder(ALICE_KEY, order);
        wait(60); // The last second it is valid
        vm.prank(engine);
        vault.openPosition(order, signature);
    }

    function test_ASignedCloseIsValidForSixtySeconds() public {
        uint256 id = open(ALICE_KEY, true, 10 * USD, 10);
        AlvionPerpVault.Close memory request = makeClose(alice, id);
        bytes memory signature = signClose(ALICE_KEY, request);
        wait(61);
        vm.expectRevert(IAlvionVault.RequestExpired.selector);
        vault.requestCloseFor(request, signature);
        close(ALICE_KEY, id);
    }

    function test_ASignedTradeOpensOnce() public {
        AlvionPerpVault.Order memory order = makeOrder(alice, true, 10 * USD, 10);
        bytes memory signature = signOrder(ALICE_KEY, order);
        vm.prank(engine);
        vault.openPosition(order, signature);
        vm.prank(engine);
        vm.expectRevert(IAlvionVault.OrderAlreadyUsed.selector);
        vault.openPosition(order, signature);
    }

    function test_RejectsForgedSignatures() public {
        AlvionPerpVault.Order memory order = makeOrder(alice, true, 10 * USD, 10);
        bytes memory signature = signOrder(ALICE_KEY, order);
        rejectSignature(order, "");
        rejectSignature(order, signOrder(BOB_KEY, order)); // Signed by somebody else
        order.marginUsdc = 20 * USD; // Changed after signing
        rejectSignature(order, signature);
        order.trader = address(0); // What ecrecover answers for a signature that isn't one
        rejectSignature(order, new bytes(65));
    }

    function rejectSignature(AlvionPerpVault.Order memory order, bytes memory signature) internal {
        vm.prank(engine);
        vm.expectRevert(IAlvionVault.InvalidSignature.selector);
        vault.openPosition(order, signature);
    }

    function test_OnlyTheTraderCanCloseTheirTrade() public {
        uint256 id = open(ALICE_KEY, true, 10 * USD, 10);

        AlvionPerpVault.Close memory request = makeClose(bob, id); // Bob asks to close Alice's trade
        bytes memory signature = signClose(BOB_KEY, request);
        vm.expectRevert(IAlvionVault.Unauthorized.selector);
        vault.requestCloseFor(request, signature);

        request = makeClose(alice, id); // In Alice's name, but signed by Bob
        signature = signClose(BOB_KEY, request);
        vm.expectRevert(IAlvionVault.InvalidSignature.selector);
        vault.requestCloseFor(request, signature);

        close(ALICE_KEY, id);
        request = makeClose(alice, id);
        signature = signClose(ALICE_KEY, request);
        vm.expectRevert(IAlvionVault.PositionNotOpen.selector);
        vault.requestCloseFor(request, signature);
    }

    function test_OnlyTheEnginePlacesTrades() public {
        AlvionPerpVault.Order memory order = makeOrder(alice, true, 10 * USD, 10);
        bytes memory signature = signOrder(ALICE_KEY, order);
        vm.prank(alice);
        vm.expectRevert(IAlvionVault.OnlySequencer.selector);
        vault.openPosition(order, signature);
        vault.openPosition(order, signature); // The owner may stand in for the engine
    }

    /// @dev Expected values come from the website's signing code: run scripts/signing_vectors.mjs.
    ///      The engine checks the same ones in clob-engine/src/settlement/contract.rs.
    function test_HashesMatchTheWebsiteAndTheEngine() public {
        vm.chainId(763373);
        vm.prank(0xf39Fd6e51aad88F6F4ce6aB8827279cffFb92266);
        AlvionPerpVault v = new AlvionPerpVault(address(usdc), address(verifier), engine);
        assertTrue(address(v) == 0x5FbDB2315678afecb367f032d93F642f64180aa3, "unexpected vault address");

        AlvionPerpVault.Order memory order = AlvionPerpVault.Order({
            trader: 0x70997970C51812dc3A010C7d01b50e0d17dc79C8,
            market: "BTC",
            isLong: true,
            marginUsdc: 100_000_000,
            leverage: 1000,
            signedAt: 1_800_000_000,
            nonce: 1
        });
        bytes32 expected = 0xc0f828772f9e960ee681d17be7a061e3813567793f5e348400e182b89ec2d808;
        assertTrue(v.hashOrder(order) == expected, "order hash differs");

        AlvionPerpVault.Close memory request =
            AlvionPerpVault.Close({trader: order.trader, positionId: 7, signedAt: 1_800_000_000});
        expected = 0xa9e7d6a00a12aca4c280392fd5d67c74df47a045ff38d97c525f089fd48d0c50;
        assertTrue(v.hashClose(request) == expected, "close hash differs");
    }
}

// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import "./TestBase.sol";
import "./mocks/MockPriceFeed.sol";

/// @dev What a signed price needs besides the signature, and what somebody with a stolen key can't do.
contract VerifierTest is TestBase {
    bytes32 internal constant GUARDED = bytes32("\x00\x03nado:GUARDED");
    int192 internal constant P = 45_000e18;
    int256 internal constant G = 45_000e8; // The same as the guard writes it

    MockPriceFeed internal guard;

    function setUp() public override {
        super.setUp();
        guard = new MockPriceFeed();
        verifier.addFeed(GUARDED, address(guard));
    }

    /// @dev scripts/prices.mjs signed this one. The engine reads it too: clob-engine/src/settlement/prices.rs
    function test_ReadsWhatThePriceServiceSigns() public {
        bytes memory signed =
            hex"00000000000000000000000000000000000000000000000000000000000000010000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000e0000000000000000000000000000000000000000000000000000000000000022000000000000000000000000000000000000000000000000000000000000002600100000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000012000036e61646f3a42544300000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000006b49d1fe000000000000000000000000000000000000000000000000000000006b49d20000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000006b715f00000000000000000000000000000000000000000000000a355574abb7eb8e0000000000000000000000000000000000000000000000000a355574abb7eb8e0000000000000000000000000000000000000000000000000a355574abb7eb8e000000000000000000000000000000000000000000000000000000000000000000012e79e5bda55e3de4dbf55754dbb1ac86c95fed6c40b7af23efbda61e55d829170000000000000000000000000000000000000000000000000000000000000001573bff31ecdb88b536cca429af2d2b03b6c6c372c1179c86a37b2eddd998bb92";
        verifier.setSigner(0x70997970C51812dc3A010C7d01b50e0d17dc79C8);
        AlvionPerpVault.Report memory r = abi.decode(verifier.verify(signed, ""), (AlvionPerpVault.Report));
        assertTrue(r.feedId == BTC_FEED, "the coin");
        assertEq(uint256(int256(r.price)), 48_207.5e18, "the price");
        assertEq(r.validFromTimestamp, 1_799_999_998, "from");
        assertEq(r.observationsTimestamp, 1_800_000_000, "to");
        vm.prank(engine);
        vault.updatePrice("BTC", signed);
    }

    function test_OnlyTheSignersPricesCount() public {
        bytes memory old = signReport(BTC_FEED, P, now_, now_, ORACLE_KEY);
        verifier.verify(old, "");
        rejects(signReport(BTC_FEED, P, now_, now_, BOB_KEY), AlvionPriceVerifier.BadSignature.selector);

        verifier.setSigner(vm.addr(BOB_KEY)); // After a theft
        rejects(old, AlvionPriceVerifier.BadSignature.selector);
        verifier.verify(signReport(BTC_FEED, P, now_, now_, BOB_KEY), "");
    }

    function test_APriceMustBeCloseToItsGuard() public {
        guard.push(G, now_ - 100);
        accepts(P, now_);
        accepts(P + P / 100, now_);
        accepts(P - P / 100, now_);
        rejectsPrice(P + P / 100 + 1, now_);
        rejectsPrice(P - P / 100 - 1, now_);
        rejectsPrice(0, now_);
        rejectsPrice(-P, now_);
        rejectsPrice(type(int192).max, now_);
    }

    /// @dev With a stolen key and the engine's help, a trade still can't open at a price that is far away.
    function test_TheVaultRefusesAPriceFarFromItsGuard() public {
        guard.push(G, now_);
        vault.configureMarket("G", GUARDED, 1000, MAX_BET, MAX_NET_PAYOUT, true);
        AlvionPerpVault.Order memory order = makeOrder(alice, true, 10 * USD, 1000);
        order.market = "G";
        bytes memory signature = signOrder(ALICE_KEY, order);
        vm.prank(engine);
        uint256 id = vault.openPosition(order, signature);
        wait(4);
        bytes memory falsePrice = signReport(GUARDED, P * 98 / 100, now_, now_, ORACLE_KEY);
        vm.expectRevert(AlvionPriceVerifier.TooFarFromGuard.selector);
        vault.setEntryPrice(id, falsePrice);
        vault.setEntryPrice(id, signReport(GUARDED, P, now_, now_, ORACLE_KEY));

        // If the guard stops for good, nobody is locked in
        wait(3 hours);
        vm.prank(alice);
        vault.requestClose(id);
        wait(4);
        bytes memory honest = signReport(GUARDED, P, now_, now_, ORACLE_KEY);
        vm.expectRevert(AlvionPriceVerifier.GuardUnavailable.selector);
        vault.settleClose(id, honest);
        wait(5 minutes);
        vm.prank(alice);
        vault.forceClose(id);
        assertEq(usdc.balanceOf(alice), WALLET, "the last price was the entry price");
    }

    /// @dev In a crash the guard is behind. The honest price waits for it instead of being lost.
    function test_AnHonestPriceIsAcceptedOnceTheGuardHasCaughtUp() public {
        guard.push(G, now_ - 100);
        int192 crashed = P * 97 / 100;
        rejectsPrice(crashed, now_);
        guard.push(G * 985 / 1000, now_ + 5);
        rejectsPrice(crashed, now_);
        guard.push(G * 97 / 100, now_ + 20);
        accepts(crashed, now_);
        accepts(P, now_); // What the guard had at that second still counts
        rejectsPrice(P * 95 / 100, now_);
    }

    function test_ALaterGuardPriceDoesNotCount() public {
        guard.push(G, now_ - 100);
        guard.push(G * 97 / 100, now_ + 61);
        rejectsPrice(P * 97 / 100, now_);
        accepts(P, now_);
        accepts(P * 97 / 100, now_ + 1);
    }

    /// @dev A trade from long ago is compared with the guard's price of then, however many came after it.
    function testFuzz_FindsTheGuardsPriceOfAnyMoment(uint256 seed, uint8 count) public {
        uint256 rounds = uint256(count) % 60 + 1;
        uint256 at = now_;
        uint256[] memory times = new uint256[](rounds);
        for (uint256 i = 0; i < rounds; i++) {
            at += uint256(keccak256(abi.encode(seed, i))) % 900 + 61;
            times[i] = at;
            guard.push(G * int256(100 + 5 * i) / 100, at); // Each is too far from the others
        }
        vm.warp(at + 1 hours);
        for (uint256 i = 0; i < rounds; i++) {
            int192 price = P * int192(int256(100 + 5 * i)) / 100;
            accepts(price, times[i]);
            if (i > 0) rejectsPrice(price, times[i] - 61);
            if (i + 1 < rounds) rejectsPrice(price, times[i + 1]);
        }
        rejectsWith(P, now_, AlvionPriceVerifier.GuardUnavailable.selector); // Before the first
    }

    function test_AGuardThatHasStoppedAcceptsNothing() public {
        rejectsEmptyGuard();
        guard.push(G, now_ - 2 hours);
        accepts(P, now_);
        rejectsWith(P, now_ + 1, AlvionPriceVerifier.GuardUnavailable.selector);
        guard.push(0, now_);
        rejectsWith(P, now_, AlvionPriceVerifier.GuardUnavailable.selector);
    }

    /// @dev Otherwise one false price could move the moment at which every trade closes by years.
    function test_RefusesPricesFromTheFuture() public {
        verifier.verify(signReport(BTC_FEED, P, now_, now_ + 1 hours, ORACLE_KEY), "");
        rejects(signReport(BTC_FEED, P, now_, now_ + 1 hours + 1, ORACLE_KEY), AlvionPriceVerifier.FromTheFuture.selector);
    }

    function test_AFeedKeepsItsGuard() public {
        vm.expectRevert(AlvionPriceVerifier.FeedExists.selector);
        verifier.addFeed(GUARDED, address(0));
        rejects(signReport(bytes32("\x00\x03nado:DOGE"), P, now_, now_, ORACLE_KEY), AlvionPriceVerifier.UnknownFeed.selector);
    }

    function test_OnMainnetEveryPriceNeedsAGuard() public {
        vm.chainId(57073);
        vm.expectRevert(AlvionPriceVerifier.GuardNeeded.selector);
        verifier.addFeed("new", address(0));
        verifier.addFeed("new", address(guard));
    }

    function test_OnlyTheOwnerChangesIt() public {
        vm.prank(bob);
        vm.expectRevert(AlvionPriceVerifier.OnlyOwner.selector);
        verifier.setSigner(bob);
        vm.prank(bob);
        vm.expectRevert(AlvionPriceVerifier.OnlyOwner.selector);
        verifier.addFeed("new", address(guard));
        vm.prank(bob);
        vm.expectRevert(AlvionPriceVerifier.OnlyOwner.selector);
        verifier.transferOwnership(bob);

        vm.expectRevert(AlvionPriceVerifier.ZeroAddress.selector);
        verifier.setSigner(address(0));
        verifier.transferOwnership(bob);
        vm.expectRevert(AlvionPriceVerifier.OnlyOwner.selector);
        verifier.setSigner(bob);
        vm.prank(bob);
        verifier.setSigner(bob);
    }

    function accepts(int192 price, uint256 at) internal {
        verifier.verify(signReport(GUARDED, price, at, at, ORACLE_KEY), "");
    }

    function rejectsPrice(int192 price, uint256 at) internal {
        rejectsWith(price, at, AlvionPriceVerifier.TooFarFromGuard.selector);
    }

    function rejectsWith(int192 price, uint256 at, bytes4 error_) internal {
        rejects(signReport(GUARDED, price, at, at, ORACLE_KEY), error_);
    }

    function rejectsEmptyGuard() internal {
        bytes memory signed = signReport(GUARDED, P, now_, now_, ORACLE_KEY);
        vm.expectRevert();
        verifier.verify(signed, "");
    }

    function rejects(bytes memory signed, bytes4 error_) internal {
        vm.expectRevert(error_);
        verifier.verify(signed, "");
    }
}

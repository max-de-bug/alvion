// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import "./TestBase.sol";

/// @dev Does random things to the vault, the way traders, the owner and keepers might in any order.
contract RandomUsers is TestBase {
    uint256[] internal ids;
    uint256 public opened;
    uint256 public closed;
    uint256 public liquidated;
    uint256 public maxedOut;
    uint256 public abandoned;

    function setUp() public override {
        super.setUp();
        usdc.mint(alice, 1_000_000 * USD); // Enough to keep trading after many losses
        usdc.mint(bob, 1_000_000 * USD);
    }

    /// @dev Up to 1.5% either way, which ends trades at high leverage in every possible way.
    function movePrice(uint256 seed) external {
        uint256 price = prices["BTC"];
        uint256 move = (price * (seed % 150)) / 10_000;
        price = (seed >> 128) % 2 == 0 ? price + move : price - move;
        if (price < 30_000 * USD) price = 30_000 * USD;
        if (price > 60_000 * USD) price = 60_000 * USD;
        setPrice("BTC", price);
    }

    function openTrade(uint256 seed) external {
        (bool ok,) = address(this).call(abi.encodeCall(this.tryOpen, (seed)));
        if (ok) opened++;
    }

    /// @dev External so that a refusal (the vault is full, say) can be ignored by openTrade.
    function tryOpen(uint256 seed) external {
        uint256 key = seed % 2 == 0 ? ALICE_KEY : BOB_KEY;
        bool isLong = (seed >> 1) % 2 == 0;
        uint256 leverage = 1 + (seed >> 8) % 1000;
        uint256 marginUsdc = 1 * USD + (seed >> 32) % (MAX_BET - 1 * USD + 1);
        ids.push(open(key, isLong, marginUsdc, leverage));
    }

    /// @dev The engine stops before it brings the price: the trader gets the stake back.
    function abandon(uint256 seed) external {
        (bool ok, bytes memory data) = address(this).call(abi.encodeCall(this.tryPlace, (seed)));
        if (!ok) return;
        uint256 id = abi.decode(data, (uint256));
        uint256 before = usdc.balanceOf(alice);
        vm.prank(alice);
        vault.requestClose(id);
        wait(vault.PRICE_DELAY() + vault.FORCE_CLOSE_DELAY());
        vm.prank(alice);
        vault.forceClose(id); // Must never fail
        assertEq(usdc.balanceOf(alice), before + position(id).marginUsdc, "the whole stake came back");
        abandoned++;
    }

    function tryPlace(uint256 seed) external returns (uint256 id) {
        id = place(ALICE_KEY, true, 1 * USD + (seed >> 32) % (MAX_BET - 1 * USD + 1), 1000);
    }

    function closeAny(uint256 which) external {
        (uint256 id, IAlvionVault.Position memory p) = pick(which);
        if (!p.isOpen) return;
        close(p.trader == alice ? ALICE_KEY : BOB_KEY, id); // Must never fail
        closed++;
    }

    function closeWithoutTheEngine(uint256 which) external {
        (uint256 id, IAlvionVault.Position memory p) = pick(which);
        if (!p.isOpen) return;
        vm.prank(p.trader);
        vault.requestClose(id);
        wait(vault.PRICE_DELAY() + vault.FORCE_CLOSE_DELAY());
        vm.prank(p.trader);
        vault.forceClose(id); // Must never fail
        closed++;
    }

    /// @dev What the engine does after every price change: end every trade that has to end.
    function endTrades() external {
        for (uint256 i = 0; i < ids.length; i++) {
            if (!position(ids[i]).isOpen) continue;
            try vault.liquidatePosition(ids[i], report("BTC")) {
                liquidated++;
            } catch {}
            try vault.takeMaxProfit(ids[i], report("BTC")) {
                maxedOut++;
            } catch {}
        }
    }

    function moveLiquidity(uint256 amount, bool add) external {
        if (add) {
            amount = 1 * USD + amount % (100_000 * USD);
            usdc.mint(lp, amount);
            try vault.depositLiquidity(amount) {} catch {}
        } else {
            uint256 shares = vault.lpShares(lp);
            if (shares == 0) return;
            try vault.withdrawLiquidity(1 + amount % shares) {}
            catch (bytes memory reason) {
                require(bytes4(reason) == IAlvionVault.LiquidityInUse.selector, "withdrawal failed for another reason");
            }
        }
    }

    /// @dev One of the open trades, or an empty position if there are none.
    function pick(uint256 which) internal view returns (uint256 id, IAlvionVault.Position memory p) {
        IAlvionVault.Position[] memory open_ = vault.getOpenPositions(which % 2 == 0 ? alice : bob);
        if (open_.length == 0) return (0, p);
        p = open_[(which >> 8) % open_.length];
        id = p.id;
    }

    // --- What must hold after every step ---

    function check() external view {
        assertFullyAccounted();
        uint256 stakes;
        uint256 reserved;
        uint256 open_;
        for (uint256 i = 0; i < ids.length; i++) {
            IAlvionVault.Position memory p = position(ids[i]);
            if (!p.isOpen) continue;
            open_++;
            stakes += p.marginUsdc;
            reserved += vault.maxPayout(p.marginUsdc, p.profitMultiple);
        }
        assertEq(vault.totalLockedMarginUsdc(), stakes, "locked stakes are those of the open trades");
        assertEq(vault.totalReservedUsdc(), reserved, "what is set aside is the open trades' largest wins");
        assertEq(vault.getOpenPositions(alice).length + vault.getOpenPositions(bob).length, open_, "open trade lists");
    }
}

contract SolvencyTest is TestBase {
    RandomUsers internal users;

    function setUp() public override {
        users = new RandomUsers();
        users.setUp();
    }

    /// @dev Foundry calls random functions of these contracts between checks.
    function targetContracts() external view returns (address[] memory targets) {
        targets = new address[](1);
        targets[0] = address(users);
    }

    struct FuzzSelector {
        address addr;
        bytes4[] selectors;
    }

    function targetSelectors() external view returns (FuzzSelector[] memory targets) {
        bytes4[] memory s = new bytes4[](9);
        s[0] = users.movePrice.selector;
        s[1] = users.movePrice.selector;
        s[2] = users.openTrade.selector;
        s[3] = users.openTrade.selector;
        s[4] = users.closeAny.selector;
        s[5] = users.endTrades.selector;
        s[6] = users.closeWithoutTheEngine.selector;
        s[7] = users.moveLiquidity.selector;
        s[8] = users.abandon.selector;
        targets = new FuzzSelector[](1);
        targets[0] = FuzzSelector(address(users), s);
    }

    function invariant_EveryDollarIsAccountedFor() external view {
        users.check();
    }

    /// @dev The test above would also pass if nothing ever happened in it, so make sure that things do.
    function test_RandomUsersReallyTrade() external {
        bytes4[] memory actions = this.targetSelectors()[0].selectors;
        uint256 seed = 1;
        for (uint256 i = 0; i < 600; i++) {
            seed = uint256(keccak256(abi.encode(seed)));
            // A second random number, and "add liquidity" about half of the time
            bytes memory args = abi.encode(seed, seed >> 255);
            (bool ok,) = address(users).call(abi.encodePacked(actions[seed % actions.length], args));
            assertTrue(ok, "a step that must never fail did");
            users.check();
        }
        assertTrue(users.opened() > 50, "too few trades opened");
        assertTrue(users.closed() > 20, "too few trades closed");
        assertTrue(users.liquidated() > 10, "too few trades lost their stake");
        assertTrue(users.maxedOut() > 5, "too few trades won the most");
        assertTrue(users.abandoned() > 10, "too few trades were never priced");
    }
}
